export type MusicResult = 'MISS' | 'NEAR MISS' | 'JACKPOT' | 'MENU' | 'GAME OVER';

export type MusicState = {
  status: 'idle' | 'loading' | 'playing' | 'error';
  result: MusicResult | null;
  message?: string;
};

const FILES: Record<MusicResult, string> = {
  MENU: './music/menu-v2.wav',
  MISS: './music/miss.wav',
  'NEAR MISS': './music/near-miss-v3.wav',
  JACKPOT: './music/jackpot.wav',
  'GAME OVER': './music/game-over-v2.wav',
};

type MusicVoice = { source: AudioBufferSourceNode; gain: GainNode; result: MusicResult };

/** Exclusive, sample-clock looping music. MIDI and reel effects stay separate. */
export class ResultAudio {
  private context: AudioContext | null = null;
  private voice: MusicVoice | null = null;
  private voices = new Set<MusicVoice>();
  private requested: MusicResult | null = null;
  private pendingPlay: Promise<void> | null = null;
  private unlockPromise: Promise<void> | null = null;
  private generation = 0;
  private disposed = false;
  private onState: (state: MusicState) => void;
  private files = new Map<MusicResult, ArrayBuffer>();
  private fileRequests = new Map<MusicResult, Promise<ArrayBuffer>>();
  private buffers = new Map<MusicResult, AudioBuffer>();
  private bufferRequests = new Map<MusicResult, Promise<AudioBuffer>>();

  constructor(onState: (state: MusicState) => void) {
    this.onState = onState;
  }

  get current(): MusicResult | null { return this.voice?.result ?? null; }
  get isPlaying(): boolean { return this.voice !== null && this.context?.state === 'running'; }

  /** Start and Roll must not rewind a background loop that is already playing. */
  keepGoing(fallback: MusicResult = 'MENU'): Promise<void> {
    if (this.pendingPlay) return this.pendingPlay;
    if (this.voice) return Promise.resolve();
    return this.play(fallback);
  }

  ensurePlaying(result: MusicResult): Promise<void> {
    if (this.requested === result && this.pendingPlay) return this.pendingPlay;
    if (this.voice?.result === result) {
      // Re-selecting the still-playing track cancels a pending replacement,
      // without restarting its buffer or cutting its continuous audio clock.
      ++this.generation;
      this.requested = null;
      this.pendingPlay = null;
      this.emit({status: 'playing', result});
      return Promise.resolve();
    }
    return this.play(result);
  }

  private getContext(): AudioContext {
    if (!this.context || this.context.state === 'closed') {
      if (this.context) this.releaseAll();
      const AudioContextClass = globalThis.AudioContext ||
        (globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) throw new Error('Web Audio is unavailable in this browser.');
      this.context = new AudioContextClass();
    }
    return this.context;
  }

  /** Best effort on page load. A permitted resume can finish asynchronously;
   * a blocked one can stay pending, so return promptly and guard its continuation.
   * A false return leaves the gesture fallback available, not an audio error. */
  async tryAutoplay(result: MusicResult): Promise<boolean> {
    if (this.disposed) return false;
    const generation = this.generation;
    try {
      const context = this.getContext();
      const startIfCurrent = async (): Promise<boolean> => {
        // Stop, another selection, disposal, or context recovery supersedes an
        // old resume. In particular, never replace music started by a gesture.
        if (this.disposed || generation !== this.generation ||
            this.context !== context || context.state !== 'running') return false;
        const playing = this.ensurePlaying(result);
        const request = this.generation;
        await playing;
        return !this.disposed && request === this.generation &&
          this.context === context && context.state === 'running' && this.voice?.result === result;
      };
      if (context.state === 'running') return await startIfCurrent();
      const resuming = context.resume();
      if ((context.state as AudioContextState) === 'running') {
        void resuming.catch(() => {});
        return await startIfCurrent();
      }
      // Do not put this pending promise in unlockPromise: an explicit click
      // must always be able to retry resume and start its own current choice.
      void resuming.then(startIfCurrent).catch(() => {});
      return false;
    } catch {
      // Keep the explicit Enable Menu Sound action available without an error.
      return false;
    }
  }

  /** Call directly inside a Start/Roll click, before awaiting other work. */
  unlock(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const generation = this.generation;
    const unlocking = (async () => {
      try {
        const context = this.getContext();
        // Creation and resume still happen synchronously in the click handler.
        // Retry from each explicit gesture even if an older blocked resume is
        // unresolved; that promise must never swallow the new browser gesture.
        if (context.state !== 'running') await context.resume();
        if (!this.disposed && context.state !== 'running') {
          throw new Error('Audio is unavailable. Click Start or Roll to try again.');
        }
        if (!this.disposed && context.state === 'running') this.preload();
      } catch (error) {
        // A later play reports its own error; old unlock failures must not
        // overwrite Stop, a newer result, or an unmounted component's state.
        if (generation === this.generation && this.context?.state !== 'running') {
          this.emit({ status: 'error', result: null, message: this.message(error) });
        }
      }
    })();
    const pending = unlocking.finally(() => {
      if (this.unlockPromise === pending) this.unlockPromise = null;
    });
    this.unlockPromise = pending;
    return pending;
  }

  /** Fetch while locked; once unlocked also decode every background in advance.
   * Silent warm-up never changes the current playing/loading status. */
  preload(): void {
    if (this.disposed) return;
    for (const result of Object.keys(FILES) as MusicResult[]) {
      // Failed prefetches are evicted and retried when that result is played.
      if (this.context?.state === 'running') void this.loadBuffer(result, this.context).catch(() => {});
      else void this.loadFile(result).catch(() => {});
    }
  }

  play(result: MusicResult): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const request = ++this.generation;
    this.requested = result;
    this.emit({ status: 'loading', result });
    const pending = this.replace(result, request).finally(() => {
      if (this.pendingPlay === pending) {
        this.pendingPlay = null;
        this.requested = null;
      }
    });
    this.pendingPlay = pending;
    return pending;
  }

  private async replace(result: MusicResult, request: number): Promise<void> {
    let candidate: MusicVoice | null = null;
    try {
      // Immediate previews may call unlock(); play() in the same click. Wait
      // for that explicit user-initiated resume, but never resume from play().
      if (this.unlockPromise) await this.unlockPromise;
      if (this.disposed || request !== this.generation) return;
      const context = this.context;
      if (!context || context.state !== 'running') {
        throw new Error('Click Start or Roll to enable browser music.');
      }
      const buffer = await this.loadBuffer(result, context);
      // A finished fetch/decode must never resurrect music after Stop, Restart,
      // a new Roll, disposal, or a newer result.
      if (this.disposed || request !== this.generation) return;
      if (context.state !== 'running') {
        throw new Error('Audio was paused by your browser. Click Roll to enable it again.');
      }

      const source = context.createBufferSource();
      const gain = context.createGain();
      const old = this.voice;
      const voice: MusicVoice = {source, gain, result};
      candidate = voice;
      this.voices.add(voice);
      source.buffer = buffer;
      // Native buffer looping is sample-clocked: no onended/timer restart gap.
      source.loop = true;
      source.loopStart = 0;
      source.loopEnd = buffer.duration;
      source.playbackRate.value = 1;
      source.connect(gain).connect(context.destination);
      const now = context.currentTime;
      gain.gain.setValueAtTime(old ? 0 : 1, now);
      if (old) gain.gain.linearRampToValueAtTime(1, now + 0.01);
      source.onended = () => {
        this.releaseVoice(voice, false);
        if (this.voice === voice) {
          this.voice = null;
          if (!this.disposed && !this.pendingPlay) this.emit({ status: 'idle', result: null });
        }
      };
      source.start(0, 0);
      this.voice = voice;
      // Keep the old loop alive throughout download/decode. A short scheduled
      // handoff avoids a silent gap and is canceled by stop/dispose as a group.
      if (old) {
        old.gain.gain.cancelScheduledValues(now);
        old.gain.gain.setValueAtTime(old.gain.gain.value, now);
        old.gain.gain.linearRampToValueAtTime(0, now + 0.01);
        try { old.source.stop(now + 0.01); } catch { this.releaseVoice(old, false); }
      }
      this.emit({ status: 'playing', result });
    } catch (error) {
      if (candidate && candidate !== this.voice) this.releaseVoice(candidate);
      if (this.disposed || request !== this.generation) return;
      const continuing = this.voice ? ` ${this.voice.result} continues playing.` : '';
      this.emit({ status: 'error', result, message: this.message(error) + continuing });
    }
  }

  stop(): void {
    if (this.disposed) return;
    ++this.generation;
    this.releaseAll();
    this.emit({ status: 'idle', result: null });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    ++this.generation;
    this.releaseAll();
    this.files.clear();
    this.fileRequests.clear();
    this.buffers.clear();
    this.bufferRequests.clear();
    if (this.context) {
      // React cleanup is synchronous; consume any asynchronous close failure.
      try { void this.context.close().catch(() => {}); } catch {}
      this.context = null;
    }
  }

  private async loadFile(result: MusicResult): Promise<ArrayBuffer> {
    const cached = this.files.get(result);
    if (cached) return cached;
    const pending = this.fileRequests.get(result);
    if (pending) return pending;
    const request = (async () => {
      const response = await fetch(FILES[result]);
      if (!response.ok) throw new Error(`Music could not load (${response.status}). Please try again.`);
      const bytes = await response.arrayBuffer();
      if (!this.disposed) this.files.set(result, bytes);
      return bytes;
    })();
    this.fileRequests.set(result, request);
    try {
      return await request;
    } finally {
      if (this.fileRequests.get(result) === request) this.fileRequests.delete(result);
    }
  }

  private async loadBuffer(result: MusicResult, context: AudioContext): Promise<AudioBuffer> {
    const cached = this.buffers.get(result);
    if (cached) return cached;
    const pending = this.bufferRequests.get(result);
    if (pending) return pending;
    const request = (async () => {
      const bytes = await this.loadFile(result);
      // decodeAudioData may detach its input. Keep the original bytes intact
      // so a failed decode can be retried without a second download.
      const buffer = await context.decodeAudioData(bytes.slice(0));
      this.smoothLoopEdges(buffer);
      if (!this.disposed) this.buffers.set(result, buffer);
      return buffer;
    })();
    this.bufferRequests.set(result, request);
    try {
      return await request;
    } finally {
      if (this.bufferRequests.get(result) === request) this.bufferRequests.delete(result);
    }
  }

  private releaseVoice(voice: MusicVoice, stop = true): void {
    if (!this.voices.delete(voice)) return;
    voice.source.onended = null;
    if (stop) { try { voice.source.stop(); } catch {} }
    voice.source.disconnect();
    voice.gain.disconnect();
  }

  private releaseAll(): void {
    this.voice = null;
    this.requested = null;
    this.pendingPlay = null;
    for (const voice of [...this.voices]) this.releaseVoice(voice);
  }

  private smoothLoopEdges(buffer: AudioBuffer): void {
    // Preserve the full exported number of frames (and therefore the beat
    // period). Only a discontinuous wrap gets a tiny cosine taper, not a
    // shortened crossfade loop or a timer-created silence between iterations.
    const count = Math.min(Math.round(buffer.sampleRate * 0.003), Math.floor(buffer.length / 4));
    if (count < 2) return;
    let jump = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      const samples = buffer.getChannelData(channel);
      jump = Math.max(jump, Math.abs(samples[0] - samples[samples.length - 1]));
    }
    if (jump < 0.0001) return;
    for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      const samples = buffer.getChannelData(channel);
      for (let i = 0; i < count; i += 1) {
        const gain = 0.5 - 0.5 * Math.cos(Math.PI * i / (count - 1));
        samples[i] *= gain;
        samples[samples.length - 1 - i] *= gain;
      }
    }
  }

  private emit(state: MusicState): void {
    if (!this.disposed) this.onState(state);
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : 'Music could not play. Please try again.';
  }
}
