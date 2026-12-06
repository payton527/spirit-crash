import assert from "node:assert/strict";
import test from "node:test";
import { createMachine, findNodes, loadPage, textContent } from "./page-harness.mjs";

test("outcome intervals exactly preserve 5% Jackpot / 10% Near Miss / 85% Miss", () => {
  let value = 0;
  const math = Object.create(Math);
  math.random = () => value;
  const { testRules: rules } = loadPage({ Math: math });
  assert.equal(rules.THEORETICAL_RTP, 65);
  for (const [sample, expected] of [[0, "JACKPOT"], [0.049999, "JACKPOT"], [0.05, "NEAR MISS"], [0.149999, "NEAR MISS"], [0.15, "MISS"], [0.999999, "MISS"]]) {
    value = sample;
    assert.equal(rules.rollOutcome(), expected);
  }
  assert.equal(rules.OUTCOME_RULES.reduce((sum, rule) => sum + rule.probability, 0), 100);
});

test("every reel track ends with its target in the middle result position", () => {
  const { testRules: rules } = loadPage();
  for (const reel of rules.REELS) {
    for (const current of reel) for (const target of reel) {
      const track = rules.makeSpinTrack(reel, current, target, 3);
      assert.equal(track[1], current);
      assert.equal(track.at(-2), target);
      assert.ok(track.length >= 18);
    }
  }
});

test("rank sorting is by credits, then spins, wins, and earlier completion", () => {
  const { testRules: rules } = loadPage();
  const entries = [
    { id: "small", finalCredits: 100, spins: 100, wins: 20, playedAt: 1 },
    { id: "late", finalCredits: 1000, spins: 3, wins: 2, playedAt: 3 },
    { id: "early", finalCredits: 1000, spins: 3, wins: 2, playedAt: 2 },
    { id: "few-wins", finalCredits: 1000, spins: 3, wins: 1, playedAt: 1 },
    { id: "few-spins", finalCredits: 1000, spins: 2, wins: 2, playedAt: 1 },
  ];
  assert.deepEqual(Array.from(rules.rankRuns(entries), (entry) => entry.id), ["early", "late", "few-wins", "few-spins", "small"]);
  assert.equal(entries[0].id, "small", "sorting must not mutate stored history");
});

async function ready(options = {}) {
  const machine = createMachine(options);
  await machine.advance(0);
  if (options.mode !== "BROWSER") {
    machine.click("ABLETON MIDI");
    await machine.advance(0);
  }
  machine.click("START THE MACHINE");
  return machine;
}

test("explicit MIDI mode auto-selects loopMIDI and sends 40 once; first Roll skips 41 and later Rolls send it", async () => {
  const machine = await ready();
  assert.deepEqual(machine.notes(), [40]);
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  assert.equal(machine.stat("CREDITS"), "2970");
  assert.deepEqual(machine.notes(), [40], "result MIDI must wait for settlement");
  assert.equal(machine.button("ROLLING").props.disabled, true);
  await machine.advance(120);
  assert.deepEqual(machine.notes(), [40, 36]);
  assert.equal(machine.stat("SPINS / WINS"), "1 / 0");
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  assert.deepEqual(machine.notes(), [40, 36, 41]);
  await machine.advance(120);
  assert.deepEqual(machine.notes(), [40, 36, 41, 36]);
  machine.click("RESTART");
  assert.deepEqual(machine.notes(), [40, 36, 41, 36, 41]);
  assert.ok(textContent(machine.tree).includes("START THE MACHINE"));
  machine.click("START THE MACHINE");
  assert.equal(machine.stat("CREDITS"), "3000");
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  assert.equal(machine.notes().at(-1), 41, "Restart must not reset the first-Roll exception");
  await machine.advance(300);
  for (const message of machine.messages.filter((message) => message[0] === 0x90)) {
    assert.ok(machine.messages.some((off) => off[0] === 0x80 && off[1] === message[1] && off[2] === 0));
  }
});

test("Browser Music is the default and never requests MIDI permission on load, Start, or Roll", async () => {
  const machine = createMachine();
  await machine.advance(0);
  assert.equal(machine.button("BROWSER MUSIC").props["aria-pressed"], true);
  assert.equal(machine.midiRequests, 0);
  assert.equal(machine.musicEvents.some((event) => event.event === "play"), false);
  machine.click("START THE MACHINE");
  assert.ok(machine.musicEvents.some((event) => event.event === "unlock"));
  assert.ok(machine.musicEvents.some((event) => event.event === "preload"));
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  assert.equal(machine.musicPlaying, "MISS");
  assert.equal(machine.midiRequests, 0);
  assert.deepEqual(machine.messages, []);
});

for (const scenario of [
  { type: "MISS", sample: 0.5, credits: 2970 },
  { type: "NEAR MISS", sample: 0.06, credits: 3015 },
  { type: "JACKPOT", sample: 0.01, credits: 3270 },
]) {
  test(`Browser ${scenario.type} music begins only after settlement without MIDI support`, async () => {
    const machine = await ready({ mode: "BROWSER", midi: false });
    machine.chooseOutcome(scenario.sample);
    machine.click("PULL CHANCE");
    assert.equal(machine.musicPlaying, "MENU");
    await machine.advance(119);
    assert.equal(machine.musicEvents.filter((event) => event.event === "play").length, 1);
    await machine.advance(1);
    assert.equal(machine.musicPlaying, scenario.type);
    assert.equal(machine.stat("CREDITS"), String(scenario.credits));
    assert.deepEqual(machine.musicEvents.filter((event) => event.event === "play").map(({ result, at }) => ({ result, at })), [{ result: "MENU", at: 0 }, { result: scenario.type, at: 120 }]);
    assert.deepEqual(machine.messages, []);
    await machine.advance(10000);
    assert.equal(machine.musicEvents.filter((event) => event.event === "play").length, 2);
  });
}

test("Roll keeps the old music and repeated results continue without restarting; a different result switches on settle", async () => {
  const machine = await ready({ mode: "BROWSER" });
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  assert.equal(machine.musicPlaying, "MISS");
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  assert.equal(machine.musicPlaying, "MISS");
  const playsBefore = machine.musicEvents.filter((event) => event.event === "play");
  assert.equal(playsBefore.length, 2);
  await machine.advance(120);
  assert.equal(machine.musicPlaying, "MISS");
  assert.deepEqual(machine.musicEvents.filter((event) => event.event === "play").map((event) => event.at), [0, 120]);
  assert.equal(machine.musicEvents.filter((event) => event.event === "stop").length, 0);
  machine.chooseOutcome(0.06);
  machine.click("PULL CHANCE");
  await machine.advance(119);
  assert.equal(machine.musicPlaying, "MISS");
  await machine.advance(1);
  assert.equal(machine.musicPlaying, "NEAR MISS");
  assert.deepEqual(machine.musicEvents.filter((event) => event.event === "play").map(({ result, at }) => ({ result, at })), [{ result: "MENU", at: 0 }, { result: "MISS", at: 120 }, { result: "NEAR MISS", at: 360 }]);
});

test("a new Roll cuts the preceding reel ending before unlocking the next reel but never stops background music", async () => {
  const machine = await ready({ mode: "BROWSER" });
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  assert.equal(machine.reelEvents.filter((event) => event.event === "finish").length, 1);
  assert.equal(machine.musicPlaying, "MISS");
  const beforeReel = machine.reelEvents.length;
  const beforeMusic = machine.musicEvents.length;
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  assert.deepEqual(machine.reelEvents.slice(beforeReel, beforeReel + 2).map(({ event, id }) => ({ event, id })), [{ event: "stop", id: undefined }, { event: "unlock", id: undefined }]);
  assert.equal(machine.musicEvents.slice(beforeMusic).some((event) => event.event === "stop" || event.event === "play"), false);
  assert.equal(machine.musicPlaying, "MISS");
  await machine.advance(120);
  assert.equal(machine.reelEvents.filter((event) => event.event === "finish").length, 2);
});

test("Browser Restart requests MENU without stopping background first, and a second Restart does not rewind MENU", async () => {
  const machine = await ready({ mode: "BROWSER" });
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  const restart = machine.button("RESTART").props.onClick;
  const beforeMusic = machine.musicEvents.length;
  machine.click("RESTART");
  const switching = machine.musicEvents.slice(beforeMusic);
  assert.equal(switching.some((event) => event.event === "stop"), false, "engine must keep the current source alive until MENU has loaded");
  assert.ok(switching.some((event) => event.event === "ensure" && event.result === "MENU"));
  assert.equal(machine.musicPlaying, "MENU");
  const menuPlays = machine.musicEvents.filter((event) => event.event === "play" && event.result === "MENU").length;
  restart(); // A queued second activation must not restart the same loop.
  machine.render();
  assert.equal(machine.musicEvents.filter((event) => event.event === "play" && event.result === "MENU").length, menuPlays);
  assert.equal(machine.musicPlaying, "MENU");
});

for (const action of ["STOP", "RESTART"]) {
  test(`${action} replaces Browser Music with the correct screen sound and does not send external MIDI`, async () => {
    const machine = await ready({ mode: "BROWSER" });
    machine.chooseOutcome(0.5);
    machine.click("PULL CHANCE");
    await machine.advance(120);
    assert.equal(machine.musicPlaying, "MISS");
    machine.click(action);
    const expected = action === "RESTART" ? "MENU" : null;
    assert.equal(machine.musicPlaying, expected);
    await machine.advance(10000);
    assert.equal(machine.musicPlaying, expected);
    assert.equal(machine.musicEvents.filter((event) => event.event === "play").length, action === "RESTART" ? 3 : 2);
    assert.deepEqual(machine.messages, []);
  });
}

test("blocked initial menu autoplay leaves an explicit sound action and does not request MIDI", async () => {
  const machine = createMachine({ midi: false });
  await machine.advance(0);
  assert.deepEqual(machine.musicEvents.filter((event) => event.event === "autoplay").map((event) => event.result), ["MENU"]);
  assert.equal(machine.musicPlaying, null);
  assert.equal(machine.button("ENABLE MENU SOUND").props.disabled ?? false, false);
  assert.equal(machine.midiRequests, 0);
  assert.equal(machine.button("START THE MACHINE").props.disabled ?? false, false, "sound permission must not block starting the game");
});

for (const gesture of ["pointerdown", "keydown"]) {
  test(`the first menu ${gesture} unlocks MENU and later gestures do not restart it`, async () => {
    const machine = createMachine({ midi: false });
    await machine.advance(0);
    assert.equal(machine.musicPlaying, null);
    machine.gesture(gesture);
    await machine.flush();
    assert.equal(machine.musicPlaying, "MENU");
    assert.ok(machine.musicEvents.some((event) => event.event === "unlock"));
    machine.gesture(gesture);
    await machine.flush();
    assert.equal(machine.musicEvents.filter((event) => event.event === "play").length, 1);
    machine.click("START THE MACHINE");
    machine.chooseOutcome(0.5);
    machine.click("PULL CHANCE");
    await machine.advance(120);
    machine.gesture(gesture);
    await machine.flush();
    assert.equal(machine.musicPlaying, "MISS", "the menu gesture listener must not override gameplay music");
  });
}

test("Start itself enables MENU when no prior gesture or autoplay succeeded", async () => {
  const machine = createMachine({ midi: false });
  await machine.advance(0);
  machine.click("START THE MACHINE");
  await machine.flush();
  assert.equal(machine.musicPlaying, "MENU");
  assert.deepEqual(machine.musicEvents.filter((event) => event.event === "play").map((event) => event.result), ["MENU"]);
  assert.equal(machine.musicEvents.some((event) => event.event === "stop"), false);
});

test("menu sound keyboard activation accepts Space but not navigation keys, and respects MIDI mode", async () => {
  const machine = createMachine();
  await machine.advance(0);
  machine.gesture("keydown", { key: "Tab" });
  assert.equal(machine.musicPlaying, null);
  machine.click("ABLETON MIDI");
  await machine.advance(0);
  machine.gesture("pointerdown");
  assert.equal(machine.musicPlaying, null);
  machine.click("BROWSER MUSIC");
  machine.click("STOP MUSIC");
  machine.gesture("keydown", { key: " " });
  assert.equal(machine.musicPlaying, "MENU");
});

for (const reducedMotion of [false, true]) {
  for (const scenario of [
    { type: "MISS", sample: 0.5 },
    { type: "NEAR MISS", sample: 0.06 },
    { type: "JACKPOT", sample: 0.01 },
    { type: "GAME OVER", sample: 0.5, allIn: true },
  ]) {
    test(`${scenario.type} requests exactly one reel finishing cue with ${reducedMotion ? "reduced-motion" : "missing-animation"} settlement`, async () => {
      const machine = await ready({ mode: "BROWSER", reducedMotion });
      if (scenario.allIn) {
        machine.click("ALL IN");
        machine.click("BACK TO GAME");
      }
      machine.chooseOutcome(scenario.sample);
      const roll = machine.button("PULL CHANCE").props.onClick;
      roll();
      roll();
      machine.render();
      const settlement = reducedMotion ? 80 : 120;
      await machine.advance(settlement - 1);
      assert.equal(machine.reelEvents.filter((event) => event.event === "finish").length, 0);
      await machine.advance(1);
      assert.equal(machine.musicPlaying, scenario.type);
      assert.deepEqual(machine.reelEvents.filter((event) => event.event === "finish").map(({ id, at }) => ({ id, at })), [{ id: 1, at: settlement }]);
      await machine.advance(10000);
      assert.equal(machine.reelEvents.filter((event) => event.event === "finish").length, 1, "watchdogs, rendering, and cleanup must not retrigger the ending");
      machine.click("RESTART");
      assert.equal(machine.reelEvents.filter((event) => event.event === "finish").length, 1);
      assert.ok(machine.reelEvents.some((event) => event.event === "stop" && event.id === undefined), "navigation stops every reel sound, including the finishing cue");
    });
  }
}

test("canceling a pending run with Restart never requests a finishing cue", async () => {
  const machine = await ready({ mode: "BROWSER" });
  const restart = machine.button("RESTART").props.onClick;
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  restart();
  machine.render();
  await machine.advance(10000);
  assert.equal(machine.reelEvents.filter((event) => event.event === "finish").length, 0);
  assert.equal(machine.musicPlaying, "MENU");
});

test("allowed initial autoplay starts MENU once and Start keeps it playing without restarting", async () => {
  const machine = createMachine({ autoplay: true });
  await machine.advance(0);
  assert.equal(machine.musicPlaying, "MENU");
  assert.equal(machine.musicEvents.filter((event) => event.event === "play").length, 1);
  machine.click("START THE MACHINE");
  assert.equal(machine.musicPlaying, "MENU");
  await machine.advance(10000);
  assert.equal(machine.musicPlaying, "MENU");
  assert.equal(machine.musicEvents.filter((event) => event.event === "play").length, 1, "Start must not rewind the playing Menu");
  assert.equal(machine.midiRequests, 0);
});

test("enabling menu sound starts MENU, which continues across Start and Roll until result settlement", async () => {
  const machine = createMachine({ midi: false });
  await machine.advance(0);
  machine.click("ENABLE MENU SOUND");
  await machine.flush();
  assert.equal(machine.musicPlaying, "MENU");
  assert.ok(machine.musicEvents.some((event) => event.event === "unlock"));
  machine.click("START THE MACHINE");
  assert.equal(machine.musicPlaying, "MENU");
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(119);
  assert.equal(machine.musicPlaying, "MENU");
  await machine.advance(1);
  assert.equal(machine.musicPlaying, "MISS");
  assert.deepEqual(machine.musicEvents.filter((event) => event.event === "play").map((event) => event.result), ["MENU", "MISS"]);
});

test("Browser Game Over music replaces the losing result and Return to Start switches to MENU", async () => {
  const machine = await ready({ mode: "BROWSER", midi: false });
  machine.click("ALL IN");
  machine.click("BACK TO GAME");
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(119);
  assert.equal(machine.musicPlaying, "MENU");
  await machine.advance(1);
  assert.equal(machine.musicPlaying, "GAME OVER");
  assert.equal(findNodes(machine.tree, (node) => node.props?.className === "game-over-spectacle").length, 1);
  assert.deepEqual(machine.musicEvents.filter((event) => event.event === "play").map((event) => event.result), ["MENU", "GAME OVER"], "Game Over must not briefly start Miss underneath it");
  await machine.advance(10000);
  assert.equal(machine.musicPlaying, "GAME OVER");
  machine.click("RETURN TO START");
  assert.equal(machine.musicPlaying, "MENU");
  assert.deepEqual(machine.musicEvents.filter((event) => event.event === "play").map((event) => event.result), ["MENU", "GAME OVER", "MENU"]);
  assert.ok(textContent(machine.tree).includes("START THE MACHINE"));
  assert.deepEqual(machine.messages, []);
});

test("Game Over includes a visible playback recovery button that does not repeat settlement or the finishing cue", async () => {
  const machine = await ready({ mode: "BROWSER", midi: false });
  machine.click("ALL IN");
  machine.click("BACK TO GAME");
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  assert.equal(machine.musicPlaying, "GAME OVER");
  machine.hide();
  machine.show();
  assert.equal(machine.musicPlaying, null);
  const dialog = findNodes(machine.tree, (node) => node.props?.role === "dialog" && node.props?.className?.startsWith("game-over-screen"))[0];
  assert.ok(dialog);
  assert.equal(findNodes(dialog, (node) => node.type === "button" && textContent(node) === "PLAY GAME OVER MUSIC").length, 1);
  machine.click("PLAY GAME OVER MUSIC");
  await machine.flush();
  assert.equal(machine.musicPlaying, "GAME OVER");
  assert.equal(machine.stat("CREDITS"), "0");
  assert.equal(machine.stat("SPINS / WINS"), "1 / 0");
  assert.equal(machine.reelEvents.filter((event) => event.event === "finish").length, 1);
  assert.deepEqual(machine.messages, []);
});

test("Today’s Rank stays silent and returning to Start starts MENU", async () => {
  const machine = await ready({ mode: "BROWSER", midi: false });
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  machine.click("STOP");
  assert.equal(machine.musicPlaying, null);
  assert.ok(textContent(machine.tree).includes("TODAY'SRANK."));
  assert.equal(machine.musicEvents.some((event) => event.result === "GAME OVER"), false);
  machine.click("RETURN TO START");
  assert.equal(machine.musicPlaying, "MENU");
});

test("switching from Ableton back to Browser on Start plays MENU and cuts external transport", async () => {
  const machine = createMachine();
  await machine.advance(0);
  machine.click("ABLETON MIDI");
  await machine.advance(0);
  assert.equal(machine.musicPlaying, null);
  assert.deepEqual(machine.notes(), [40]);
  machine.click("BROWSER MUSIC");
  assert.equal(machine.musicPlaying, "MENU");
  assert.deepEqual(machine.messages.slice(-3), [[0xfc], [0xb0, 120, 0], [0xb0, 123, 0]]);
  machine.click("ABLETON MIDI");
  assert.equal(machine.musicPlaying, null);
});

test("hiding a playing Menu stops it; becoming visible does not restart canceled audio", async () => {
  const machine = createMachine({ autoplay: true });
  await machine.advance(0);
  assert.equal(machine.musicPlaying, "MENU");
  machine.hide();
  assert.equal(machine.musicPlaying, null);
  machine.show();
  await machine.advance(10000);
  assert.equal(machine.musicPlaying, null);
  machine.click("ENABLE MENU SOUND");
  assert.equal(machine.musicPlaying, "MENU");
  machine.unmount();
  assert.equal(machine.musicPlaying, null);
  assert.ok(machine.musicEvents.some((event) => event.event === "dispose"));
});

test("all five music previews select their matching tracks without starting a game or sending MIDI", async () => {
  const machine = createMachine();
  await machine.advance(0);
  for (const result of ["MISS", "NEAR MISS", "JACKPOT", "MENU", "GAME OVER"]) {
    const preview = findNodes(machine.tree, (node) => node.type === "button" && node.props?.className === "midi-signal" && textContent(node.props.children[0]) === result);
    assert.equal(preview.length, 1);
    assert.equal(preview[0].props.disabled, false);
    preview[0].props.onClick();
    machine.render();
    await machine.flush();
    assert.equal(machine.musicPlaying, result);
  }
  assert.deepEqual(machine.musicEvents.filter((event) => event.event === "play").map((event) => event.result), ["MISS", "NEAR MISS", "JACKPOT", "MENU", "GAME OVER"]);
  assert.ok(textContent(machine.tree).includes("START THE MACHINE"));
  assert.equal(machine.midiRequests, 0);
  assert.deepEqual(machine.messages, []);
  machine.click("STOP MUSIC");
  assert.equal(machine.musicPlaying, null);
  await machine.advance(10000);
  assert.equal(machine.musicPlaying, null, "explicit Stop Music must not be undone by the initial autoplay effect");
});

test("changing to Browser Music on an existing Game Over screen selects GAME OVER, not MENU", async () => {
  const machine = await ready();
  machine.click("ALL IN");
  machine.click("BACK TO GAME");
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  assert.equal(machine.musicPlaying, null);
  machine.click("BROWSER MUSIC");
  assert.equal(machine.musicPlaying, "GAME OVER");
  assert.deepEqual(machine.musicEvents.filter((event) => event.event === "play").map((event) => event.result), ["GAME OVER"]);
  machine.click("RETURN TO START");
  assert.equal(machine.musicPlaying, "MENU");
});

test("switching to MIDI stops Browser Music; MIDI results never start browser tracks", async () => {
  const machine = await ready({ mode: "BROWSER" });
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  assert.equal(machine.musicPlaying, "MISS");
  machine.click("ABLETON MIDI");
  assert.equal(machine.musicPlaying, null);
  await machine.advance(0);
  assert.equal(machine.midiRequests, 1);
  assert.deepEqual(machine.notes(), [40]);
  machine.chooseOutcome(0.06);
  machine.click("PULL CHANCE");
  assert.deepEqual(machine.notes(), [40, 41], "the first accepted page Roll was already consumed in Browser mode");
  await machine.advance(120);
  assert.deepEqual(machine.notes(), [40, 41, 37]);
  assert.equal(machine.musicPlaying, null);
  assert.equal(machine.musicEvents.filter((event) => event.event === "play").length, 2);
  await machine.advance(1800);
  machine.click("BROWSER MUSIC");
  assert.deepEqual(machine.messages.slice(-3), [[0xfc], [0xb0, 120, 0], [0xb0, 123, 0]]);
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  assert.equal(machine.musicPlaying, "MISS");
  assert.deepEqual(machine.notes(), [40, 41, 37], "connected MIDI output is silent again in Browser mode");
});

test("music destination cannot be changed while reels are pending", async () => {
  const machine = await ready({ mode: "BROWSER" });
  const switchMode = machine.button("ABLETON MIDI").props.onClick;
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  assert.equal(machine.button("ABLETON MIDI").props.disabled, true);
  switchMode(); // A stale click arriving in the same batch must also be ignored.
  machine.render();
  await machine.advance(120);
  assert.equal(machine.musicPlaying, "MISS");
  assert.equal(machine.midiRequests, 0);
});

test("hiding the page stops result music, and hidden reel settlement does not restart it", async () => {
  const machine = await ready({ mode: "BROWSER" });
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  assert.equal(machine.musicPlaying, "MISS");
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  machine.hide();
  await machine.advance(120);
  assert.equal(machine.musicPlaying, null);
  assert.equal(machine.musicEvents.filter((event) => event.event === "play").length, 2);
  assert.equal(machine.stat("SPINS / WINS"), "2 / 0");
});

for (const scenario of [
  { type: "MISS", sample: 0.5, credits: 2970, note: 36, wins: 0 },
  { type: "NEAR MISS", sample: 0.06, credits: 3015, note: 37, wins: 1 },
  { type: "JACKPOT", sample: 0.01, credits: 3270, note: 38, wins: 1 },
]) {
  test(`${scenario.type} settles one stake with its v25 return and MIDI note`, async () => {
    const machine = await ready();
    machine.chooseOutcome(scenario.sample);
    machine.click("PULL CHANCE");
    await machine.advance(120);
    assert.equal(machine.stat("CREDITS"), String(scenario.credits));
    assert.equal(machine.stat("SPINS / WINS"), `1 / ${scenario.wins}`);
    assert.deepEqual(machine.notes(), [40, scenario.note]);
    await machine.advance(10000);
    assert.equal(machine.stat("CREDITS"), String(scenario.credits), "settlement must not run twice");
    if (scenario.type === "JACKPOT") {
      assert.equal(findNodes(machine.tree, (node) => node.props?.className === "jackpot-fx").length, 1, "Jackpot persists until dismissed");
    }
  });
}

test("base-bet limits, multipliers and All In stake are preserved", async () => {
  const machine = await ready({ midi: false });
  assert.equal(machine.button("Decrease bet").props.disabled, true);
  for (let i = 0; i < 4; i += 1) machine.click("Increase bet");
  assert.equal(machine.button("Increase bet").props.disabled, true);
  machine.click("5×");
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  assert.equal(machine.stat("CREDITS"), "2250");
  await machine.advance(120);
  assert.equal(machine.stat("CREDITS"), "2250");
  machine.click("ALL IN");
  const warning = findNodes(machine.tree, (node) => node.props?.className === "all-in-warning");
  assert.equal(warning.length, 1);
  assert.equal(machine.button("ADJUST BET").props.disabled, true);
});

test("All In loss sends 39 once, renders Game Over, and saves the zero-credit run", async () => {
  const machine = await ready();
  machine.click("ALL IN");
  machine.click("BACK TO GAME");
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  assert.equal(machine.stat("CREDITS"), "0");
  await machine.advance(120);
  assert.deepEqual(machine.notes(), [40, 36, 39]);
  assert.equal(findNodes(machine.tree, (node) => node.props?.className === "game-over-spectacle").length, 1);
  const entries = JSON.parse(machine.storage.get("spirit-crash-daily-runs-v1"));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].finalCredits, 0);
  assert.equal(entries[0].spins, 1);
  await machine.advance(10000);
  assert.equal(machine.notes().filter((note) => note === 39).length, 1);
  machine.click("CLEAR TODAY'S RANKING");
  assert.equal(machine.storage.has("spirit-crash-daily-runs-v1"), false);
  machine.click("RETURN TO START");
  assert.equal(machine.notes().at(-1), 41);
});

test("low-credit refill requires confirmation, resets to 3000, and emits Note 42 once", async () => {
  const machine = await ready();
  for (let i = 0; i < 4; i += 1) machine.click("Increase bet");
  machine.click("5×");
  for (let i = 0; i < 3; i += 1) {
    machine.chooseOutcome(0.5);
    machine.click("PULL CHANCE");
    await machine.advance(120);
  }
  assert.equal(machine.stat("CREDITS"), "750");
  machine.click("BUY CREDIT");
  assert.equal(machine.notes().includes(42), false);
  machine.click("RETURN TO GAME");
  assert.equal(machine.stat("CREDITS"), "750");
  machine.click("BUY CREDIT");
  const confirm = machine.button("I UNDERSTAND").props.onClick;
  confirm();
  confirm(); // Duplicate click arriving before React re-renders.
  machine.render();
  assert.equal(machine.stat("CREDITS"), "3000");
  assert.equal(machine.notes().filter((note) => note === 42).length, 1);
});

test("rapid repeated Roll cannot charge twice or send premature result MIDI", async () => {
  const machine = await ready();
  const roll = machine.button("PULL CHANCE").props.onClick;
  machine.chooseOutcome(0.5);
  roll();
  roll();
  machine.render();
  assert.equal(machine.stat("CREDITS"), "2970");
  assert.deepEqual(machine.notes(), [40]);
  await machine.advance(120);
  assert.equal(machine.stat("SPINS / WINS"), "1 / 0");
  assert.deepEqual(machine.notes(), [40, 36]);
});

test("Stop sends transport/CC stop, saves credits ranking once, and does not say Game Over", async () => {
  const machine = await ready();
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  machine.click("STOP");
  assert.deepEqual(machine.messages.slice(-3), [[0xfc], [0xb0, 120, 0], [0xb0, 123, 0]]);
  assert.ok(textContent(machine.tree).includes("TODAY'SRANK."));
  assert.equal(findNodes(machine.tree, (node) => node.props?.className === "game-over-spectacle").length, 0);
  const entries = JSON.parse(machine.storage.get("spirit-crash-daily-runs-v1"));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].finalCredits, 2970);
  machine.click("RETURN TO START");
  assert.equal(JSON.parse(machine.storage.get("spirit-crash-daily-runs-v1")).length, 1);
  assert.equal(machine.notes().at(-1), 41);
});

test("no MIDI support does not prevent play or result settlement", async () => {
  const machine = await ready({ midi: false });
  machine.chooseOutcome(0.5);
  machine.click("PULL CHANCE");
  await machine.advance(120);
  assert.equal(machine.stat("CREDITS"), "2970");
  assert.deepEqual(machine.notes(), []);
});
