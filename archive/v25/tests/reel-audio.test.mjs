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
  const nodes = [], contexts = [], frames = new Map(), timers = new Map();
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
    start() { this.started = true; }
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
      return { numberOfChannels: channels, length, sampleRate, getChannelData: (i) => data[i] };
    }
    decodeAudioData() { return Promise.resolve(this.createBuffer()); }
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
  const { ReelAudio } = load("reel-audio", { window, document: { hidden: false }, fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }) }, { "./reel-motion": motion });
  return {
    audio: new ReelAudio(), nodes, contexts, frames, timers,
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

test("recorded mechanisms slow with each reel and stop without reviving canceled playback", async () => {
  const h = harness(), animations = reels();
  h.audio.unlock();
  h.audio.play(2, animations, motion.REEL_TURNS.map((turns) => turns * 5));
  await flush();
  const motors = h.nodes.filter((node) => node.kind === "noise");
  assert.equal(motors.length, 6);
  assert.ok(motors.every((motor) => motor.loop && motor.buffer));
  animations.forEach((animation, index) => { animation.currentTime = motion.REEL_DELAYS[index] + motion.REEL_DURATIONS[index] * 0.2; });
  h.frame();
  const fast = motors.map((motor) => motor.playbackRate.targets.at(-1));
  animations.forEach((animation, index) => { animation.currentTime = motion.REEL_DELAYS[index] + motion.REEL_DURATIONS[index] * 0.8; });
  h.frame();
  motors.forEach((motor, index) => assert.ok(motor.playbackRate.targets.at(-1) < fast[index]));
  animations[0].finish();
  await flush();
  assert.ok(motors[0].stopped && motors[1].stopped);
  assert.ok(!motors[2].stopped && !motors[3].stopped, "other shafts continue independently");
  h.audio.stop(2);
  assert.equal(h.frames.size, 0);
  animations[1].finish(); animations[2].finish();
  await flush();
  h.audio.dispose();
  assert.equal(h.timers.size, 0);
  assert.equal(h.contexts[0].state, "closed");
  assert.ok(h.nodes.every((node) => node.disconnected));
});
