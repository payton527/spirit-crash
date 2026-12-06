import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

function load(filename, globals = {}, dependencies = {}) {
  const source = readFileSync(new URL(`../lib/${filename}.ts`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, { exports, require: (name) => dependencies[name], ...globals });
  return exports;
}
const motion = load("reel-motion");

test("visual/audio motion shares a continuous slowdown and exact final lock", () => {
  assert.equal(motion.getReelMotion(0).speed, 0);
  assert.equal(motion.getReelMotion(0.2).speed, 1);
  let previous = 0;
  let brakeSpeed = 1;
  for (let index = 0; index <= 100; index += 1) {
    const time = index / 100;
    const { progress, speed } = motion.getReelMotion(time);
    assert.ok(progress >= previous && progress <= 1);
    if (time >= motion.REEL_BRAKE_OFFSET) { assert.ok(speed <= brakeSpeed); brakeSpeed = speed; }
    previous = progress;
  }
  const frames = motion.makeReelKeyframes(0, -2000);
  assert.equal(frames[0].transform, "translate3d(0, 0px, 0)");
  assert.equal(frames.at(-1).transform, "translate3d(0, -2000px, 0)");
  assert.equal(motion.getReelMotion(1).speed, 0);
});

function harness(resume) {
  const nodes = [], contexts = [], frames = new Map(), timers = new Map(), fetches = [];
  let handle = 0;
  class Param {
    value = 0;
    targets = [];
    setTargetAtTime(value) { this.targets.push(value); }
    setValueAtTime() {}
    linearRampToValueAtTime() {}
    exponentialRampToValueAtTime() {}
    cancelScheduledValues() {}
  }
  class Node {
    constructor(kind) {
      this.kind = kind;
      for (const name of ["gain", "frequency", "playbackRate", "detune", "Q", "pan", "threshold", "knee", "ratio", "attack", "release"]) this[name] = new Param();
      nodes.push(this);
    }
    connect(node) { return node; }
    disconnect() { this.disconnected = true; }
    start(...args) { this.started = true; this.startArgs = args; }
    stop() { this.stopped = true; }
  }
  class Context {
    sampleRate = 1000;
    currentTime = 0;
    state = "running";
    destination = {};
    constructor() { contexts.push(this); }
    resume() { return resume ? resume() : Promise.resolve(); }
    close() { this.state = "closed"; return Promise.resolve(); }
    createBuffer(channels = 1, length = 10000, sampleRate = 1000) {
      const data = Array.from({ length: channels }, () => Float32Array.from({length}, (_, i) => Math.sin(i * 0.21) * 0.3));
      return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, getChannelData: (i) => data[i] };
    }
    decodeAudioData() { return Promise.resolve(this.createBuffer(2)); }
    createGain() { return new Node("gain"); }
    createDynamicsCompressor() { return new Node("compressor"); }
    createBufferSource() { return new Node("noise"); }
    createBiquadFilter() { return new Node("filter"); }
    createOscillator() { return new Node("motor"); }
    createStereoPanner() { return new Node("pan"); }
  }
  const window = {
    AudioContext: Context,
    requestAnimationFrame: (callback) => { frames.set(++handle, callback); return handle; },
    cancelAnimationFrame: (id) => frames.delete(id),
    setTimeout: (callback) => { timers.set(++handle, callback); return handle; },
    clearTimeout: (id) => timers.delete(id),
  };
  const document = {hidden: false};
  const { ReelAudio } = load("reel-audio", { window, document, fetch: async (url) => { fetches.push(url); return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) }; } }, { "./reel-motion": motion });
  return {
    audio: new ReelAudio(), nodes, contexts, frames, timers, fetches, document,
    frame: () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((callback) => callback()); },
  };
}
function reels() {
  return Array.from({ length: 3 }, () => {
    let finish;
    const finished = new Promise((resolve) => { finish = resolve; });
    return { currentTime: 0, playState: "running", finished, finish };
  });
}
const flush = async () => { for (let i = 0; i < 24; i += 1) await Promise.resolve(); };

test("a canceled run cannot revive after asynchronous audio permission resumes", async () => {
  let resume;
  const h = harness(() => new Promise((resolve) => { resume = resolve; }));
  h.audio.unlock();
  h.audio.play(1, reels(), [20, 25, 30]);
  h.audio.stop(1);
  resume();
  await flush();
  assert.equal(h.nodes.length, 0);
  assert.equal(h.frames.size, 0);
  h.audio.dispose();
});

test("one original stereo spinning WAV stays at natural speed until the final reel", async () => {
  const h = harness(), animations = reels();
  h.audio.unlock();
  h.audio.play(2, animations, motion.REEL_TURNS.map((turns) => turns * 5));
  await flush();
  const motors = h.nodes.filter((node) => node.kind === "noise");
  assert.equal(motors.length, 1);
  assert.ok(motors.every((motor) => motor.loop && motor.buffer));
  assert.deepEqual(h.fetches, ['./audio/spinning-user.wav', './audio/win-cue.wav']);
  assert.equal(motors[0].buffer.numberOfChannels, 2);
  assert.equal(motors[0].buffer.length, 10000);
  assert.equal(motors[0].loopStart, 0);
  assert.equal(motors[0].loopEnd, 10);
  assert.deepEqual(motors[0].startArgs, [0, 0]);
  animations.forEach((animation, index) => { animation.currentTime = motion.REEL_DELAYS[index] + motion.REEL_DURATIONS[index] * 0.2; });
  h.frame();
  assert.equal(motors[0].playbackRate.value, 1);
  animations.forEach((animation, index) => { animation.currentTime = motion.REEL_DELAYS[index] + motion.REEL_DURATIONS[index] * 0.8; });
  h.frame();
  assert.equal(motors[0].playbackRate.value, 1);
  assert.deepEqual(motors[0].playbackRate.targets, [], 'no playback-rate automation or repitching');
  animations[0].finish();
  await flush();
  assert.ok(!motors[0].stopped, "the shared recording continues while the other reels rotate");
  animations[1].finish(); animations[2].finish();
  await flush();
  assert.equal(h.frames.size, 0);
  assert.ok(motors[0].stopped);
  h.audio.dispose();
  assert.equal(h.timers.size, 0);
  assert.equal(h.contexts[0].state, "closed");
  assert.ok(h.nodes.every((node) => node.disconnected));
});

test("a newer spin replaces the old source and old completion cannot silence it", async () => {
  const h = harness(), first = reels(), second = reels();
  h.audio.unlock(); h.audio.play(1, first);
  await flush();
  const old = h.nodes.find(node => node.kind === 'noise');
  h.audio.play(2, second);
  await flush();
  const latest = h.nodes.filter(node => node.kind === 'noise').at(-1);
  assert.notEqual(old, latest);
  assert.ok(old.stopped);
  first.forEach(reel => reel.finish());
  await flush();
  assert.ok(!latest.stopped);
  h.audio.stop(1);
  assert.ok(!latest.stopped);
  h.document.hidden = true;
  h.frame();
  assert.ok(latest.stopped);
  h.audio.dispose();
});

test("dispose during decode prevents late playback and cannot reopen audio", async () => {
  const h = harness();
  h.audio.unlock(); h.audio.play(4, reels()); h.audio.dispose();
  await flush();
  h.audio.unlock(); h.audio.play(5, reels());
  await flush();
  assert.equal(h.contexts.length, 1);
  assert.equal(h.contexts[0].state, 'closed');
  assert.equal(h.nodes.length, 0);
  assert.equal(h.frames.size, 0);
});

test('finish hands off rolling audio to exactly one natural-speed nonlooping win cue', async () => {
  const h = harness(), animations = reels();
  h.audio.unlock(); h.audio.play(7, animations);
  await flush();
  const rolling = h.nodes.find(node => node.kind === 'noise');
  h.audio.finish(7); h.audio.finish(7);
  await flush();
  const sources = h.nodes.filter(node => node.kind === 'noise');
  assert.equal(sources.length, 2);
  const cue = sources[1];
  assert.ok(rolling.stopped); assert.equal(cue.loop, false);
  assert.equal(cue.playbackRate.value, 1); assert.deepEqual(cue.startArgs, [0, 0]);
  // React cleanup and last-animation completion run after finalizeSpin.
  h.audio.stop(7); animations.forEach(animation => animation.finish());
  await flush();
  assert.ok(!cue.stopped, 'run-specific cleanup must not stop reveal cue');
  h.audio.stop(); assert.ok(cue.stopped); assert.ok(cue.disconnected);
  h.audio.dispose();
});

test('reduced-motion settlement emits the cue without a reel play() call', async () => {
  const h = harness(); h.audio.unlock();
  h.audio.finish(11); h.audio.stop(11);
  await flush();
  const sources = h.nodes.filter(node => node.kind === 'noise');
  assert.equal(sources.length, 1); assert.equal(sources[0].loop, false);
  h.audio.finish(11); await flush(); assert.equal(h.nodes.filter(node => node.kind === 'noise').length, 1);
  h.audio.dispose();
});

test('Stop/Restart cancel pending cue loading so it never starts late', async () => {
  let resolve;
  const h = harness(() => new Promise(yes => {resolve = yes;}));
  h.audio.unlock(); h.audio.finish(12); h.audio.stop();
  resolve(); await flush();
  assert.equal(h.nodes.filter(node => node.kind === 'noise').length, 0);
  h.audio.dispose();
});

test('a new accepted play stops the previous cue and invalidates pending finishes', async () => {
  const h = harness(); h.audio.unlock(); h.audio.finish(1); await flush();
  const cue = h.nodes.find(node => node.kind === 'noise');
  h.audio.play(2, reels()); await flush(); assert.ok(cue.stopped);
  h.audio.finish(1); await flush();
  assert.equal(h.nodes.filter(node => node.kind === 'noise').length, 2, 'old result cannot emit another cue');
  h.audio.finish(2); await flush();
  const newCue = h.nodes.filter(node => node.kind === 'noise').at(-1);
  assert.equal(newCue.loop, false);
  h.audio.dispose(); assert.ok(newCue.disconnected);
});

test('hidden or disposed pages cannot emit delayed reveal cues', async () => {
  const h = harness(); h.audio.unlock(); h.document.hidden = true;
  h.audio.finish(5); await flush(); assert.equal(h.nodes.length, 0);
  h.audio.dispose(); h.document.hidden = false; h.audio.finish(6); await flush();
  assert.equal(h.nodes.length, 0);
});
