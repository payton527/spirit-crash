# Ableton Live MIDI

The current version sends no MIDI in **Browser Music** mode. Choose **Ableton MIDI** to connect. The v25 archive uses MIDI by default and may ask for permission when its Start screen opens.

1. Create a virtual MIDI output, for example in loopMIDI on Windows.
2. Open the app in a Web MIDI-capable browser on localhost or HTTPS. Grant the site permission, and select the virtual port in the app.
3. In Ableton Live's MIDI settings, enable **Remote** for the receiving port to use Live's MIDI mapping mode. If using notes as track input instead, enable **Track** and configure the track routing.
4. Map the receiving notes to the intended clip, scene, or control in your own set. Test each result with the on-page MIDI test buttons before playing.

| Event | Signal |
| --- | --- |
| Miss | Channel 1, note 36, velocity 64 |
| Near Miss | Channel 1, note 37, velocity 96 |
| Jackpot | Channel 1, note 38, velocity 127 |
| Game Over (balance below 30) | Note 39 |
| First connection to loopMIDI in the initial Start screen | Note 40, once |
| Accepted Roll after the first Roll of the page session | Note 41 |
| Restart / Return to Start | Note 41 |
| Confirmed credit refill | Note 42 |
| Stop | MIDI Stop plus All Sound Off and All Notes Off |

A result note is sent only after all reels stop. The first accepted Roll of a page session skips note 41; restarting the game does not reset that exception. The application sends MIDI signals, not audio or an Ableton session. A Live set, its clips, its stop buttons, and its mappings are configured separately.
