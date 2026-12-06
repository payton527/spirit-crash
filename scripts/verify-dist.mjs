import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname, relative, isAbsolute } from 'node:path';
import { demoSounds } from './generate-demo-audio.mjs';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
for (const [page, title] of [
  ['index.html', 'Spirit Crash — Music Probability Machine'],
  ['archive/v25/index.html', 'Spirit Crash v25 — MIDI Probability Machine'],
]) {
  const html = await readFile(resolve(dist, page), 'utf8');
  assert.ok(html.includes(title) && html.includes('id="root"'), page);
  const links = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1]);
  assert.ok(links.some(link => link.endsWith('.js')), page);
  assert.ok(links.some(link => link.endsWith('.css')), page);
  for (const link of links) {
    assert.ok(!isAbsolute(link) && !link.includes('://'), `site-root or remote asset: ${link}`);
    const assetPath = resolve(dist, dirname(page), link);
    assert.ok(!relative(dist, assetPath).startsWith('..'), `asset outside dist: ${link}`);
    assert.ok((await readFile(assetPath)).byteLength > 0, link);
  }
}

for (const file of Object.keys(demoSounds)) {
  const asset = await readFile(resolve(dist, file));
  assert.equal(asset.toString('ascii', 0, 4), 'RIFF', file);
  assert.equal(asset.toString('ascii', 8, 12), 'WAVE', file);
}
for (const file of ['shaft-gear-recording.mp3', 'shaft-motor-loop.mp3']) {
  assert.ok((await readFile(resolve(dist, 'archive/v25/audio', file))).byteLength > 1000, file);
}
console.log('Verified both pages, relative JS/CSS URLs, and all nine audio files in dist.');
