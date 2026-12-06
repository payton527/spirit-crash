import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const compiled = ts.transpileModule(
  readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8") + `\nexport const testRules = { OUTCOME_RULES, THEORETICAL_RTP, rollOutcome, makeVisibleResult, makeSpinTrack, REELS, rankRuns, localDayKey };`,
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } },
).outputText;
const motionSource = ts.transpileModule(
  readFileSync(new URL("../lib/reel-motion.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const motion = {};
vm.runInNewContext(motionSource, { exports: motion });

class SilentAudio {
  preload() { return Promise.resolve(); }
  unlock() {}
  tryAutoplay() { return Promise.resolve(false); }
  play() {}
  ensurePlaying() { return Promise.resolve(); }
  keepGoing() { return Promise.resolve(); }
  finish() {}
  stop() {}
  dispose() {}
}

// Execute the actual page code without editing production exports. Real audio has
// its own tests; only audio side effects and React's scheduling are mocked here.
export function loadPage(globals = {}, react = require("react"), resultAudio = SilentAudio, reelAudio = SilentAudio) {
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    require(name) {
      if (name === "react") return react;
      if (name === "../lib/reel-audio") return { ReelAudio: reelAudio };
      if (name === "../lib/result-audio") return { ResultAudio: resultAudio };
      if (name === "../lib/reel-motion") return motion;
      return require(name);
    },
    ...globals,
  });
  return exports;
}

export function textContent(node) {
  if (node == null || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (typeof node !== "object") return String(node);
  return textContent(node.props?.children);
}

export function findNodes(node, predicate, found = []) {
  if (Array.isArray(node)) node.forEach((child) => findNodes(child, predicate, found));
  else if (node && typeof node === "object") {
    if (predicate(node)) found.push(node);
    findNodes(node.props?.children, predicate, found);
  }
  return found;
}

// A deliberately small hook runner. It invokes page callbacks/effects and real
// JSX, but not DOM layout/Web Animations or physical MIDI hardware. Missing reel
// DOM refs use the application's existing 120 ms settlement fallback.
export function createMachine({ midi = true, autoplay = false, reducedMotion = false } = {}) {
  const hooks = [];
  const timers = new Map();
  const storage = new Map();
  const messages = [];
  const musicEvents = [];
  const reelEvents = [];
  const documentListeners = new Map();
  const windowListeners = new Map();
  const randomQueue = [];
  let cursor = 0, dirty = true, now = 0, nextTimer = 0, seed = 123456;
  let midiRequests = 0, musicPlaying = null;
  let tree, effects = [];
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = { value: typeof initial === "function" ? initial() : initial };
      return [hooks[index].value, (update) => {
        const next = typeof update === "function" ? update(hooks[index].value) : update;
        if (!Object.is(next, hooks[index].value)) { hooks[index].value = next; dirty = true; }
      }];
    },
    useRef(initial) {
      const index = cursor++;
      hooks[index] ??= { current: initial };
      return hooks[index];
    },
    useCallback(callback, deps) {
      const index = cursor++;
      if (!sameDeps(hooks[index]?.deps, deps)) hooks[index] = { value: callback, deps };
      return hooks[index].value;
    },
    useEffect(callback, deps) {
      const index = cursor++;
      if (!sameDeps(hooks[index]?.deps, deps)) {
        const old = hooks[index];
        const effect = { deps, cleanup: undefined };
        hooks[index] = effect;
        effects.push(() => { old?.cleanup?.(); effect.cleanup = callback(); });
      }
    },
  };
  const output = {
    id: "loop-port", name: "loopMIDI Port", manufacturer: "Test", state: "connected",
    send(data) { messages.push(Array.from(data)); },
  };
  const access = { outputs: new Map([[output.id, output]]), onstatechange: null };
  class ResultAudioProbe {
    constructor(onState) { this.onState = onState; }
    unlock() { musicEvents.push({ event: "unlock", at: now }); return Promise.resolve(); }
    tryAutoplay(result) {
      musicEvents.push({ event: "autoplay", result, at: now });
      if (autoplay) this.play(result);
      return Promise.resolve(autoplay);
    }
    preload() { musicEvents.push({ event: "preload", at: now }); }
    ensurePlaying(result) {
      musicEvents.push({ event: "ensure", result, at: now });
      if (musicPlaying === result) return Promise.resolve();
      return this.play(result);
    }
    keepGoing(result) {
      musicEvents.push({ event: "keep", result, at: now });
      if (musicPlaying) return Promise.resolve();
      return this.play(result);
    }
    play(result) {
      musicEvents.push({ event: "play", result, at: now });
      musicPlaying = result;
      this.onState({ status: "playing", result });
      return Promise.resolve();
    }
    stop() {
      musicEvents.push({ event: "stop", at: now });
      musicPlaying = null;
      this.onState({ status: "idle", result: null });
    }
    dispose() { musicEvents.push({ event: "dispose", at: now }); musicPlaying = null; }
  }
  class ReelAudioProbe {
    preload() { reelEvents.push({ event: "preload", at: now }); return Promise.resolve(); }
    unlock() { reelEvents.push({ event: "unlock", at: now }); }
    play(id) { reelEvents.push({ event: "play", id, at: now }); }
    finish(id) { reelEvents.push({ event: "finish", id, at: now }); }
    stop(id) { reelEvents.push({ event: "stop", id, at: now }); }
    dispose() { reelEvents.push({ event: "dispose", at: now }); }
  }
  const document = {
    hidden: false,
    addEventListener(name, callback) { documentListeners.set(name, callback); },
    removeEventListener(name) { documentListeners.delete(name); },
  };
  const mockMath = Object.create(Math);
  mockMath.random = () => {
    if (randomQueue.length) return randomQueue.shift();
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const { default: Home } = loadPage({
    Math: mockMath,
    navigator: midi ? { requestMIDIAccess: async () => { midiRequests += 1; return access; } } : {},
    document,
    window: {
      matchMedia: () => ({ matches: reducedMotion }),
      addEventListener(name, callback) { windowListeners.set(name, callback); },
      removeEventListener(name) { windowListeners.delete(name); },
      confirm: () => true,
      setTimeout(callback, delay = 0) { timers.set(++nextTimer, { at: now + delay, callback }); return nextTimer; },
      clearTimeout(id) { timers.delete(id); },
      localStorage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: (key) => storage.delete(key),
      },
    },
  }, react, ResultAudioProbe, ReelAudioProbe);

  function render() {
    let iterations = 0;
    do {
      if (++iterations > 30) throw new Error("Hook harness render did not settle");
      dirty = false; cursor = 0; effects = [];
      tree = Home();
      effects.forEach((effect) => effect());
    } while (dirty);
    return tree;
  }
  async function flush() {
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
      if (dirty) render();
    }
  }
  async function advance(milliseconds) {
    const end = now + milliseconds;
    let iterations = 0;
    while (true) {
      if (++iterations > 1000) throw new Error("Hook harness timers did not settle");
      const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]); now = next[1].at;
      next[1].callback();
      await flush();
    }
    now = end;
    await flush();
  }
  function button(label) {
    const buttons = findNodes(tree, (node) => node.type === "button");
    const exact = buttons.filter((node) => node.props["aria-label"] === label || textContent(node) === label);
    const found = exact.length ? exact : buttons.filter((node) => textContent(node).includes(label));
    if (found.length !== 1) throw new Error(`Expected one button ${JSON.stringify(label)}, found ${found.length}`);
    return found[0];
  }
  function click(label) {
    const node = button(label);
    if (node.props.disabled) throw new Error(`Button ${JSON.stringify(label)} is disabled`);
    node.props.onClick();
    render();
  }
  render();
  return {
    get tree() { return tree; }, messages, storage, output, access, musicEvents, reelEvents,
    get midiRequests() { return midiRequests; },
    get musicPlaying() { return musicPlaying; },
    hide() { document.hidden = true; documentListeners.get("visibilitychange")?.(); render(); },
    show() { document.hidden = false; documentListeners.get("visibilitychange")?.(); render(); },
    gesture(type = "pointerdown", extra = {}) {
      const event = { type, isTrusted: true, repeat: false, key: "Enter", target: { closest: () => null }, ...extra };
      documentListeners.get(type)?.(event);
      windowListeners.get(type)?.(event);
      render();
    },
    unmount() { hooks.forEach((hook) => hook?.cleanup?.()); },
    button, click, render, advance, flush,
    chooseOutcome(value) { randomQueue.push(value); },
    notes() { return messages.filter((message) => message[0] === 0x90).map((message) => message[1]); },
    stat(label) {
      const node = findNodes(tree, (node) => node.props?.className === "stat" && textContent(node.props.children[0]) === label)[0];
      if (!node) throw new Error(`No stat ${label}`);
      return textContent(node.props.children[1]);
    },
  };
}
