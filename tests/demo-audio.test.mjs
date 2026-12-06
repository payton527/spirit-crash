import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { demoSounds, wav } from '../scripts/generate-demo-audio.mjs';

test('each audio engine input is covered by the generated demo pack', () => {
  const requested = ['../lib/reel-audio.ts', '../lib/result-audio.ts']
    .flatMap(file => [...readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/\.\/((?:audio|music)\/[\w.-]+\.wav)/g)]
      .map(match => match[1]));
  assert.deepEqual([...new Set(requested)].sort(), Object.keys(demoSounds).sort());
});

test('demo samples are deterministic, audible PCM WAVs with quiet loop edges', () => {
  for (const [file, sound] of Object.entries(demoSounds)) {
    const buffer = wav(sound);
    assert.ok(buffer.equals(wav(sound)), file);
    assert.equal(buffer.toString('ascii', 0, 4), 'RIFF');
    assert.equal(buffer.toString('ascii', 8, 12), 'WAVE');
    assert.equal(buffer.readUInt16LE(20), 1);
    assert.equal(buffer.readUInt16LE(34), 16);
    assert.equal(buffer.readUInt32LE(40), buffer.length - 44);
    assert.equal(buffer.readInt16LE(44), 0);
    assert.equal(buffer.readInt16LE(buffer.length - 2), 0);
    assert.ok(buffer.subarray(44).some(byte => byte !== 0), file);
  }
});
