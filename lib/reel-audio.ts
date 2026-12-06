import { getReelMotion, REEL_DELAYS, REEL_DURATIONS } from "./reel-motion";

type AudioRun = { id: number; source: AudioBufferSourceNode; gain: GainNode; finished: Set<number> };
const RECORDINGS = ["./audio/spinning-user.wav", "./audio/win-cue.wav"];

/** Independent reel + reveal FX. They never stop the background music engine.
 * Both files play in their original stereo mix and at their natural pitch. */
export class ReelAudio {
  private context: AudioContext | null = null;
  private encoded: Promise<ArrayBuffer[] | null> | null = null;
  private decoding: Promise<void> | null = null;
  private buffer: AudioBuffer | null = null;
  private cueBuffer: AudioBuffer | null = null;
  private cue: {source: AudioBufferSourceNode; gain: GainNode} | null = null;
  private cueEpoch = 0;
  private lastFinishId: number | null = null;
  private ready: Promise<void> = Promise.resolve();
  private run: AudioRun | null = null;
  private activeId: number | null = null;
  private epoch = 0;
  private frame: number | null = null;
  private disposed = false;
  private cleanups = new Map<number, () => void>();

  preload() {
    if (!this.encoded && !this.disposed) {
      this.encoded = Promise.all(RECORDINGS.map(async (url) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error("Reel recording unavailable");
        return response.arrayBuffer();
      })).catch(() => { this.encoded = null; return null; });
    }
    return this.encoded ?? Promise.resolve(null);
  }

  // Invoke synchronously inside Roll to retain the browser user gesture.
  unlock() {
    if (this.disposed) return;
    try {
      if (!this.context || this.context.state === "closed") {
        const audioWindow = window as Window & { webkitAudioContext?: typeof AudioContext };
        const Constructor = window.AudioContext ?? audioWindow.webkitAudioContext;
        if (!Constructor) return;
        this.context = new Constructor();
        this.buffer = null;
        this.cueBuffer = null;
        this.decoding = null;
      }
      const context = this.context;
      const resumed = context.resume();
      if (!this.decoding) {
        this.decoding = this.preload().then(async (files) => {
          if (!files) throw new Error("Reel recording could not load");
          const [buffer, cueBuffer] = await Promise.all(files.map(file => context.decodeAudioData(file.slice(0))));
          if (this.disposed || this.context !== context) return;
          // A 3 ms taper preserves stereo and exact duration while removing a
          // discontinuous sample at the native loop boundary.
          const edge = Math.min(Math.round(buffer.sampleRate * 0.003), Math.floor(buffer.length / 4));
          if (edge >= 2) {
            for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
              const samples = buffer.getChannelData(channel);
              if (Math.abs(samples[0] - samples[samples.length - 1]) < 0.0001) continue;
              for (let i = 0; i < edge; i += 1) {
                const gain = 0.5 - 0.5 * Math.cos(Math.PI * i / (edge - 1));
                samples[i] *= gain;
                samples[samples.length - 1 - i] *= gain;
              }
            }
          }
          this.buffer = buffer;
          this.cueBuffer = cueBuffer;
        }).catch(() => { if (this.context === context) this.decoding = null; });
      }
      this.ready = Promise.all([resumed, this.decoding]).then(() => undefined).catch(() => undefined);
    } catch { this.ready = Promise.resolve(); }
  }

  play(id: number, animations: Animation[], _steps?: number[]) {
    if (this.disposed) return;
    this.stop();
    this.activeId = id;
    const epoch = this.epoch;
    void this.ready.then(() => {
      const context = this.context;
      if (this.disposed || epoch !== this.epoch || this.activeId !== id || document.hidden || !context || context.state !== "running" || !this.buffer) return;
      if (!animations.some((animation) => animation.playState !== "finished" && animation.playState !== "idle")) { this.stop(id); return; }
      const source = context.createBufferSource();
      source.buffer = this.buffer;
      source.loop = true;
      source.loopStart = 0;
      source.loopEnd = this.buffer.duration;
      source.playbackRate.value = 1;
      const gain = context.createGain();
      gain.gain.value = 0;
      source.connect(gain).connect(context.destination);
      const run: AudioRun = { id, source, gain, finished: new Set() };
      this.run = run;
      source.start(context.currentTime, 0);

      animations.forEach((animation, index) => {
        if (animation.playState === "finished" || animation.playState === "idle") run.finished.add(index);
        void animation.finished.then(() => {
          if (this.run !== run) return;
          run.finished.add(index);
          if (run.finished.size === animations.length) this.stop(id);
        }).catch(() => undefined);
      });

      const update = () => {
        this.frame = null;
        if (this.run !== run) return;
        if (document.hidden || context.state !== "running") { this.stop(id); return; }
        let speed = 0;
        let rotating = 0;
        animations.forEach((animation, index) => {
          if (run.finished.has(index) || animation.playState === "finished" || animation.playState === "idle") return;
          const clock = typeof animation.currentTime === "number" ? animation.currentTime : 0;
          const progress = (clock - (REEL_DELAYS[index] ?? 0)) / (REEL_DURATIONS[index] ?? REEL_DURATIONS[2]);
          speed = Math.max(speed, getReelMotion(progress).speed);
          rotating += 1;
        });
        if (!rotating) { this.stop(id); return; }
        // The last coasting reel controls the shared recording after the others
        // lock. Visual clocks stay untouched: a normal spin remains 5.28 s.
        // The user provided a finished spinning WAV: do not repitch or filter
        // it. Only its volume follows the remaining moving reels.
        const envelope = Math.min(speed / 0.08, 1) * (0.75 + 0.25 * rotating / animations.length);
        gain.gain.setTargetAtTime(envelope * 0.85, context.currentTime, 0.012);
        this.frame = window.requestAnimationFrame(update);
      };
      update();
    }).catch(() => { if (this.epoch === epoch) this.stop(id); });
  }

  stop(id?: number) {
    if (id === undefined) {
      this.cueEpoch += 1;
      this.stopCue();
    }
    this.stopRolling(id);
  }

  /** Idempotent reveal cue, including reduced-motion/fallback spins where no
   * reel play() was created. React's later stop(runId) cleanup cannot kill it. */
  finish(id: number) {
    if (this.disposed || id === this.lastFinishId || (this.activeId !== null && this.activeId !== id)) return;
    this.lastFinishId = id;
    this.stopRolling(id);
    this.stopCue();
    const epoch = ++this.cueEpoch;
    void this.ready.then(() => {
      const context = this.context;
      if (this.disposed || epoch !== this.cueEpoch || document.hidden || !context || context.state !== 'running' || !this.cueBuffer) return;
      const source = context.createBufferSource();
      source.buffer = this.cueBuffer;
      source.loop = false;
      source.playbackRate.value = 1;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0, context.currentTime);
      gain.gain.linearRampToValueAtTime(1, context.currentTime + 0.01);
      source.connect(gain).connect(context.destination);
      const cue = {source, gain};
      this.cue = cue;
      source.onended = () => {
        source.disconnect(); gain.disconnect();
        if (this.cue === cue) this.cue = null;
      };
      source.start(context.currentTime, 0);
    }).catch(() => { if (epoch === this.cueEpoch) this.stopCue(); });
  }

  private stopCue() {
    const cue = this.cue;
    this.cue = null;
    if (!cue) return;
    cue.source.onended = null;
    try { cue.source.stop(); } catch {}
    cue.source.disconnect(); cue.gain.disconnect();
  }

  private stopRolling(id?: number) {
    if (id !== undefined && this.activeId !== id) return;
    this.epoch += 1;
    this.activeId = null;
    if (this.frame !== null) window.cancelAnimationFrame(this.frame);
    this.frame = null;
    const run = this.run;
    this.run = null;
    if (!run || !this.context) return;
    const now = this.context.currentTime;
    run.gain.gain.cancelScheduledValues(now);
    run.gain.gain.setTargetAtTime(0, now, 0.005);
    try { run.source.stop(now + 0.025); } catch { /* Already stopped. */ }
    const cleanup = () => { run.source.disconnect(); run.gain.disconnect(); };
    const timer = window.setTimeout(() => { cleanup(); this.cleanups.delete(timer); }, 40);
    this.cleanups.set(timer, cleanup);
  }

  dispose() {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    this.cleanups.forEach((cleanup, timer) => { window.clearTimeout(timer); cleanup(); });
    this.cleanups.clear();
    if (this.context) void this.context.close().catch(() => undefined);
    this.context = null;
    this.buffer = null;
    this.cueBuffer = null;
    this.encoded = null;
    this.decoding = null;
  }
}
