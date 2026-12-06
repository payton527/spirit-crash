# TouchDesigner: sudden movement

Optional reference script, separate from the motion-detection setup built by the project team. The team's TouchDesigner project is not distributed here. The web game does not import this code, request camera access, or send pose data. This script reads only pose landmark channels from its input CHOP; it does not read video frames or make network requests.

1. In TouchDesigner, add a **Script CHOP** and connect the `normalized_data` output of a compatible MediaPipe pose-tracking component to input 0.
2. Open the Script CHOP's **Callbacks DAT** and paste the contents of [`sudden_motion_callbacks.py`](sudden_motion_callbacks.py).
3. Ensure the input contains finite `x`/`y` channels such as `left_shoulder:x` and `right_wrist:y` for both shoulders, elbows, and wrists. Component-prefixed names are accepted.
4. Use `motion_intensity` for continuous effect depth, `motion_pulse` to trigger a cue, `motion_active` for a brief hold, and `tracking_ok` to gate effects when tracking is lost.

The constants near the top of the script set the comparison window, movement thresholds, and cooldown. Start with a seated player in a waist-up shot. TouchDesigner, the MediaPipe component, a camera, and any connected Ableton project are not distributed here.
