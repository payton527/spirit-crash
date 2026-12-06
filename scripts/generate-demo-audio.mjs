import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Small, procedural demo assets; no recordings, plug-ins, or downloads.
const sampleRate = 24000;
const tau = 2 * Math.PI;
const wave = (hz, time) => Math.sin(tau * hz * time);
const hz = (note) => 440 * 2 ** ((note - 69) / 12);

function loop(secondsPerBeat, chords, brightness) {
  return {
    seconds: secondsPerBeat * chords.length * 4,
    sample(time) {
      const beat = time / secondsPerBeat;
      const chord = chords[Math.min(chords.length - 1, Math.floor(beat / 4))];
      const halfBeat = Math.floor(beat * 2);
      const decay = (beat * 2 - halfBeat) * secondsPerBeat / 2;
      const note = chord[halfBeat % chord.length] + 12;
      const bassTime = (beat % 1) * secondsPerBeat;
      const attack = (t) => Math.min(1, t / 0.015);
      const lead = (wave(hz(note), decay) + brightness * wave(hz(note) * 2, decay) * 0.35)
        * attack(decay) * Math.exp(-10 * decay) * 0.22;
      const bass = wave(hz(chord[0] - 12), bassTime) * attack(bassTime)
        * Math.exp(-5 * bassTime) * 0.15;
      return lead + bass;
    },
  };
}

const chords = [[57, 60, 64, 67], [53, 57, 60, 64], [60, 64, 67, 71], [55, 59, 62, 65]];
export const demoSounds = {
  'music/menu-v2.wav': loop(0.62, chords, 0.6),
  'music/miss.wav': loop(0.65, [[57, 60, 64], [53, 57, 60]], 0.2),
  'music/near-miss-v3.wav': loop(0.49, [[57, 60, 64, 71], [56, 59, 64, 67]], 1),
  'music/jackpot.wav': loop(0.39, [[60, 64, 67, 72], [65, 69, 72, 76]], 1.5),
  'music/game-over-v2.wav': loop(0.78, [[57, 60, 64], [55, 59, 62], [53, 57, 60], [52, 55, 59]], 0.1),
  'audio/spinning-user.wav': {
    seconds: 5.1064,
    sample(time) {
      // The intervals grow as the reel approaches its stop.
      const cycles = 17 * time - 1.15 * time * time;
      const tooth = cycles % 1;
      return (wave(640, tooth / 17) + 0.45 * wave(1560, tooth / 17))
        * Math.exp(-22 * tooth) * Math.min(1, tooth * 20) * 0.22;
    },
  },
  'audio/win-cue.wav': {
    seconds: 1.2729,
    sample(time) {
      return [72, 76, 79].reduce((sum, note, index) => {
        const age = time - 0.052 * index;
        return age < 0 ? sum : sum + wave(hz(note), age) * Math.min(1, age * 110) * Math.exp(-5 * age) * 0.11;
      }, 0);
    },
  },
};

export function wav({ seconds, sample }) {
  const frames = Math.round(seconds * sampleRate);
  const dataBytes = frames * 2; // mono PCM16
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);
  for (let frame = 0; frame < frames; frame++) {
    const edge = Math.min(1, frame / 100, (frames - 1 - frame) / 100);
    const value = Math.max(-1, Math.min(1, sample(frame / sampleRate) * edge));
    buffer.writeInt16LE(Math.round(value * 32767), 44 + frame * 2);
  }
  return buffer;
}

export async function generateDemoAudio(publicDir, log = console.log) {
  for (const [relative, sound] of Object.entries(demoSounds)) {
    const path = resolve(publicDir, relative);
    await mkdir(dirname(path), { recursive: true });
    try {
      // Never overwrite a contributor's local mix or export.
      await writeFile(path, wav(sound), { flag: 'wx' });
      log(`Generated demo: ${relative}`);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await generateDemoAudio(fileURLToPath(new URL('../public/', import.meta.url)));
}
