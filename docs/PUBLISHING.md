# Build and deployment

Spirit Crash builds to static HTML, JavaScript, CSS, and audio files. Use the versions listed in the [quick start](../README.md#quick-start), then run:

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm build
pnpm preview
```

The current version is at `dist/index.html`; the MIDI-first archive is at `dist/archive/v25/index.html`. Serve the **contents** of `dist/` together, preserving the directory layout. Open the site through a server, not by double-clicking the HTML. Use localhost or HTTPS for Web MIDI.

Automated tests cover game rules, state changes, and simulated MIDI and audio behavior. They do not replace a browser playback check or a test with a real MIDI setup.

Build in a clean checkout before sharing a copy: everything under `public/`, including any local audio replacements, can be copied to `dist/`. See [Audio and credits](AUDIO.md) for the included files. This repository does not automatically deploy the live site.
