# Recorded reel mechanics

Both recordings are CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/ . They are hosted with the game; playback makes no third-party requests.

- `shaft-gear-recording.mp3`: **Running Gear**, Vurca. Real astronomical-clock gear mechanism. Source and license: https://freesound.org/people/Vurca/sounds/315753/ . HQ audio: https://cdn.freesound.org/previews/315/315753_3200265-hq.mp3 .
- `shaft-motor-loop.mp3`: **SFX-motor-loop-001.wav**, henrikcederblad. Recorded motorized-toy mechanism. Source and license: https://freesound.org/people/henrikcederblad/sounds/456324/ . HQ audio: https://cdn.freesound.org/previews/456/456324_1819746-hq.mp3 .

Adaptations in lib/reel-audio.ts: crop working sections, mono mixdown, DC removal, normalize levels, crossfade loop seams, filter, pan, and vary playback rate with the reel animation. No synthesized oscillator or randomized white-noise layer is used.
