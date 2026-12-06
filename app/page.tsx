"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { ReelAudio } from "../lib/reel-audio";
import { ResultAudio, type MusicState, type MusicResult } from "../lib/result-audio";
import { makeReelKeyframes, REEL_TURNS, REEL_DURATIONS, REEL_DELAYS, REEL_BRAKE_OFFSET, REEL_WATCHDOG_MS } from "../lib/reel-motion";

type ResultType = "JACKPOT" | "NEAR MISS" | "MISS" | "READY";
type PlayableResult = Exclude<ResultType, "READY">;
type MidiStatus = "DISABLED" | "READY" | "UNAVAILABLE";
type WagerMode = 1 | 2 | 3 | 5 | "ALL_IN";
type RankingView = "GAME_OVER" | "TODAY_RANK" | null;
type VisualEffect = { type: "NEAR MISS" | "JACKPOT"; id: number } | null;
type MissFeedback = { id: number; message: string } | null;

type MidiOutputLike = {
  id: string;
  name: string | null;
  manufacturer: string | null;
  state: "connected" | "disconnected";
  send: (data: number[] | Uint8Array, timestamp?: number) => void;
};

type MidiAccessLike = {
  outputs: { values: () => IterableIterator<MidiOutputLike> };
  onstatechange: (() => void) | null;
};

type OutcomeRule = {
  type: PlayableResult;
  label: string;
  probability: number;
  multiplier: number;
  midiNote: number;
  velocity: number;
};

type ReelSymbol = {
  icon: string;
  name: string;
  detail: string;
};

type LeaderboardEntry = {
  id: string;
  day: string;
  playedAt: number;
  spins: number;
  wins: number;
  finalCredits: number;
};

type ReelRun = {
  id: number;
  tracks: ReelSymbol[][];
};

type PendingSpin = {
  id: number;
  display: ReelSymbol[];
  outcome: PlayableResult;
  rule: OutcomeRule;
  payout: number;
  finalCredits: number;
  completedSpins: number;
  completedWins: number;
};

const LEADERBOARD_KEY = "spirit-crash-daily-runs-v1";
const STARTING_CREDITS = 3000;
const LOW_CREDIT_THRESHOLD = 1500;
const MINIMUM_BET = 30;
const GAME_OVER_NOTE = 39;
const INITIAL_START_NOTE = 40;
const RETURN_TO_START_NOTE = 41;
const ROLL_NOTE = 41;
const BUY_CREDIT_NOTE = 42;
const NEAR_MISS_EFFECT_MS = 1800;
const MISS_FEEDBACK_MS = 2600;
const MISS_MESSAGES = [
  "Aw, that’s a shame.",
  "Ah, too bad.",
  "That’s a bit disappointing.",
  "What a pity.",
  "Well, that’s unfortunate.",
];

const OUTCOME_RULES: OutcomeRule[] = [
  { type: "JACKPOT", label: "Jackpot", probability: 5, multiplier: 10, midiNote: 38, velocity: 127 },
  { type: "NEAR MISS", label: "Near Miss", probability: 10, multiplier: 1.5, midiNote: 37, velocity: 96 },
  { type: "MISS", label: "Miss", probability: 85, multiplier: 0, midiNote: 36, velocity: 64 },
];

const THEORETICAL_RTP = OUTCOME_RULES.reduce(
  (sum, rule) => sum + (rule.probability / 100) * rule.multiplier,
  0,
) * 100;

const REELS: ReelSymbol[][] = [
  [
    { icon: "🔔", name: "BELL", detail: "METAL TONE" },
    { icon: "🎸", name: "BASS", detail: "LOW END" },
    { icon: "🎹", name: "SYNTH", detail: "ANALOG KEYS" },
    { icon: "📻", name: "NOISE", detail: "STATIC FIELD" },
    { icon: "🎷", name: "SAX", detail: "BRASS LEAD" },
  ],
  [
    { icon: "🥁", name: "STEADY", detail: "4 / 4 DRIVE" },
    { icon: "♫", name: "SYNCOPATED", detail: "OFF-BEAT" },
    { icon: "·♩·", name: "SPARSE", detail: "OPEN SPACE" },
    { icon: "⚡", name: "BROKEN", detail: "CUT GRID" },
    { icon: "💓", name: "PULSE", detail: "HEARTBEAT" },
  ],
  [
    { icon: "☀", name: "LYDIAN", detail: "BRIGHT #4" },
    { icon: "☾", name: "MINOR", detail: "DARK MODE" },
    { icon: "★5", name: "PENTATONIC", detail: "FIVE TONE" },
    { icon: "🔊", name: "REVERB", detail: "LONG TAIL" },
    { icon: "⚠", name: "DISTORTION", detail: "HARD CLIP" },
  ],
];

const DEFAULT_RESULT = [REELS[0][0], REELS[1][0], REELS[2][0]];

function getRule(type: PlayableResult) {
  return OUTCOME_RULES.find((rule) => rule.type === type) ?? OUTCOME_RULES[2];
}

function rollOutcome(): PlayableResult {
  const roll = Math.random() * 100;
  let threshold = 0;

  for (const rule of OUTCOME_RULES) {
    threshold += rule.probability;
    if (roll < threshold) return rule.type;
  }

  return OUTCOME_RULES[OUTCOME_RULES.length - 1].type;
}

function makeVisibleResult(type: PlayableResult): ReelSymbol[] {
  const symbolIndex = Math.floor(Math.random() * REELS[0].length);

  if (type === "JACKPOT") {
    return REELS.map((reel) => reel[symbolIndex]);
  }

  if (type === "NEAR MISS") {
    const oddReel = Math.floor(Math.random() * 3);
    let oddIndex = Math.floor(Math.random() * REELS[0].length);
    while (oddIndex === symbolIndex) oddIndex = Math.floor(Math.random() * REELS[0].length);
    return REELS.map((reel, index) => reel[index === oddReel ? oddIndex : symbolIndex]);
  }

  const indices = [0, 1, 2, 3, 4].sort(() => Math.random() - 0.5).slice(0, 3);
  return REELS.map((reel, index) => reel[indices[index]]);
}

function makeSpinTrack(reel: ReelSymbol[], current: ReelSymbol, target: ReelSymbol, turns: number) {
  const currentIndex = reel.findIndex((item) => item.name === current.name);
  const targetIndex = reel.findIndex((item) => item.name === target.name);
  const forwardSteps = (targetIndex - currentIndex + reel.length) % reel.length;
  const totalSteps = turns * reel.length + forwardSteps;

  return Array.from(
    { length: totalSteps + 3 },
    (_, index) => reel[(currentIndex - 1 + index + reel.length) % reel.length],
  );
}

function midiName(output: MidiOutputLike) {
  return [output.manufacturer, output.name].filter(Boolean).join(" · ") || "MIDI Output";
}

function localDayKey(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function rankRuns(entries: LeaderboardEntry[]) {
  return [...entries].sort(
    (a, b) =>
      b.finalCredits - a.finalCredits ||
      b.spins - a.spins ||
      b.wins - a.wins ||
      a.playedAt - b.playedAt,
  );
}

export default function Home() {
  const [musicMode, setMusicMode] = useState<"BROWSER" | "MIDI">("BROWSER");
  const musicModeRef = useRef<"BROWSER" | "MIDI">("BROWSER");
  const [musicState, setMusicState] = useState<MusicState>({ status: "idle", result: null });
  const resultAudioRef = useRef<ResultAudio | null>(null);
  const menuGestureHandledRef = useRef(false);
  const ensureResultAudio = useCallback(() => {
    if (!resultAudioRef.current) resultAudioRef.current = new ResultAudio(setMusicState);
    return resultAudioRef.current;
  }, []);
  const [appStarted, setAppStarted] = useState(false);
  const [credits, setCredits] = useState(STARTING_CREDITS);
  const [bet, setBet] = useState(30);
  const [wagerMode, setWagerMode] = useState<WagerMode>(1);
  const [display, setDisplay] = useState<ReelSymbol[]>(DEFAULT_RESULT);
  const [outcome, setOutcome] = useState<ResultType>("READY");
  const [payout, setPayout] = useState(0);
  const [spinCount, setSpinCount] = useState(0);
  const [winCount, setWinCount] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [reelRun, setReelRun] = useState<ReelRun | null>(null);
  const [visualEffect, setVisualEffect] = useState<VisualEffect>(null);
  const [missFeedback, setMissFeedback] = useState<MissFeedback>(null);
  const [creditPromptOpen, setCreditPromptOpen] = useState(false);
  const [allInWarningDismissed, setAllInWarningDismissed] = useState(true);
  const [rankingView, setRankingView] = useState<RankingView>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [currentEntryId, setCurrentEntryId] = useState("");
  const settleTimerRef = useRef<number | null>(null);
  const reelRunIdRef = useRef(0);
  // Lifetime of this open page, deliberately independent of Restart/spinCount.
  const hasRolledSinceLoadRef = useRef(false);
  const reelStripRefs = useRef<Array<HTMLDivElement | null>>([]);
  const reelAnimationsRef = useRef<Animation[]>([]);
  const reelAudioRef = useRef<ReelAudio | null>(null);
  const pendingSpinRef = useRef<PendingSpin | null>(null);
  const finalizeSpinRef = useRef<(runId: number) => void>(() => undefined);
  const visualEffectTimerRef = useRef<number | null>(null);
  const visualEffectIdRef = useRef(0);
  const missFeedbackTimerRef = useRef<number | null>(null);
  const lastMissMessageRef = useRef(-1);
  const jackpotOverlayRef = useRef<HTMLElement | null>(null);
  const creditConfirmRef = useRef<HTMLButtonElement | null>(null);
  const allInContinueRef = useRef<HTMLButtonElement | null>(null);
  const buyCreditHandledRef = useRef(false);
  const sessionRecordedRef = useRef(false);

  const [midiStatus, setMidiStatus] = useState<MidiStatus>("DISABLED");
  const [midiEnabled, setMidiEnabled] = useState(false);
  const [midiOutputs, setMidiOutputs] = useState<MidiOutputLike[]>([]);
  const [selectedOutputId, setSelectedOutputId] = useState("");
  const midiAccessRef = useRef<MidiAccessLike | null>(null);
  const midiRequestRef = useRef<Promise<MidiAccessLike> | null>(null);
  const initialStartSignalSentRef = useRef(false);
  const stake = wagerMode === "ALL_IN" ? credits : bet * wagerMode;

  const refreshMidiOutputs = useCallback(() => {
    const access = midiAccessRef.current;
    if (!access) return;
    const outputs = Array.from(access.outputs.values()).filter((output) => output.state === "connected");
    setMidiOutputs(outputs);
    setSelectedOutputId((current) => {
      if (outputs.some((output) => output.id === current)) return current;
      const loopMidi = outputs.find((output) => /loopmidi/i.test(midiName(output)));
      return loopMidi?.id ?? "";
    });
    setMidiStatus(outputs.length ? "READY" : "UNAVAILABLE");
  }, []);

  const enableMidi = useCallback(async () => {
    if (!navigator.requestMIDIAccess) {
      setMidiStatus("UNAVAILABLE");
      return;
    }

    if (midiAccessRef.current) {
      refreshMidiOutputs();
      return;
    }

    try {
      const request = midiRequestRef.current ?? (
        navigator.requestMIDIAccess({ sysex: false }) as unknown as Promise<MidiAccessLike>
      );
      midiRequestRef.current = request;
      const access = await request;
      midiAccessRef.current = access;
      setMidiEnabled(true);
      access.onstatechange = refreshMidiOutputs;
      refreshMidiOutputs();
    } catch {
      setMidiStatus("UNAVAILABLE");
    } finally {
      midiRequestRef.current = null;
    }
  }, [refreshMidiOutputs]);

  const sendNote = useCallback((output: MidiOutputLike, note: number, velocity = 127) => {
    // Only one music destination is active. Browser playback never emits notes.
    if (musicModeRef.current !== "MIDI") return;
    try {
      output.send([0x90, note, velocity]);
      window.setTimeout(() => {
        try { output.send([0x80, note, 0]); } catch { /* Port disconnected. */ }
      }, 140);
    } catch { /* A missing MIDI port must not block the game. */ }
  }, []);

  const sendMidi = useCallback(
    (rule: OutcomeRule) => {
      const output = midiOutputs.find((item) => item.id === selectedOutputId);
      if (!output) return;
      sendNote(output, rule.midiNote, rule.velocity);
    },
    [midiOutputs, selectedOutputId, sendNote],
  );

  const stopAbleton = useCallback(() => {
    const output = midiOutputs.find((item) => item.id === selectedOutputId);
    if (!output) return;

    try {
      output.send([0xfc]);
      output.send([0xb0, 120, 0]);
      output.send([0xb0, 123, 0]);
    } catch { /* A disconnected MIDI port must not block navigation. */ }
  }, [midiOutputs, selectedOutputId]);

  const sendReturnToStartMidi = useCallback(() => {
    const output = midiOutputs.find((item) => item.id === selectedOutputId);
    if (!output) return;

    sendNote(output, RETURN_TO_START_NOTE);
  }, [midiOutputs, selectedOutputId, sendNote]);

  const sendRollMidi = useCallback(() => {
    if (!hasRolledSinceLoadRef.current) {
      hasRolledSinceLoadRef.current = true;
      return;
    }
    const output = midiOutputs.find((item) => item.id === selectedOutputId);
    if (output) sendNote(output, ROLL_NOTE);
  }, [midiOutputs, selectedOutputId, sendNote]);

  const sendGameOverMidi = useCallback(() => {
    const output = midiOutputs.find((item) => item.id === selectedOutputId);
    if (!output) return;

    sendNote(output, GAME_OVER_NOTE);
  }, [midiOutputs, selectedOutputId, sendNote]);

  const sendBuyCreditMidi = useCallback(() => {
    const output = midiOutputs.find((item) => item.id === selectedOutputId);
    if (!output) return;

    sendNote(output, BUY_CREDIT_NOTE);
  }, [midiOutputs, selectedOutputId, sendNote]);

  const recordSession = useCallback((spins: number, wins: number, finalCredits: number) => {
    if (!spins || sessionRecordedRef.current) return;

    const now = Date.now();
    const entry: LeaderboardEntry = {
      id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
      day: localDayKey(),
      playedAt: now,
      spins,
      wins,
      finalCredits,
    };

    sessionRecordedRef.current = true;
    setCurrentEntryId(entry.id);
    setLeaderboard((previous) => {
      const today = localDayKey();
      const next = [...previous.filter((item) => item.day === today), entry];
      window.localStorage.setItem(LEADERBOARD_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const clearVisualEffect = useCallback(() => {
    if (visualEffectTimerRef.current) window.clearTimeout(visualEffectTimerRef.current);
    visualEffectTimerRef.current = null;
    setVisualEffect(null);
    if (missFeedbackTimerRef.current) window.clearTimeout(missFeedbackTimerRef.current);
    missFeedbackTimerRef.current = null;
    setMissFeedback(null);
  }, []);

  const finalizeSpin = useCallback((runId: number) => {
    const pending = pendingSpinRef.current;
    if (!pending || pending.id !== runId) return;

    // The rolling layer hands off to win! exactly once. Reel effect cleanup
    // only stops the rolling layer, never this already-triggered one-shot.
    reelAudioRef.current?.finish(runId);
    pendingSpinRef.current = null;
    settleTimerRef.current = null;
    reelAnimationsRef.current = [];
    setDisplay(pending.display);
    setOutcome(pending.outcome);
    setPayout(pending.payout);
    setCredits(pending.finalCredits);
    setSpinCount(pending.completedSpins);
    setWinCount(pending.completedWins);
    setReelRun(null);
    setSpinning(false);
    sendMidi(pending.rule);
    if (musicModeRef.current === "BROWSER" && !document.hidden) {
      // The selected browser track starts only after the final reel settles.
      // No extra tempo multiplier or layering is applied to the rendered music.
      // Game Over takes priority: never briefly start Miss beneath its screen.
      void ensureResultAudio().ensurePlaying(pending.finalCredits < MINIMUM_BET ? "GAME OVER" : pending.outcome);
    }

    if (pending.outcome === "MISS") {
      // Pick once per settled result, avoiding the previous phrase, not per render.
      const choices = MISS_MESSAGES.map((_, index) => index).filter((index) => index !== lastMissMessageRef.current);
      const messageIndex = choices[Math.floor(Math.random() * choices.length)];
      lastMissMessageRef.current = messageIndex;
      setMissFeedback({ id: runId, message: MISS_MESSAGES[messageIndex] });
      missFeedbackTimerRef.current = window.setTimeout(() => {
        setMissFeedback(null);
        missFeedbackTimerRef.current = null;
      }, MISS_FEEDBACK_MS);
    } else {
      visualEffectIdRef.current += 1;
      setVisualEffect({ type: pending.outcome, id: visualEffectIdRef.current });

      if (pending.outcome === "NEAR MISS") {
        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        visualEffectTimerRef.current = window.setTimeout(() => {
          setVisualEffect(null);
          visualEffectTimerRef.current = null;
        }, reducedMotion ? 700 : NEAR_MISS_EFFECT_MS);
      }
    }

    if (pending.finalCredits < MINIMUM_BET) {
      setCreditPromptOpen(false);
      recordSession(pending.completedSpins, pending.completedWins, pending.finalCredits);
      sendGameOverMidi();
      setRankingView("GAME_OVER");
    }
  }, [ensureResultAudio, recordSession, sendGameOverMidi, sendMidi]);

  const handleSpin = useCallback(() => {
    if (pendingSpinRef.current || !appStarted || rankingView || spinning || visualEffect || creditPromptOpen || !allInWarningDismissed || stake < MINIMUM_BET || credits < stake) return;

    clearVisualEffect();
    if (musicModeRef.current === "BROWSER") {
      const player = ensureResultAudio();
      void player.unlock();
      player.preload();
      // Pull Chance never interrupts or rewinds the current background loop.
      void player.keepGoing("MENU");
    }
    reelRunIdRef.current += 1;
    const runId = reelRunIdRef.current;
    const nextOutcome = rollOutcome();
    const rule = getRule(nextOutcome);
    const nextDisplay = makeVisibleResult(nextOutcome);
    const nextPayout = Math.round(stake * rule.multiplier);
    const finalCredits = credits - stake + nextPayout;
    const completedSpins = spinCount + 1;
    const completedWins = winCount + (nextPayout > 0 ? 1 : 0);
    const tracks = REELS.map((reel, index) => (
      makeSpinTrack(reel, display[index], nextDisplay[index], REEL_TURNS[index])
    ));

    pendingSpinRef.current = {
      id: runId,
      display: nextDisplay,
      outcome: nextOutcome,
      rule,
      payout: nextPayout,
      finalCredits,
      completedSpins,
      completedWins,
    };

    // Skip Note 41 only for the first accepted Roll after opening this page.
    // Result notes 36/37/38 remain exclusively at reel settle.
    sendRollMidi();
    if (!reelAudioRef.current) reelAudioRef.current = new ReelAudio();
    // A fresh roll cancels only the prior reel/reveal FX, never background music.
    // This also applies when reduced-motion skips the normal animation play().
    reelAudioRef.current.stop();
    reelAudioRef.current.unlock();
    setSpinning(true);
    setReelRun({ id: runId, tracks });
    setCredits((value) => value - stake);
    setOutcome("READY");
    setPayout(0);
  }, [allInWarningDismissed, appStarted, clearVisualEffect, creditPromptOpen, credits, display, ensureResultAudio, rankingView, sendRollMidi, spinCount, spinning, stake, visualEffect, winCount]);

  const openBuyCreditPrompt = useCallback(() => {
    if (spinning || visualEffect || rankingView || credits >= LOW_CREDIT_THRESHOLD) return;
    buyCreditHandledRef.current = false;
    setCreditPromptOpen(true);
  }, [credits, rankingView, spinning, visualEffect]);

  const closeBuyCreditPrompt = useCallback(() => {
    buyCreditHandledRef.current = false;
    setCreditPromptOpen(false);
  }, []);

  const confirmBuyCredit = useCallback(() => {
    if (!creditPromptOpen || buyCreditHandledRef.current) return;
    buyCreditHandledRef.current = true;
    setCredits(STARTING_CREDITS);
    setWagerMode(1);
    setAllInWarningDismissed(true);
    setCreditPromptOpen(false);
    sendBuyCreditMidi();
  }, [creditPromptOpen, sendBuyCreditMidi]);

  const handleRestart = useCallback(() => {
    if (musicModeRef.current !== "BROWSER") resultAudioRef.current?.stop();
    reelAudioRef.current?.stop();
    reelAnimationsRef.current.forEach((animation) => animation.cancel());
    reelAnimationsRef.current = [];
    if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = null;
    pendingSpinRef.current = null;
    clearVisualEffect();
    setCreditPromptOpen(false);
    setAllInWarningDismissed(true);
    buyCreditHandledRef.current = false;
    sendReturnToStartMidi();
    recordSession(spinCount, winCount, credits);
    setCredits(STARTING_CREDITS);
    setBet(30);
    setWagerMode(1);
    setDisplay(DEFAULT_RESULT);
    setOutcome("READY");
    setPayout(0);
    setSpinCount(0);
    setWinCount(0);
    setSpinning(false);
    setReelRun(null);
    setRankingView(null);
    setAppStarted(false);
    setCurrentEntryId("");
    sessionRecordedRef.current = false;
    if (musicModeRef.current === "BROWSER") {
      const player = ensureResultAudio();
      void player.unlock();
      void player.ensurePlaying("MENU");
    }
  }, [clearVisualEffect, credits, ensureResultAudio, recordSession, sendReturnToStartMidi, spinCount, winCount]);

  const handleStop = useCallback(() => {
    if (spinning) return;
    resultAudioRef.current?.stop();
    reelAudioRef.current?.stop();
    clearVisualEffect();
    setCreditPromptOpen(false);
    setAllInWarningDismissed(true);
    if (musicModeRef.current === "MIDI") stopAbleton();
    recordSession(spinCount, winCount, credits);
    setRankingView("TODAY_RANK");
  }, [clearVisualEffect, credits, recordSession, spinCount, spinning, stopAbleton, winCount]);

  const handleStart = useCallback(() => {
    if (musicModeRef.current === "BROWSER") {
      const player = ensureResultAudio();
      void player.unlock();
      player.preload();
      void player.keepGoing("MENU");
    }
    setRankingView(null);
    setAppStarted(true);
  }, [ensureResultAudio]);

  const changeMusicMode = useCallback((next: "BROWSER" | "MIDI") => {
    if (next === musicModeRef.current || pendingSpinRef.current) return;
    resultAudioRef.current?.stop();
    if (musicModeRef.current === "MIDI") stopAbleton();
    musicModeRef.current = next;
    setMusicMode(next);
    if (next === "BROWSER") {
      const player = ensureResultAudio();
      void player.unlock();
      if (!appStarted) void player.play("MENU");
      else if (rankingView === "GAME_OVER") void player.play("GAME OVER");
    }
    else void enableMidi();
  }, [appStarted, enableMidi, ensureResultAudio, rankingView, stopAbleton]);

  const previewMusic = useCallback((result: MusicResult) => {
    if (musicModeRef.current !== "BROWSER" || pendingSpinRef.current) return;
    const player = ensureResultAudio();
    // unlock() invokes resume synchronously inside this click gesture.
    void player.unlock();
    void player.play(result);
  }, [ensureResultAudio]);

  useEffect(() => {
    // Autoplay is best-effort only. On a fresh browser, the visible enable
    // button unlocks audio with a real gesture; no permission bypass is used.
    if (musicModeRef.current === "BROWSER" && !document.hidden) {
      ensureResultAudio().preload();
      void ensureResultAudio().tryAutoplay("MENU");
    }
  }, [ensureResultAudio]);

  useEffect(() => {
    if (appStarted) return;
    const enableMenuOnGesture = (event: Event) => {
      if (menuGestureHandledRef.current || musicModeRef.current !== "BROWSER") return;
      if (event.type === "keydown" && !["Enter", " "].includes((event as KeyboardEvent).key)) return;
      menuGestureHandledRef.current = true;
      const player = ensureResultAudio();
      void player.unlock();
      void player.keepGoing("MENU");
    };
    document.addEventListener("pointerdown", enableMenuOnGesture, { capture: true });
    document.addEventListener("keydown", enableMenuOnGesture, { capture: true });
    return () => {
      document.removeEventListener("pointerdown", enableMenuOnGesture, { capture: true });
      document.removeEventListener("keydown", enableMenuOnGesture, { capture: true });
    };
  }, [appStarted, ensureResultAudio]);

  useEffect(() => {
    finalizeSpinRef.current = finalizeSpin;
  }, [finalizeSpin]);

  useEffect(() => {
    if (!reelRun) return;

    const runId = reelRun.id;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reducedMotion) {
      settleTimerRef.current = window.setTimeout(() => finalizeSpinRef.current(runId), 80);
      return () => {
        if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
      };
    }

    const brakeTimers: number[] = [];
    const animations = reelStripRefs.current.map((strip, index) => {
      if (!strip) return null;

      const viewport = strip.parentElement;
      const startCell = strip.querySelector<HTMLElement>("[data-reel-start]");
      const targetCell = strip.querySelector<HTMLElement>("[data-reel-target]");
      if (!viewport || !startCell || !targetCell || typeof strip.animate !== "function") return null;
      viewport.classList.remove("is-stopped", "is-braking");

      const viewportCenter = viewport.clientHeight / 2;
      const startY = viewportCenter - (startCell.offsetTop + startCell.offsetHeight / 2);
      const endY = viewportCenter - (targetCell.offsetTop + targetCell.offsetHeight / 2);
      const animation = strip.animate(makeReelKeyframes(startY, endY), {
        duration: REEL_DURATIONS[index],
        delay: REEL_DELAYS[index],
        fill: "both",
      });

      brakeTimers.push(window.setTimeout(() => viewport.classList.add("is-braking"), REEL_DELAYS[index] + REEL_DURATIONS[index] * REEL_BRAKE_OFFSET));
      void animation.finished.then(() => viewport.classList.add("is-stopped")).catch(() => undefined);
      return animation;
    }).filter((animation): animation is Animation => animation !== null);

    if (animations.length !== REELS.length) {
      brakeTimers.forEach((timer) => window.clearTimeout(timer));
      animations.forEach((animation) => animation.cancel());
      settleTimerRef.current = window.setTimeout(() => finalizeSpinRef.current(runId), 120);
      return () => {
        if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
      };
    }

    reelAnimationsRef.current = animations;
    reelAudioRef.current?.play(runId, animations, reelRun.tracks.map((track) => track.length - 3));
    let cancelled = false;
    const watchdogTimer = window.setTimeout(() => finalizeSpinRef.current(runId), REEL_WATCHDOG_MS);
    settleTimerRef.current = watchdogTimer;
    void Promise.all(animations.map((animation) => animation.finished)).then(() => {
      if (cancelled) return;
      window.clearTimeout(watchdogTimer);
      if (settleTimerRef.current === watchdogTimer) settleTimerRef.current = null;
      finalizeSpinRef.current(runId);
    }).catch(() => undefined);

    return () => {
      cancelled = true;
      reelAudioRef.current?.stop(runId);
      brakeTimers.forEach((timer) => window.clearTimeout(timer));
      animations.forEach((animation) => animation.cancel());
      window.clearTimeout(watchdogTimer);
      if (settleTimerRef.current === watchdogTimer) settleTimerRef.current = null;
      if (reelAnimationsRef.current === animations) reelAnimationsRef.current = [];
    };
  }, [reelRun]);

  useEffect(() => {
    if (musicMode !== "MIDI") return;
    const midiLoadTimer = window.setTimeout(() => {
      void enableMidi();
    }, 0);

    return () => window.clearTimeout(midiLoadTimer);
  }, [enableMidi, musicMode]);

  useEffect(() => {
    if (musicMode !== "MIDI" || initialStartSignalSentRef.current) return;

    const output = midiOutputs.find((item) => item.id === selectedOutputId);
    if (!output || !/loopmidi/i.test(midiName(output))) return;

    initialStartSignalSentRef.current = true;
    sendNote(output, INITIAL_START_NOTE);
  }, [midiOutputs, selectedOutputId, sendNote, musicMode]);

  useEffect(() => {
    if (visualEffect?.type === "JACKPOT") jackpotOverlayRef.current?.focus();
  }, [visualEffect]);

  useEffect(() => {
    if (creditPromptOpen) creditConfirmRef.current?.focus();
  }, [creditPromptOpen]);

  useEffect(() => {
    if (wagerMode === "ALL_IN" && !allInWarningDismissed) allInContinueRef.current?.focus();
  }, [allInWarningDismissed, wagerMode]);

  useEffect(() => {
    const silenceHiddenReels = () => {
      if (document.hidden) {
        reelAudioRef.current?.stop();
        resultAudioRef.current?.stop();
      }
    };
    if (!reelAudioRef.current) reelAudioRef.current = new ReelAudio();
    void reelAudioRef.current.preload();
    document.addEventListener("visibilitychange", silenceHiddenReels);
    const loadTimer = window.setTimeout(() => {
      try {
        const stored = JSON.parse(window.localStorage.getItem(LEADERBOARD_KEY) ?? "[]") as LeaderboardEntry[];
        const today = stored.filter((entry) => entry.day === localDayKey());
        setLeaderboard(today);
        window.localStorage.setItem(LEADERBOARD_KEY, JSON.stringify(today));
      } catch {
        window.localStorage.removeItem(LEADERBOARD_KEY);
      }
    }, 0);

    return () => {
      document.removeEventListener("visibilitychange", silenceHiddenReels);
      reelAudioRef.current?.dispose();
      reelAudioRef.current = null;
      resultAudioRef.current?.dispose();
      resultAudioRef.current = null;
      window.clearTimeout(loadTimer);
      reelAnimationsRef.current.forEach((animation) => animation.cancel());
      reelAnimationsRef.current = [];
      pendingSpinRef.current = null;
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
      if (visualEffectTimerRef.current) window.clearTimeout(visualEffectTimerRef.current);
      if (missFeedbackTimerRef.current) window.clearTimeout(missFeedbackTimerRef.current);
    };
  }, []);

  const clearLeaderboard = useCallback(() => {
    if (!window.confirm("Clear every Spirit Crash ranking recorded today on this device?")) return;
    window.localStorage.removeItem(LEADERBOARD_KEY);
    setLeaderboard([]);
    setCurrentEntryId("");
  }, []);

  const currentRule = outcome === "READY" ? null : getRule(outcome);
  const allInWarningOpen = wagerMode === "ALL_IN" && !allInWarningDismissed;
  const controlsLocked = spinning || creditPromptOpen || allInWarningOpen;
  const canSpin = !controlsLocked && visualEffect === null && rankingView === null && stake >= MINIMUM_BET && credits >= stake;
  const riskClass = `risk-level-${wagerMode === "ALL_IN" ? "all-in" : wagerMode}`;
  const riskLabel = wagerMode === "ALL_IN"
    ? "TOTAL EXPOSURE"
    : wagerMode === 5
      ? "CRITICAL STAKE"
      : wagerMode === 3
        ? "HIGH PRESSURE"
        : wagerMode === 2
          ? "PRESSURE RISING"
          : "CONTROLLED RISK";
  const displayIndices = display.map((symbol, index) => REELS[index].findIndex((item) => item.name === symbol.name));
  const matchedFamilyIndex = visualEffect?.type === "JACKPOT"
    ? displayIndices[0]
    : visualEffect?.type === "NEAR MISS"
      ? displayIndices.find((family) => displayIndices.filter((item) => item === family).length === 2) ?? -1
      : -1;
  const rankedRuns = rankRuns(leaderboard);
  const totalSpinsToday = rankedRuns.reduce((total, entry) => total + entry.spins, 0);
  const runNumberById = new Map(
    [...rankedRuns]
      .sort((a, b) => a.playedAt - b.playedAt)
      .map((entry, index) => [entry.id, index + 1]),
  );

  const musicControls = (
    <div className="music-controls">
      <div className="music-mode-switch" role="group" aria-label="Music destination">
        <button type="button" aria-pressed={musicMode === "BROWSER"} disabled={controlsLocked || visualEffect !== null} onClick={() => changeMusicMode("BROWSER")}>BROWSER MUSIC</button>
        <button type="button" aria-pressed={musicMode === "MIDI"} disabled={controlsLocked || visualEffect !== null} onClick={() => changeMusicMode("MIDI")}>ABLETON MIDI</button>
      </div>
      {musicMode === "BROWSER" && (
        <>
          <p className="music-playback-state" role="status" aria-live="polite">
            {musicState.status === "idle" ? (!appStarted ? "MENU SOUND · CLICK ENABLE IF SILENT" : "READY · CHOOSE A TRACK TO TEST") : `${musicState.status.toUpperCase()} · ${musicState.result ?? "AUDIO"} · LOOP`}
          </p>
          {musicState.status === "error" && <p className="music-error" role="alert">{musicState.message ?? "Audio could not load. Check your connection and try a test button again."}</p>}
          <div className="midi-signals music-previews">
            {OUTCOME_RULES.slice().reverse().map((rule) => (
              <button className="midi-signal" type="button" key={rule.type} onClick={() => previewMusic(rule.type)} disabled={controlsLocked || visualEffect !== null || rankingView !== null}>
                <span>{rule.label.toUpperCase()}</span>
                <strong>BROWSER TRACK</strong>
                <small>LISTEN ↗</small>
              </button>
            ))}
            {(["MENU", "GAME OVER"] as const).map((track) => (
              <button className="midi-signal" type="button" key={track} onClick={() => previewMusic(track)} disabled={controlsLocked || visualEffect !== null || rankingView !== null}>
                <span>{track}</span><strong>SCREEN MUSIC · LOOP</strong><small>LISTEN ↗</small>
              </button>
            ))}
          </div>
          <button className="midi-button" type="button" onClick={() => resultAudioRef.current?.stop()}>STOP MUSIC</button>
          <p className="midi-help">Music plays here — no Ableton or MIDI port required. Tracks loop continuously, including while you Pull Chance. New spinning audio hands off to a one-shot win! cue when the reels stop. The settled result then selects the background loop; Game Over and Menu have their own music.</p>
        </>
      )}
    </div>
  );

  return (
    <main>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Spirit Crash home">
          <span className="brand-mark">SC</span>
          <span>
            <strong>SPIRIT CRASH</strong>
            <small>MUSIC PROBABILITY MACHINE</small>
          </span>
        </a>

        <div className="top-actions">
          <div className="audio-state" aria-live="polite">
            <span className={(musicMode === "BROWSER" || midiStatus === "READY") ? "state-dot active" : "state-dot"} />
            {musicMode === "BROWSER" ? `MUSIC ${musicState.status.toUpperCase()}` : `MIDI ${midiStatus}`}
          </div>
          {appStarted && (
            <>
              <a className="utility-button setup-link" href="#midi-setup">AUDIO SETUP</a>
              <button className="utility-button stop-button" type="button" onClick={handleStop} disabled={controlsLocked}>STOP</button>
              <button className="utility-button" type="button" onClick={handleRestart} disabled={controlsLocked}>RESTART</button>
            </>
          )}
        </div>
      </header>

      {!appStarted ? (
        <section className="start-screen" id="top">
          <div className="start-intro">
            <p className="start-kicker">MUSIC PROBABILITY MACHINE / PLAYER BRIEFING</p>
            <h1>SPIRIT<br /><span>CRASH.</span></h1>
            <p className="start-lede">A three-reel game where chance becomes music. The included demo tracks play in your browser. No extra software needed.</p>
            <div className="start-warning">
              <strong>PLAY SMALL. STAY SHARP.</strong>
              <span>NEVER CHASE THE LOSS.</span>
            </div>
            <button className="start-button" type="button" onClick={handleStart}>
              <span>START THE MACHINE</span>
              <i>↗</i>
            </button>
            {musicMode === "BROWSER" && (
              <div className="menu-sound-control">
                <button className="utility-button" type="button" onClick={() => previewMusic("MENU")}>ENABLE MENU SOUND</button>
                <span>{musicState.status === "playing" && musicState.result === "MENU" ? "MENU LOOP PLAYING" : "Tap anywhere here to enable Menu music. Starting the game keeps it playing."}</span>
              </div>
            )}
          </div>

          <div className="start-manual">
            <section className="start-panel rules-panel">
              <div className="start-panel-heading">
                <span>01</span>
                <div><p>HOW TO PLAY</p><h2>GAME RULES</h2></div>
              </div>
              <ol className="rule-list">
                <li><strong>BEGIN WITH 3,000 CREDITS.</strong><span>Choose a base bet from 30–150 credits.</span></li>
                <li><strong>SET THE RISK.</strong><span>Play at 1×, 2×, 3×, 5×, or wager every remaining credit with All In.</span></li>
                <li><strong>SPIN THE THREE REELS.</strong><span>Miss, Near Miss, and Jackpot each trigger their own music. Choose Ableton MIDI for an external live setup.</span></li>
                <li><strong>PROTECT YOUR RUN.</strong><span>Below 1,500 credits unlocks Buy Credit. Below 30 ends the game.</span></li>
              </ol>
            </section>

            <section className="start-panel start-odds-panel">
              <div className="start-panel-heading">
                <span>02</span>
                <div><p>PROBABILITY / TOTAL RETURN</p><h2>BETTING ODDS</h2></div>
                <b>RTP {THEORETICAL_RTP}%</b>
              </div>
              <div className="start-odds-table" role="table" aria-label="Spirit Crash betting odds">
                <div className="start-odds-row start-odds-header" role="row">
                  <span>RESULT</span><span>CHANCE</span><span>RETURN</span><span>MIDI</span>
                </div>
                {OUTCOME_RULES.map((rule) => (
                  <div className={`start-odds-row start-odds-${rule.type.toLowerCase().replaceAll(" ", "-")}`} role="row" key={rule.type}>
                    <span className="start-outcome-label">
                      <strong>{rule.label}</strong>
                      <small>{rule.type === "JACKPOT" ? "ULTIMATE HIT" : rule.type === "NEAR MISS" ? "PRESSURE WIN" : "NO RETURN"}</small>
                    </span>
                    <span>{rule.probability}%</span>
                    <span>{rule.multiplier}×</span>
                    <span>NOTE {rule.midiNote}</span>
                  </div>
                ))}
                <div className="start-odds-row control-row" role="row">
                  <span><strong>Game Over</strong></span><span>—</span><span>—</span><span>{`NOTE ${GAME_OVER_NOTE}`}</span>
                </div>
                <div className="start-odds-row control-row" role="row">
                  <span><strong>Initial Start</strong></span><span>—</span><span>—</span><span>{`NOTE ${INITIAL_START_NOTE}`}</span>
                </div>
                <div className="start-odds-row control-row" role="row">
                  <span><strong>Roll / Return / Restart</strong></span><span>—</span><span>—</span><span>{`NOTE ${RETURN_TO_START_NOTE}`}</span>
                </div>
                <div className="start-odds-row control-row" role="row">
                  <span><strong>Buy Credit</strong></span><span>&lt;1,500</span><span>3,000</span><span>{`NOTE ${BUY_CREDIT_NOTE}`}</span>
                </div>
              </div>
              <p className="start-odds-note">Return includes the original stake. Each spin is independently drawn from the stated probabilities. Notes are sent only in Ableton MIDI mode.</p>
            </section>

            <section className="start-panel start-midi-panel">
              <div className="start-panel-heading">
                <span>03</span>
                <div><p>CHOOSE YOUR SOUND</p><h2>MUSIC OUTPUT</h2></div>
                <b className="connection-ready">{musicMode}</b>
              </div>
              {musicControls}
              {musicMode === "MIDI" && <>
              <label className="midi-select-label" htmlFor="start-midi-output">LOOPMIDI OUTPUT</label>
              <select
                id="start-midi-output"
                className="midi-select"
                value={selectedOutputId}
                onChange={(event) => setSelectedOutputId(event.target.value)}
                disabled={!midiOutputs.length}
              >
                <option value="">{midiOutputs.length ? "SELECT OUTPUT" : "NO MIDI OUTPUT"}</option>
                {midiOutputs.map((output) => <option value={output.id} key={output.id}>{midiName(output)}</option>)}
              </select>
              <div className="midi-actions">
                <button className="midi-button primary" type="button" onClick={enableMidi}>ENABLE MIDI</button>
                <button className="midi-button" type="button" onClick={refreshMidiOutputs} disabled={!midiEnabled}>REFRESH</button>
              </div>
              <p className="start-midi-note">In MIDI mode, Spirit Crash selects a connected loopMIDI output and sends Note {INITIAL_START_NOTE} once when connected. Browser result music is off. If browser permission blocks the connection, use Enable MIDI.</p>
              </>}
            </section>
          </div>
        </section>
      ) : (
        <>
      <section className="hero" id="top">
        <div className="hero-copy">
          <p className="eyebrow">A CONTROLLED-ODDS PERFORMANCE INTERFACE</p>
          <h1>SEND A<br /><span>SIGNAL.</span></h1>
        </div>
        <div className="hero-note">
          <span>01</span>
          <p>{musicMode === "BROWSER" ? "Three outcomes. Three tracks. Your browser is the instrument." : "Three outcomes. Three MIDI notes. Ableton remains the instrument."}</p>
        </div>
      </section>

      <div className="responsible-banner" aria-label="Responsible play message">
        <strong>PLAY SMALL. STAY SHARP.</strong>
        <span>NEVER CHASE THE LOSS.</span>
      </div>

      {wagerMode === "ALL_IN" && (
        <section
          className={`all-in-veil ${allInWarningDismissed ? "is-dismissed" : ""}`}
          role="dialog"
          aria-modal={!allInWarningDismissed}
          aria-hidden={allInWarningDismissed}
          aria-labelledby="all-in-warning-title"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setAllInWarningDismissed(true);
            }
          }}
        >
          <div className="all-in-warning">
            <span>MAXIMUM RISK / NO RESERVE</span>
            <strong id="all-in-warning-title">ALL IN</strong>
            <em>{credits.toLocaleString()} CREDITS ON THE LINE</em>
            <p>THE MACHINE IS READY. CONFIRM THE RISK BEFORE YOU RETURN.</p>
            <button
              className="all-in-return"
              type="button"
              ref={allInContinueRef}
              tabIndex={allInWarningDismissed ? -1 : 0}
              onClick={() => setAllInWarningDismissed(true)}
            >
              <span>BACK TO GAME</span>
              <small>KEEP ALL IN ACTIVE ↗</small>
            </button>
          </div>
        </section>
      )}

      <section className={`machine-shell ${riskClass} ${spinning ? "machine-spinning" : ""} ${visualEffect ? `effect-${visualEffect.type.toLowerCase().replaceAll(" ", "-")}` : ""}`}>
        <div className="machine-bar">
          <span>CONTROLLED ODDS</span>
          <span>MISS {getRule("MISS").probability}%</span>
          <span>THEORETICAL RTP {THEORETICAL_RTP}%</span>
        </div>

        <div className="machine-grid">
          <div className="reel-zone">
            <div className="reel-labels">
              <span>INSTRUMENT / TIMBRE</span>
              <span>RHYTHM</span>
              <span>HARMONY / EFFECT</span>
            </div>

            <div className="reel-frame">
              <div className={`reels ${spinning ? "is-spinning" : ""} ${visualEffect ? `reels-${visualEffect.type.toLowerCase().replaceAll(" ", "-")}` : ""}`} aria-label="Three reel result">
                {display.map((symbol, index) => {
                  const reel = REELS[index];
                  const symbolIndex = reel.findIndex((item) => item.name === symbol.name);
                  const before = reel[(symbolIndex - 1 + reel.length) % reel.length];
                  const after = reel[(symbolIndex + 1) % reel.length];
                  const stripSymbols = spinning && reelRun ? reelRun.tracks[index] : [before, symbol, after];
                  const targetCellIndex = stripSymbols.length - 2;
                  const matchClass = visualEffect && symbolIndex === matchedFamilyIndex
                    ? "is-family-match"
                    : visualEffect?.type === "NEAR MISS"
                      ? "is-odd-symbol"
                      : "";

                  return (
                    <div className={`reel ${matchClass}`} key={index} aria-hidden="true">
                      <div
                        className="reel-strip"
                        key={spinning && reelRun ? `run-${reelRun.id}-${index}` : `rest-${symbol.name}-${index}`}
                        ref={(node) => { reelStripRefs.current[index] = node; }}
                      >
                        {stripSymbols.map((trackSymbol, cellIndex) => {
                          const trackFamilyIndex = reel.findIndex((item) => item.name === trackSymbol.name);
                          const positionClass = spinning
                            ? "is-rolling"
                            : cellIndex === 0
                              ? "is-upper"
                              : cellIndex === 1
                                ? "is-center"
                                : "is-lower";
                          const isResult = (!spinning && cellIndex === 1) || (spinning && cellIndex === targetCellIndex);

                          return (
                            <div
                              className={`reel-symbol symbol-family-${trackFamilyIndex + 1} ${positionClass} ${isResult ? "is-result" : ""}`}
                              data-reel-start={spinning && cellIndex === 1 ? "true" : undefined}
                              data-reel-target={spinning && cellIndex === targetCellIndex ? "true" : undefined}
                              key={`${trackSymbol.name}-${cellIndex}`}
                            >
                              <span className="symbol-token"><span className="symbol-glyph">{trackSymbol.icon}</span></span>
                              <strong>{trackSymbol.name}</strong>
                              <em>{trackSymbol.detail}</em>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

                <div className="reel-payline" aria-hidden="true"><span>PAYLINE</span></div>
                <span className="sr-only" role="status" aria-live="polite">
                  {spinning ? "Reels spinning" : `Result: ${display.map((symbol) => symbol.name).join(", ")}`}
                </span>
              </div>

              {visualEffect?.type === "NEAR MISS" && (
                <div className="near-miss-fx" key={visualEffect.id} aria-hidden="true">
                  <div className="near-miss-sparks">
                    {Array.from({ length: 12 }, (_, index) => <i key={index} />)}
                  </div>
                  <span>2 / 3 FAMILY LOCK</span>
                  <strong>NEAR MISS!</strong>
                  <em>+{payout} CR · STILL A WIN</em>
                </div>
              )}
            </div>

            <div className="bet-console">
              <div className="stat">
                <span>CREDITS</span>
                <strong>{credits}</strong>
              </div>
              <label className="bet-control">
                <span>BASE BET</span>
                <div>
                  <button type="button" aria-label="Decrease bet" disabled={controlsLocked || wagerMode === "ALL_IN" || bet <= 30} onClick={() => setBet((value) => Math.max(30, value - 30))}>−</button>
                  <strong>{bet}</strong>
                  <button type="button" aria-label="Increase bet" disabled={controlsLocked || wagerMode === "ALL_IN" || bet >= 150} onClick={() => setBet((value) => Math.min(150, value + 30))}>+</button>
                </div>
              </label>
              <div className="stat">
                <span>SPINS / WINS</span>
                <strong>{spinCount} / {winCount}</strong>
              </div>
              <button className="spin-button" type="button" disabled={!canSpin} onClick={handleSpin}>
                <span>{spinning ? "ROLLING" : canSpin ? "PULL CHANCE" : credits < MINIMUM_BET ? "NO CREDIT" : "ADJUST BET"}</span>
                <i>↗</i>
              </button>
            </div>

            {credits < LOW_CREDIT_THRESHOLD && rankingView === null && (
              <div className="credit-rescue">
                <div className="credit-rescue-copy" role="status" aria-live="polite">
                  <span>LOW CREDIT SIGNAL</span>
                  <strong>{credits.toLocaleString()} CR REMAINING</strong>
                  <small>Credit reserve unlocked below {LOW_CREDIT_THRESHOLD.toLocaleString()}.</small>
                </div>
                <button
                  className="buy-credit-button"
                  type="button"
                  disabled={controlsLocked || visualEffect !== null}
                  onClick={openBuyCreditPrompt}
                >
                  <span>BUY CREDIT</span>
                  <strong>REFILL TO {STARTING_CREDITS.toLocaleString()} ↗</strong>
                </button>
              </div>
            )}

            <div className={`wager-console ${riskClass}`}>
              <div className="wager-label">
                <span>WAGER MODE</span>
                <strong>{wagerMode === "ALL_IN" ? "ALL IN" : `${wagerMode}×`}</strong>
                <small>{riskLabel}</small>
              </div>
              <div className="wager-options" aria-label="Wager multiplier">
                {([1, 2, 3, 5] as const).map((multiplier) => (
                  <button
                    type="button"
                    className={`wager-option risk-${multiplier} ${wagerMode === multiplier ? "selected" : ""}`}
                    aria-pressed={wagerMode === multiplier}
                    disabled={controlsLocked || bet * multiplier > credits}
                    onClick={() => {
                      setAllInWarningDismissed(true);
                      setWagerMode(multiplier);
                    }}
                    key={multiplier}
                  >
                    <span className="wager-number">{multiplier}×</span>
                    <small className="wager-intensity">{multiplier === 1 ? "CALM" : multiplier === 2 ? "HEAT" : multiplier === 3 ? "DANGER" : "EXTREME"}</small>
                    <i className="wager-meter" aria-hidden="true" />
                  </button>
                ))}
                <button
                  type="button"
                  className={`wager-option all-in-button ${wagerMode === "ALL_IN" ? "selected" : ""}`}
                  aria-pressed={wagerMode === "ALL_IN"}
                  disabled={controlsLocked || credits < MINIMUM_BET}
                  onClick={() => {
                    setWagerMode("ALL_IN");
                    setAllInWarningDismissed(false);
                  }}
                >
                  <span className="wager-number">ALL IN</span>
                  <small className="wager-intensity">MAXIMUM</small>
                  <i className="wager-meter" aria-hidden="true" />
                </button>
              </div>
              <div className="total-stake">
                <span>TOTAL STAKE</span>
                <strong>{stake} CR</strong>
              </div>
            </div>
          </div>

          <aside className="console-panel">
            <section className={`result-block result-${outcome.toLowerCase().replaceAll(" ", "-")}`}>
              <p>LATEST RESULT</p>
              <div className="result-title">{outcome}</div>
              <div className="payout">{outcome === "READY" ? "—" : `${payout} CR`}</div>
              <div className="result-meta">
                <span>RETURN {currentRule ? `${currentRule.multiplier}×` : "—"}</span>
                <span>{musicMode === "BROWSER" ? "BROWSER MUSIC" : `MIDI ${currentRule ? `NOTE ${currentRule.midiNote}` : "—"}`}</span>
              </div>
            </section>

            <section className="odds-panel">
              <div className="odds-heading">
                <div>
                  <p>PROBABILITY / PAYOUT</p>
                  <h2>THE ODDS</h2>
                </div>
                <span>RTP {THEORETICAL_RTP}%</span>
              </div>
              <div className="odds-table" role="table" aria-label="Prize and probability table">
                <div className="odds-row odds-header" role="row">
                  <span>RESULT</span><span>CHANCE</span><span>RETURN</span>
                </div>
                {OUTCOME_RULES.map((rule) => (
                  <div className={`odds-row odds-${rule.type.toLowerCase().replaceAll(" ", "-").replace("/", "")}`} role="row" key={rule.type}>
                    <span><strong>{rule.label}</strong><small>{musicMode === "BROWSER" ? "BROWSER TRACK" : `MIDI NOTE ${rule.midiNote}`}</small></span>
                    <span>{rule.probability}%</span>
                    <span>{rule.multiplier}×</span>
                  </div>
                ))}
              </div>
              <p className="odds-note">Return includes the original stake. Every spin is independently drawn from these exact odds.</p>
            </section>

            <section className="midi-panel" id="midi-setup">
              <div className="midi-heading">
                <div>
                  <p>CHOOSE YOUR SOUND</p>
                  <h2>MUSIC OUTPUT</h2>
                </div>
                <span className={`midi-badge ${musicMode === "BROWSER" ? "ready" : midiStatus.toLowerCase()}`}>{musicMode === "BROWSER" ? "WEB" : midiStatus}</span>
              </div>
              {musicControls}
              {musicMode === "MIDI" && <>
              <label className="midi-select-label" htmlFor="midi-output">OUTPUT PORT</label>
              <select
                id="midi-output"
                className="midi-select"
                value={selectedOutputId}
                onChange={(event) => setSelectedOutputId(event.target.value)}
                disabled={!midiOutputs.length}
              >
                <option value="">{midiOutputs.length ? "SELECT OUTPUT" : "NO MIDI OUTPUT"}</option>
                {midiOutputs.map((output) => <option value={output.id} key={output.id}>{midiName(output)}</option>)}
              </select>

              <div className="midi-actions">
                <button className="midi-button primary" type="button" onClick={enableMidi}>ENABLE MIDI</button>
                <button className="midi-button" type="button" onClick={refreshMidiOutputs} disabled={!midiEnabled}>REFRESH</button>
              </div>

              <div className="midi-signals">
                {OUTCOME_RULES.slice().reverse().map((rule) => (
                  <button className="midi-signal" type="button" key={rule.type} onClick={() => sendMidi(rule)} disabled={!selectedOutputId}>
                    <span>{rule.label.toUpperCase()}</span>
                    <strong>CH 1 · NOTE {rule.midiNote} · VEL {rule.velocity}</strong>
                    <small>TEST ↗</small>
                  </button>
                ))}
              </div>
              <p className="midi-help">The first Roll after page load skips Note {ROLL_NOTE}; every later Roll sends it immediately, even after Restart. Reloading resets this exception. The initial Start screen sends Note {INITIAL_START_NOTE}. Restart and every Return to Start action send Note {RETURN_TO_START_NOTE}. Confirmed Buy Credit sends Note {BUY_CREDIT_NOTE}. Stop sends MIDI Stop plus CC 120/123.</p>
              </>}
            </section>
          </aside>
        </div>
      </section>

      {missFeedback && rankingView === null && !creditPromptOpen && !allInWarningOpen && (
        <div className="miss-feedback" key={missFeedback.id} role="status" aria-live="polite" aria-atomic="true">
          <div className="miss-feedback-card">
            <strong>MISS</strong>
            <p>{missFeedback.message}</p>
          </div>
        </div>
      )}

      {visualEffect?.type === "JACKPOT" && (
        <section
          className="jackpot-fx"
          key={visualEffect.id}
          ref={jackpotOverlayRef}
          role="dialog"
          aria-modal="true"
          aria-label={`Jackpot. You won ${payout.toLocaleString()} credits. Click or press Enter to continue.`}
          tabIndex={-1}
          onClick={clearVisualEffect}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " " || event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              clearVisualEffect();
            }
          }}
        >
          <div className="jackpot-rays" />
          <div className="jackpot-confetti">
            {Array.from({ length: 48 }, (_, index) => (
              <i
                className={`confetti-tone-${index % 5}`}
                key={index}
                style={{
                  "--confetti-left": `${(index * 37) % 101}%`,
                  "--confetti-delay": `${(index % 9) * -0.11}s`,
                  "--confetti-duration": `${1.9 + (index % 6) * 0.17}s`,
                  "--confetti-shift": `${(index % 2 ? -1 : 1) * (32 + (index % 7) * 13)}px`,
                  "--confetti-spin": `${180 + (index % 8) * 67}deg`,
                } as CSSProperties}
              />
            ))}
          </div>
          <div className="jackpot-ticker jackpot-ticker-top"><span>★ WINNER ★ JACKPOT ★ SIGNAL MAXIMUM ★ WINNER ★ JACKPOT ★ SIGNAL MAXIMUM ★</span></div>
          <div className="jackpot-copy">
            <p>ONE PERFECT SPIN / THE MACHINE ERUPTS</p>
            <h2>JACKPOT!</h2>
            <div className="jackpot-amount"><span>YOU WIN</span><strong>+{payout.toLocaleString()}</strong><em>CREDITS</em></div>
            <h3>YOU JUST BROKE THE MACHINE.</h3>
            <button className="jackpot-continue" type="button">CLICK / ENTER TO CONTINUE ↗</button>
          </div>
          <div className="jackpot-ticker jackpot-ticker-bottom"><span>10× RETURN ★ PURE SIGNAL ★ 10× RETURN ★ PURE SIGNAL ★ 10× RETURN ★ PURE SIGNAL ★</span></div>
        </section>
      )}

      {creditPromptOpen && (
        <section
          className="credit-warning-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="credit-warning-title"
          onClick={closeBuyCreditPrompt}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              closeBuyCreditPrompt();
            }
          }}
        >
          <div className="credit-warning-card" onClick={(event) => event.stopPropagation()}>
            <p>RESPONSIBLE PLAY CHECK / CREDIT RESERVE</p>
            <h2 id="credit-warning-title"><span>PLAY FOR THE MOMENT.</span><strong>KNOW WHEN TO STOP.</strong></h2>
            <h3 lang="zh-CN">小赌怡情，大赌伤身</h3>
            <div className="credit-warning-meta">
              <span>BALANCE → {STARTING_CREDITS.toLocaleString()} CR</span>
              <span>{musicMode === "MIDI" ? `MIDI NOTE ${BUY_CREDIT_NOTE} ON CONFIRM` : "VIRTUAL CREDITS ONLY · NO PAYMENT"}</span>
            </div>
            <div className="credit-warning-actions">
              <button className="credit-cancel" type="button" onClick={closeBuyCreditPrompt}>RETURN TO GAME</button>
              <button className="credit-confirm" type="button" ref={creditConfirmRef} onClick={confirmBuyCredit}>
                <span>I UNDERSTAND</span>
                <strong>REFILL CREDIT ↗</strong>
              </button>
            </div>
          </div>
        </section>
      )}

      <footer>
        <span>SPIRIT CRASH / 2026</span>
        <span>{musicMode === "BROWSER" ? "MUSIC · PLAYING IN YOUR BROWSER" : "REEL SFX IN BROWSER · MUSIC IN ABLETON"}</span>
      </footer>

      {rankingView && (
        <section className={`game-over-screen ${rankingView === "TODAY_RANK" ? "rank-only" : ""}`} role="dialog" aria-modal="true" aria-labelledby="ranking-screen-title">
          <div className={`game-over-card ${rankingView === "GAME_OVER" ? "explosive-card" : ""}`}>
            {rankingView === "GAME_OVER" ? (
              <>
                <div className="crash-marquee" aria-hidden="true"><span>NO CREDIT ★ SIGNAL LOST ★ NO CREDIT ★ SIGNAL LOST ★ NO CREDIT ★ SIGNAL LOST ★</span></div>
                <div className="game-over-spectacle">
                  <div className="spectacle-meta">
                    <span>CREDIT COLLAPSE / SESSION TERMINATED</span>
                    <strong>{localDayKey().replaceAll("-", " / ")}</strong>
                  </div>
                  <p className="spectacle-kicker" role="status">{missFeedback ? `MISS — ${missFeedback.message}` : "THE MACHINE HAS SPOKEN"}</p>
                  <h2 id="ranking-screen-title"><span>GAME</span><strong>OVER!</strong></h2>
                  <div className="spectacle-credit"><span>FINAL CREDIT</span><strong>{credits}</strong></div>
                  <p className="spectacle-copy">YOUR SIGNAL CRASHED — BUT YOUR SCORE LIVES ON.</p>
                  {musicMode === "BROWSER" && (
                    <div className="screen-music-control">
                      <p role="status" aria-live="polite">{musicState.status === "error" ? musicState.message : `${musicState.status.toUpperCase()} · ${musicState.result ?? "GAME OVER"}`}</p>
                      <button className="utility-button" type="button" onClick={() => previewMusic("GAME OVER")}>PLAY GAME OVER MUSIC</button>
                    </div>
                  )}
                </div>
                <div className="crash-marquee reverse" aria-hidden="true"><span>{musicMode === "MIDI" ? `★ RANK LOCKED ★ GAME OVER SIGNAL: MIDI NOTE ${GAME_OVER_NOTE} ★ RANK LOCKED ★ GAME OVER SIGNAL: MIDI NOTE ${GAME_OVER_NOTE} ★` : "★ RANK LOCKED ★ YOUR RUN IS OVER ★ RANK LOCKED ★ YOUR RUN IS OVER ★"}</span></div>
              </>
            ) : (
              <div className="game-over-header">
                <div>
                  <p>SESSION STOPPED / RANKING UPDATED</p>
                  <h2 id="ranking-screen-title">TODAY&apos;S<br /><span>RANK.</span></h2>
                </div>
                <div className="today-stamp">
                  <span>TODAY</span>
                  <strong>{localDayKey().replaceAll("-", " / ")}</strong>
                </div>
              </div>
            )}

            <div className="leaderboard-summary">
              <div><span>RUNS TODAY</span><strong>{rankedRuns.length}</strong></div>
              <div><span>TOTAL SPINS</span><strong>{totalSpinsToday}</strong></div>
              <div><span>YOUR CREDITS</span><strong>{credits}</strong></div>
            </div>

            <div className="leaderboard-title">
              <div>
                <p>DAILY LEADERBOARD</p>
                <h3>LAST PLAYER STANDING</h3>
              </div>
              <span>RANKED BY FINAL CREDITS</span>
            </div>

            <div className="leaderboard-table" role="table" aria-label="Today's play rankings">
              <div className="leaderboard-row leaderboard-columns" role="row">
                <span>RANK</span><span>RUN / TIME</span><span>CREDITS</span><span>SPINS</span><span>WINS</span>
              </div>
              {rankedRuns.length ? rankedRuns.map((entry, index) => (
                <div className={`leaderboard-row ${entry.id === currentEntryId ? "current-run" : ""}`} role="row" key={entry.id}>
                  <span className="rank-number">{String(index + 1).padStart(2, "0")}</span>
                  <span><strong>RUN {String(runNumberById.get(entry.id)).padStart(2, "0")}</strong><small>{new Date(entry.playedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small></span>
                  <span>{entry.finalCredits}</span>
                  <span>{entry.spins}</span>
                  <span>{entry.wins}</span>
                </div>
              )) : (
                <div className="empty-leaderboard">NO RANKINGS YET</div>
              )}
            </div>

            <div className="game-over-actions">
              <button className="clear-ranking-button" type="button" onClick={clearLeaderboard}>CLEAR TODAY&apos;S RANKING</button>
              <button className="play-again-button" type="button" onClick={handleRestart}><span>RETURN TO START</span><i>↗</i></button>
            </div>
            <p className="leaderboard-note">Rankings are stored on this device and reset when you clear them.</p>
          </div>
        </section>
      )}
        </>
      )}
    </main>
  );
}
