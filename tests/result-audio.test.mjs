import assert from 'node:assert/strict';
import {afterEach, beforeEach, test} from 'node:test';
import {ResultAudio} from '../lib/result-audio.ts';

const originalFetch = globalThis.fetch, originalContext = globalThis.AudioContext;
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => {resolve = yes; reject = no;}); return {promise, resolve, reject}; };
let contexts, fetches, states, engine, fetchImplementation, decodeImplementation;
const buffer = (name = '') => {
  const channels = [new Float32Array(4000).fill(0.2), new Float32Array(4000).fill(-0.3)];
  channels[0][3999] = -0.3; channels[1][3999] = 0.6;
  return {name, duration: 4, length: 4000, sampleRate: 1000, numberOfChannels: 2, getChannelData: i => channels[i]};
};
class Param {
  value = 1; calls = [];
  setValueAtTime(value, time) {this.value = value; this.calls.push(['set', value, time]);}
  linearRampToValueAtTime(value, time) {this.calls.push(['ramp', value, time]);}
  cancelScheduledValues(time) {this.calls.push(['cancel', time]);}
}
class Source {
  playbackRate = {value: 3}; startCalls = []; stopCalls = []; disconnectCalls = 0;
  connect(target) {return target;}
  start(...args) {this.startCalls.push(args);}
  stop(...args) {this.stopCalls.push(args);}
  disconnect() {this.disconnectCalls++;}
  finish() {this.onended?.();}
}
class Gain {
  gain = new Param(); disconnectCalls = 0;
  connect(target) {return target;}
  disconnect() {this.disconnectCalls++;}
}
class Context {
  state = 'suspended'; currentTime = 3; destination = {}; sources = []; gains = []; resumes = 0; decodes = []; closed = 0;
  constructor() {contexts.push(this);}
  resume() {this.resumes++; this.state = 'running'; return Promise.resolve();}
  close() {this.closed++; this.state = 'closed'; return Promise.resolve();}
  createBufferSource() {const source = new Source(); this.sources.push(source); return source;}
  createGain() {const gain = new Gain(); this.gains.push(gain); return gain;}
  decodeAudioData(bytes) {const name = new TextDecoder().decode(bytes); this.decodes.push(name); return decodeImplementation(name);}
}
beforeEach(() => {
  contexts = []; fetches = []; states = [];
  fetchImplementation = async url => ({ok: true, arrayBuffer: async () => new TextEncoder().encode(url).buffer});
  decodeImplementation = async name => buffer(name);
  globalThis.fetch = url => {fetches.push(url); return fetchImplementation(url);};
  globalThis.AudioContext = Context;
  engine = new ResultAudio(state => states.push(state));
});
afterEach(() => {engine.dispose(); globalThis.fetch = originalFetch; if (originalContext) globalThis.AudioContext = originalContext; else delete globalThis.AudioContext;});

test('prefetch is silent; unlock predecodes all five current assets, including Menu and Game Over', async () => {
  engine.preload(); await tick();
  assert.equal(contexts.length, 0); assert.deepEqual(states, []);
  assert.equal(fetches[0], './music/menu-v2.wav', 'initial menu music has first preload priority');
  await engine.unlock(); await tick();
  assert.deepEqual(fetches.sort(), ['./music/game-over-v2.wav','./music/jackpot.wav','./music/menu-v2.wav','./music/miss.wav','./music/near-miss-v3.wav']);
  assert.equal(contexts[0].decodes.length, 5);
  assert.deepEqual(states, []);
  await engine.play('GAME OVER');
  assert.equal(contexts[0].decodes.length, 5, 'terminal state needs no additional decode');
  assert.equal(engine.current, 'GAME OVER'); assert.equal(engine.isPlaying, true);
});

test('all music loops naturally with original duration and playback speed', async () => {
  await engine.unlock();
  for (const result of ['MENU','MISS','NEAR MISS','JACKPOT','GAME OVER']) {
    await engine.play(result);
    const source = contexts[0].sources.at(-1);
    assert.equal(source.loop, true); assert.equal(source.loopStart, 0); assert.equal(source.loopEnd, 4);
    assert.equal(source.playbackRate.value, 1); assert.deepEqual(source.startCalls, [[0,0]]);
    assert.deepEqual(states.at(-1), {status: 'playing', result});
  }
});

test('Start and Roll keep the existing Menu/result loop without rewind', async () => {
  await engine.unlock(); await engine.ensurePlaying('MENU');
  const menu = contexts[0].sources[0];
  await engine.ensurePlaying('MENU'); await engine.keepGoing('MENU');
  assert.equal(contexts[0].sources.length, 1); assert.deepEqual(menu.stopCalls, []);
  await engine.play('MISS'); const miss = contexts[0].sources.at(-1);
  await engine.keepGoing('MENU');
  assert.equal(engine.current, 'MISS'); assert.deepEqual(miss.stopCalls, []);
  assert.equal(contexts[0].sources.length, 2);
});

test('a pending identical Menu request is shared and not canceled by Start/Roll', async () => {
  const pending = deferred(); decodeImplementation = name => name.includes('menu') ? pending.promise : Promise.resolve(buffer(name));
  await engine.unlock();
  const first = engine.ensurePlaying('MENU');
  assert.equal(engine.ensurePlaying('MENU'), first); assert.equal(engine.keepGoing(), first);
  pending.resolve(buffer('menu')); await first;
  assert.equal(contexts[0].sources.length, 1); assert.equal(engine.current, 'MENU');
});

test('replacement keeps old music during decode then performs a 10 ms handoff', async () => {
  const pending = deferred(); decodeImplementation = name => name.includes('jackpot') ? pending.promise : Promise.resolve(buffer(name));
  await engine.unlock(); await engine.play('MENU');
  const old = contexts[0].sources[0];
  const replacing = engine.play('JACKPOT'); await tick();
  assert.deepEqual(old.stopCalls, []); assert.equal(engine.current, 'MENU');
  pending.resolve(buffer('jackpot')); await replacing;
  assert.deepEqual(old.stopCalls, [[3.01]]);
  assert.equal(engine.current, 'JACKPOT');
  assert.ok(contexts[0].gains.at(-1).gain.calls.some(call => call[0] === 'ramp' && call[1] === 1 && call[2] === 3.01));
  old.finish(); assert.equal(old.disconnectCalls, 1);
  assert.equal(engine.current, 'JACKPOT');
});

test('Stop cancels pending replacement and both active/retiring fade voices', async () => {
  await engine.unlock(); await engine.play('MENU'); await engine.play('MISS');
  const before = contexts[0].sources.slice();
  engine.stop();
  assert.ok(before.every(source => source.disconnectCalls === 1));
  assert.ok(contexts[0].gains.every(gain => gain.disconnectCalls === 1));
  assert.equal(engine.current, null); assert.equal(engine.isPlaying, false);
  assert.deepEqual(states.at(-1), {status:'idle', result:null});
});

test('Stop while Menu is decoding cannot revive music later', async () => {
  const pending = deferred(); decodeImplementation = name => name.includes('menu') ? pending.promise : Promise.resolve(buffer(name));
  await engine.unlock(); const playing = engine.play('MENU'); engine.stop();
  const count = states.length; pending.resolve(buffer()); await playing;
  assert.equal(contexts[0].sources.length, 0); assert.equal(states.length, count);
});

test('a newer request supersedes delayed result decoding without silencing its background', async () => {
  const pending = deferred(); decodeImplementation = name => name.includes('miss.wav') ? pending.promise : Promise.resolve(buffer(name));
  await engine.unlock(); await engine.play('MENU');
  const old = engine.play('MISS'); await engine.play('GAME OVER'); pending.resolve(buffer()); await old;
  assert.equal(engine.current, 'GAME OVER'); assert.equal(contexts[0].sources.length, 2);
});

test('reselecting active Menu cancels a pending different result without restart', async () => {
  const pending = deferred(); decodeImplementation = name => name.includes('jackpot') ? pending.promise : Promise.resolve(buffer(name));
  await engine.unlock(); await engine.play('MENU'); const old = engine.play('JACKPOT');
  await engine.ensurePlaying('MENU'); pending.resolve(buffer()); await old;
  assert.equal(engine.current, 'MENU'); assert.equal(contexts[0].sources.length, 1);
});

test('failed replacement reports the error and leaves prior music audible; retry works', async () => {
  let fail = true; fetchImplementation = async url => {
    if (url.includes('game-over') && fail) return {ok:false,status:503};
    return {ok:true,arrayBuffer:async()=>new TextEncoder().encode(url).buffer};
  };
  await engine.unlock(); await tick(); await engine.play('MENU'); await engine.play('GAME OVER');
  assert.equal(engine.current, 'MENU'); assert.equal(states.at(-1).status,'error');
  assert.match(states.at(-1).message,/503.*MENU continues playing/);
  fail = false; await engine.play('GAME OVER'); assert.equal(engine.current,'GAME OVER');
});

test('seam smoothing preserves duration, stereo, and interior samples', async () => {
  await engine.unlock(); await engine.play('MENU'); const b = contexts[0].sources[0].buffer;
  assert.equal(b.length,4000); assert.equal(b.duration,4); assert.equal(b.numberOfChannels,2);
  assert.equal(Math.abs(b.getChannelData(0)[0]),0); assert.equal(Math.abs(b.getChannelData(0)[3999]),0);
  assert.ok(Math.abs(b.getChannelData(1)[4]+0.3)<1e-6);
});

test('permitted asynchronous autoplay starts Menu after resume without another click', async () => {
  const pending=deferred(); globalThis.AudioContext=class extends Context {
    resume(){this.resumes++; return pending.promise.then(()=>{this.state='running';});}
  };
  assert.equal(await engine.tryAutoplay('MENU'),false, 'a pending resume must not block the UI');
  assert.equal(contexts[0].sources.length,0); assert.deepEqual(states,[]);
  pending.resolve(); await tick();
  assert.equal(engine.current,'MENU'); assert.equal(engine.isPlaying,true);
  assert.equal(contexts[0].sources.length,1); assert.equal(contexts[0].sources[0].loop,true);
});

test('blocked autoplay returns promptly and Stop cancels its late resume', async () => {
  const pending=deferred(); globalThis.AudioContext=class extends Context {resume(){return pending.promise.then(()=>{this.state='running';});}};
  assert.equal(await engine.tryAutoplay('MENU'),false); engine.stop(); pending.resolve(); await tick();
  assert.equal(contexts[0].sources.length,0);
  await engine.unlock(); await engine.ensurePlaying('MENU'); assert.equal(engine.current,'MENU');
});

test('a gesture starts Menu once while the initial autoplay resume is pending', async () => {
  const pending=deferred(); globalThis.AudioContext=class extends Context {
    resume(){this.resumes++; if(this.resumes===1)return pending.promise; this.state='running'; return Promise.resolve();}
  };
  assert.equal(await engine.tryAutoplay('MENU'),false);
  const unlocking=engine.unlock(); const playing=engine.keepGoing('MENU');
  await unlocking; await playing;
  pending.resolve(); await tick();
  assert.equal(engine.current,'MENU'); assert.equal(contexts[0].sources.length,1);
  assert.deepEqual(contexts[0].sources[0].stopCalls,[]);
  assert.equal(await engine.tryAutoplay('MENU'),true, 'a repeated attempt reuses an audible menu');
  assert.equal(contexts[0].sources.length,1);
});

test('a newer music choice cancels a pending autoplay resume', async () => {
  const pending=deferred(); globalThis.AudioContext=class extends Context {
    resume(){this.resumes++; if(this.resumes===1)return pending.promise; this.state='running'; return Promise.resolve();}
  };
  assert.equal(await engine.tryAutoplay('MENU'),false);
  await engine.unlock(); await engine.ensurePlaying('JACKPOT');
  const count=states.length; pending.resolve(); await tick();
  assert.equal(engine.current,'JACKPOT'); assert.equal(contexts[0].sources.length,1);
  assert.equal(states.length,count, 'stale autoplay must not change current status');
});

test('disposing during autoplay resume prevents late Menu playback', async () => {
  const pending=deferred(); globalThis.AudioContext=class extends Context {
    resume(){return pending.promise.then(()=>{this.state='running';});}
  };
  assert.equal(await engine.tryAutoplay('MENU'),false); engine.dispose();
  const count=states.length; pending.resolve(); await tick();
  assert.equal(contexts[0].sources.length,0); assert.equal(states.length,count);
});

test('a new explicit gesture retries a previously hanging resume', async () => {
  const old=deferred(); globalThis.AudioContext=class extends Context {
    resume(){this.resumes++; if(this.resumes===1)return old.promise; this.state='running'; return Promise.resolve();}
  };
  void engine.unlock(); await engine.unlock(); await engine.play('MENU');
  assert.equal(engine.current,'MENU'); assert.equal(contexts[0].resumes,2);
  old.resolve(); await tick(); assert.equal(engine.current,'MENU');
});

test('a closed context recovers on the next explicit gesture', async () => {
  await engine.unlock(); await engine.play('MENU'); await contexts[0].close();
  await engine.unlock(); await engine.keepGoing();
  assert.equal(contexts.length,2); assert.equal(engine.current,'MENU'); assert.equal(engine.isPlaying,true);
});

test('allowed autoplay is canceled by Stop while its decode is pending', async () => {
  globalThis.AudioContext=class extends Context {state='running';};
  const pending=deferred(); decodeImplementation=()=>pending.promise;
  const trying=engine.tryAutoplay('MENU'); await tick(); engine.stop(); pending.resolve(buffer());
  assert.equal(await trying,false); assert.equal(contexts[0].sources.length,0);
});

test('dispose cancels decode, fades, and every subsequent action', async () => {
  await engine.unlock(); await engine.play('MENU'); await engine.play('MISS'); engine.dispose();
  const count=states.length; await engine.keepGoing(); await engine.ensurePlaying('MENU'); await engine.unlock(); engine.preload();
  assert.equal(states.length,count); assert.equal(contexts[0].closed,1);
  assert.ok(contexts[0].sources.every(source=>source.disconnectCalls===1));
});
