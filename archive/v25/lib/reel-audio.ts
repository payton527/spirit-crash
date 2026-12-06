import { getReelMotion, REEL_DELAYS, REEL_DURATIONS, REEL_TRAVEL_DISTANCE } from "./reel-motion";

type Voice = {
  animation: Animation;
  index: number;
  steps: number;
  gear: AudioBufferSourceNode;
  motor: AudioBufferSourceNode;
  gain: GainNode;
  stopped: boolean;
};
type AudioRun = {
  id: number;
  bus: GainNode;
  voices: Voice[];
  nodes: Set<AudioNode>;
  sources: Set<AudioScheduledSourceNode>;
};
const RECORDINGS = ["./audio/shaft-gear-recording.mp3", "./audio/shaft-motor-loop.mp3"];

// Real recorded mechanisms. Provenance: public/archive/v25/audio/SOURCES.md.
export class ReelAudio {
  private context: AudioContext | null = null;
  private encoded: Promise<ArrayBuffer[] | null> | null = null;
  private decoding: Promise<void> | null = null;
  private buffers: AudioBuffer[] | null = null;
  private ready: Promise<void> = Promise.resolve();
  private run: AudioRun | null = null;
  private activeId: number | null = null;
  private epoch = 0;
  private frame: number | null = null;
  private cleanups = new Map<number, () => void>();

  // Fetch on the start screen; no playback or audio permission is requested.
  preload() {
    if (!this.encoded) {
      this.encoded = Promise.all(RECORDINGS.map(async (url) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error("Reel recording unavailable");
        return response.arrayBuffer();
      })).catch(() => {
        this.encoded = null;
        return null;
      });
    }
    return this.encoded;
  }

  // Called synchronously inside Roll to preserve browser gesture permission.
  unlock() {
    try {
      if (!this.context || this.context.state === "closed") {
        const audioWindow = window as Window & { webkitAudioContext?: typeof AudioContext };
        const AudioConstructor = window.AudioContext ?? audioWindow.webkitAudioContext;
        if (!AudioConstructor) return;
        this.context = new AudioConstructor();
        this.buffers = null;
        this.decoding = null;
      }
      const context = this.context;
      const resumed = context.resume();
      if (!this.decoding) {
        this.decoding = this.preload().then(async (files) => {
          if (!files) throw new Error("Reel recordings could not load");
          const decoded = await Promise.all(files.map((file) => context.decodeAudioData(file.slice(0))));
          if (this.context !== context) return;
          this.buffers = [
            this.makeLoop(context, decoded[0], 1.5, 6.4),
            this.makeLoop(context, decoded[1], 0.12, 4.3),
          ];
        }).catch(() => { if (this.context === context) this.decoding = null; });
      }
      this.ready = Promise.all([resumed, this.decoding]).then(() => undefined).catch(() => undefined);
    } catch {
      // Failed audio never blocks the game or Ableton MIDI.
      this.ready = Promise.resolve();
    }
  }

  private makeLoop(context: AudioContext, source: AudioBuffer, from: number, to: number) {
    const start = Math.min(Math.floor(from * source.sampleRate), Math.floor(source.length * 0.2));
    const end = Math.min(Math.floor(to * source.sampleRate), source.length);
    const crossfade = Math.min(Math.floor(source.sampleRate * 0.035), Math.floor((end - start) / 8));
    const length = end - start - crossfade;
    const buffer = context.createBuffer(1, length, source.sampleRate);
    const output = buffer.getChannelData(0);
    const channels = Array.from({ length: source.numberOfChannels }, (_, channel) => source.getChannelData(channel));
    let sum = 0;
    for (let i = 0; i < length; i += 1) {
      const mix = i < crossfade ? i / crossfade : 1;
      let sample = 0;
      for (const channel of channels) {
        sample += i < crossfade
          ? channel[start + length + i] * (1 - mix) + channel[start + i] * mix
          : channel[start + i];
      }
      output[i] = sample / channels.length;
      sum += output[i];
    }
    const mean = sum / length;
    let peak = 0;
    let energy = 0;
    for (let i = 0; i < length; i += 1) {
      output[i] -= mean;
      peak = Math.max(peak, Math.abs(output[i]));
      energy += output[i] ** 2;
    }
    const level = Math.min(0.22 / Math.max(Math.sqrt(energy / length), 0.0001), 0.85 / Math.max(peak, 0.0001));
    for (let i = 0; i < length; i += 1) output[i] *= level;
    return buffer;
  }

  play(id: number, animations: Animation[], steps: number[]) {
    this.stop();
    this.activeId = id;
    const epoch = this.epoch;
    void this.ready.then(() => {
      const context = this.context;
      if (epoch !== this.epoch || this.activeId !== id || document.hidden || !context || context.state !== "running" || !this.buffers) return;
      const bus = context.createGain();
      bus.gain.value = 0.7;
      const rumbleCut = context.createBiquadFilter();
      rumbleCut.type = "highpass";
      rumbleCut.frequency.value = 150;
      rumbleCut.Q.value = 0.7;
      // Soften the broad metallic ring while retaining the small-mechanism texture.
      const metalSoftener = context.createBiquadFilter();
      metalSoftener.type = "peaking";
      metalSoftener.frequency.value = 1600;
      metalSoftener.Q.value = 0.85;
      metalSoftener.gain.value = -5;
      const cabinet = context.createBiquadFilter();
      cabinet.type = "lowpass";
      cabinet.frequency.value = 3400;
      cabinet.Q.value = 0.7;
      const limiter = context.createDynamicsCompressor();
      limiter.threshold.value = -14;
      limiter.knee.value = 6;
      limiter.ratio.value = 6;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.12;
      bus.connect(rumbleCut).connect(metalSoftener).connect(cabinet).connect(limiter).connect(context.destination);
      const run: AudioRun = { id, bus, voices: [], nodes: new Set([bus, rumbleCut, metalSoftener, cabinet, limiter]), sources: new Set() };
      this.run = run;

      animations.forEach((animation, index) => {
        if (animation.playState === "finished" || animation.playState === "idle") return;
        const gear = context.createBufferSource();
        const motor = context.createBufferSource();
        gear.buffer = this.buffers![0];
        motor.buffer = this.buffers![1];
        gear.loop = motor.loop = true;
        gear.playbackRate.value = motor.playbackRate.value = 0.035;
        const gearLevel = context.createGain();
        gearLevel.gain.value = 0.36;
        const motorLevel = context.createGain();
        motorLevel.gain.value = 0.12;
        const gain = context.createGain();
        gain.gain.value = 0;
        const pan = context.createStereoPanner();
        pan.pan.value = (index - 1) * 0.5;
        gear.connect(gearLevel).connect(gain);
        motor.connect(motorLevel).connect(gain);
        gain.connect(pan).connect(bus);
        [gear, motor, gearLevel, motorLevel, gain, pan].forEach((node) => run.nodes.add(node));
        [gear, motor].forEach((source) => run.sources.add(source));
        // Independent sections of the recordings give each rotating shaft a body.
        gear.start(context.currentTime, index * 0.73);
        motor.start(context.currentTime, index * 0.61);
        const voice: Voice = { animation, index, steps: steps[index], gear, motor, gain, stopped: false };
        run.voices.push(voice);
        void animation.finished.then(() => {
          if (this.run !== run || voice.stopped) return;
          voice.stopped = true;
          voice.gain.gain.setTargetAtTime(0, context.currentTime, 0.008);
          gear.stop(context.currentTime + 0.05);
          motor.stop(context.currentTime + 0.05);
        }).catch(() => undefined);
      });

      const update = () => {
        this.frame = null;
        if (this.run !== run) return;
        if (document.hidden || context.state !== "running") { this.stop(id); return; }
        run.voices.forEach((voice) => {
          if (voice.stopped) return;
          const currentTime = voice.animation.currentTime;
          const time = typeof currentTime === "number" ? (currentTime - REEL_DELAYS[voice.index]) / REEL_DURATIONS[voice.index] : 0;
          const { speed } = getReelMotion(time);
          const cellsPerSecond = voice.steps * speed / (REEL_TRAVEL_DISTANCE * REEL_DURATIONS[voice.index] / 1000);
          // Keep the recording tied to actual shaft speed through the final coast.
          const rate = Math.max(0.035, Math.min(0.65, cellsPerSecond / 16));
          const now = context.currentTime;
          voice.gear.playbackRate.setTargetAtTime(rate * 0.96, now, 0.022);
          voice.motor.playbackRate.setTargetAtTime(rate * 0.62, now, 0.022);
          // Keep the winding texture during braking, fade at the last few degrees.
          const envelope = Math.min(speed / 0.1, 1) * (0.72 + 0.28 * speed);
          voice.gain.gain.setTargetAtTime(envelope, now, 0.012);
        });
        if (run.voices.some((voice) => !voice.stopped)) this.frame = window.requestAnimationFrame(update);
      };
      update();
    }).catch(() => { if (this.epoch === epoch) this.stop(id); });
  }

  stop(id?: number) {
    if (id !== undefined && this.activeId !== id) return;
    this.epoch += 1;
    this.activeId = null;
    if (this.frame !== null) window.cancelAnimationFrame(this.frame);
    this.frame = null;
    const run = this.run;
    this.run = null;
    if (!run || !this.context) return;
    const now = this.context.currentTime;
    run.bus.gain.cancelScheduledValues(now);
    run.bus.gain.setTargetAtTime(0, now, 0.018);
    run.sources.forEach((source) => { try { source.stop(now + 0.1); } catch { /* Already ended. */ } });
    const cleanup = () => run.nodes.forEach((node) => node.disconnect());
    const timer = window.setTimeout(() => { cleanup(); this.cleanups.delete(timer); }, 140);
    this.cleanups.set(timer, cleanup);
  }

  dispose() {
    this.stop();
    this.cleanups.forEach((cleanup, timer) => { window.clearTimeout(timer); cleanup(); });
    this.cleanups.clear();
    if (this.context) void this.context.close().catch(() => undefined);
    this.context = null;
    this.buffers = null;
    this.decoding = null;
  }
}
