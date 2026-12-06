# Spirit Crash

Spirit Crash is an interactive music project built around a virtual slot machine. When the reels stop, the result selects a browser audio loop or sends a MIDI cue to Ableton Live. Credits are virtual, with no real-money payments or redemption.

[Play Spirit Crash](https://play.spiritcrash.art/) · [Audio files](docs/AUDIO.md) · [MIDI setup](docs/MIDI.md) · [Credits](docs/PROVENANCE.md)

## Quick start

Use Node.js 24 LTS and pnpm 11.25.0.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the local URL printed by Vite, choose **Start the Machine**, and press **Pull Chance**. The local build generates demo sounds automatically; the live project's soundtrack is not bundled. If autoplay is blocked, click **Enable Menu Sound**.

- **Current version (`/`):** Browser music by default, with an optional Ableton MIDI mode.
- **[v25 archive](archive/v25/README.md) (`/archive/v25/`):** The earlier MIDI-first version. It plays mechanical reel effects in the browser and leaves the music to Ableton. It has a separate local leaderboard.

## Build and test

```sh
pnpm test
pnpm build
pnpm preview
```

`pnpm build` checks TypeScript and writes both versions to `dist/`. See [Build and deployment](docs/PUBLISHING.md) for static hosting. Use localhost or HTTPS for MIDI. No backend or API key is required.

## Project layout

| Path | Purpose |
| --- | --- |
| `app/`, `lib/`, `src/` | Current game interface, audio engines, animation, and browser entry |
| `archive/v25/` | Historical MIDI-first edition with its own tests and entry |
| `scripts/` | Reproducible demo audio generation and production build checks |
| `tests/` | Game rules, audio switching, asset mapping, and simulated MIDI regression tests |
| [`integrations/touchdesigner/`](integrations/touchdesigner/README.md) | Optional motion-detection reference script; not used by the browser app |

## License

No repository-wide software license has been specified. The two recordings bundled with v25 have separate [CC0 credits](docs/AUDIO.md#v25-archive).
