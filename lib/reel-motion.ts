// A measured roll with a readable braking phase and staggered stops.
export const REEL_TURNS = [2, 3, 3];
export const REEL_DURATIONS = [3800, 4400, 5000];
export const REEL_DELAYS = [0, 140, 280];
export const REEL_BRAKE_OFFSET = 0.28;
export const REEL_WATCHDOG_MS = Math.max(...REEL_DURATIONS.map((duration, index) => duration + REEL_DELAYS[index])) + 600;

const ACCELERATION_END = 0.17;
const SETTLE_START = 0.96;
const BRAKE_LENGTH = SETTLE_START - REEL_BRAKE_OFFSET;
const COAST_DISTANCE = ACCELERATION_END / 2 + REEL_BRAKE_OFFSET - ACCELERATION_END;
export const REEL_TRAVEL_DISTANCE = COAST_DISTANCE + BRAKE_LENGTH / 2;

// Shared by the visual strip and mechanical audio: integrated speed yields
// continuous position, smooth startup and a long, steadily slowing brake phase.
export function getReelMotion(time: number) {
  if (time <= 0) return { progress: 0, speed: 0 };
  if (time >= SETTLE_START) return { progress: 1, speed: 0 };

  if (time < ACCELERATION_END) {
    const phase = time / ACCELERATION_END;
    return {
      progress: ACCELERATION_END * (phase ** 3 - phase ** 4 / 2) / REEL_TRAVEL_DISTANCE,
      speed: 3 * phase ** 2 - 2 * phase ** 3,
    };
  }
  if (time < REEL_BRAKE_OFFSET) {
    return { progress: (ACCELERATION_END / 2 + time - ACCELERATION_END) / REEL_TRAVEL_DISTANCE, speed: 1 };
  }
  const phase = (time - REEL_BRAKE_OFFSET) / BRAKE_LENGTH;
  return {
    progress: (COAST_DISTANCE + BRAKE_LENGTH * (phase - phase ** 2 / 2)) / REEL_TRAVEL_DISTANCE,
    speed: 1 - phase,
  };
}

export function makeReelKeyframes(startY: number, endY: number): Keyframe[] {
  const travel = endY - startY;
  const frames: Keyframe[] = Array.from({ length: 49 }, (_, index) => {
    const offset = (index / 48) * SETTLE_START;
    const { progress, speed } = getReelMotion(offset);
    return {
      offset,
      transform: `translate3d(0, ${startY + travel * progress - 6 * progress}px, 0)`,
      filter: `blur(${speed * 1.1}px)`,
      easing: "linear",
    };
  });
  frames.push(
    { offset: 0.98, transform: `translate3d(0, ${endY + 2}px, 0)`, filter: "blur(0px)", easing: "ease-out" },
    { offset: 1, transform: `translate3d(0, ${endY}px, 0)`, filter: "blur(0px)" },
  );
  return frames;
}
