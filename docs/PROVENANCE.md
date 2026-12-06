# Credits

## Project contributions

- **Project creator:** Creative direction, music-to-outcome mapping, and Ableton Live production for the live edition.
- **Project team:** Built and configured a separate TouchDesigner motion-detection setup using a MediaPipe pose-tracking component. That project is not included here. The [reference script](../integrations/touchdesigner/README.md) is a separate example, not the team's patch.
- **OpenAI Codex:** Generated and revised substantial portions of the web app, including interface and game code, audio and MIDI handling, and tests. Also assisted with the demo audio generator and documentation.

## Materials

The live soundtrack and production effects, the Ableton Live set, and the original cover are not bundled. A local build uses procedural [demo audio](AUDIO.md). The v25 archive includes two recordings by Vurca and henrikcederblad, credited in the [audio source notes](../public/archive/v25/audio/SOURCES.md). Those recordings are CC0; that designation does not apply to the rest of the repository.

The browser version is built with React, TypeScript, and Vite. Application and build dependencies are listed in [package.json](../package.json) and pinned in [pnpm-lock.yaml](../pnpm-lock.yaml). Ableton Live and loopMIDI are optional external tools for the [MIDI workflow](MIDI.md).
