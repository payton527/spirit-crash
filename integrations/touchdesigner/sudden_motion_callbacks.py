"""TouchDesigner Script CHOP callbacks for sudden upper-body movement detection.

Input 0: the normalized_data CHOP output from pose_tracking.tox.
Output channels:
    motion_intensity - continuous 0..1 movement strength
    motion_pulse     - one-frame pulse when a sudden movement is detected
    motion_active    - held high briefly for visual effects
    tracking_ok      - 1 when shoulder landmarks look valid
"""

import math
import time


# Starting values tuned for a seated player framed from the waist up.
SMOOTHING = 0.35
COMPARE_SECONDS = 0.12
BODY_THRESHOLD = 0.25
LIMB_THRESHOLD = 0.45
TRIGGER_LEVEL = 1.0
RELEASE_LEVEL = 0.55
CONFIRM_FRAMES = 2
COOLDOWN_SECONDS = 0.8
ACTIVE_SECONDS = 0.2
TRACKING_WARMUP_SECONDS = 0.3


POINT_NAMES = (
    "left_shoulder",
    "right_shoulder",
    "left_elbow",
    "right_elbow",
    "left_wrist",
    "right_wrist",
)


def onSetupParameters(scriptOp):
    return


def onPulse(par):
    return


def _channel_value(chop, landmark, axis):
    """Accept exact names and names carrying an optional component prefix."""
    suffix = f"{landmark}:{axis}"
    for channel in chop.chans():
        if channel.name == suffix or channel.name.endswith(suffix):
            return float(channel[0])
    return None


def _read_points(chop):
    points = {}
    for name in POINT_NAMES:
        x = _channel_value(chop, name, "x")
        y = _channel_value(chop, name, "y")
        if x is None or y is None or not math.isfinite(x) or not math.isfinite(y):
            return None
        points[name] = (x, y)
    return points


def _distance(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


def _subtract(a, b):
    return (a[0] - b[0], a[1] - b[1])


def _midpoint(a, b):
    return ((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5)


def _blend(previous, current, amount):
    if previous is None:
        return dict(current)
    return {
        name: (
            previous[name][0] + (current[name][0] - previous[name][0]) * amount,
            previous[name][1] + (current[name][1] - previous[name][1]) * amount,
        )
        for name in POINT_NAMES
    }


def _initial_state(now):
    return {
        "smooth": None,
        "history": [],
        "armed": True,
        "confirm": 0,
        "last_trigger": -999.0,
        "active_until": -999.0,
        "valid_since": now,
    }


def _write_outputs(scriptOp, intensity=0.0, pulse=0.0, active=0.0, tracking=0.0):
    scriptOp.clear()
    scriptOp.numSamples = 1
    values = {
        "motion_intensity": intensity,
        "motion_pulse": pulse,
        "motion_active": active,
        "tracking_ok": tracking,
    }
    for name, value in values.items():
        channel = scriptOp.appendChan(name)
        channel[0] = value


def onCook(scriptOp):
    now = time.perf_counter()

    if not scriptOp.inputs:
        _write_outputs(scriptOp)
        return

    points = _read_points(scriptOp.inputs[0])
    state = scriptOp.fetch("motion_state", None)
    if state is None:
        state = _initial_state(now)

    # Missing pose data from pose_tracking.tox is normally all zeros. A very
    # small shoulder width is therefore treated as lost tracking.
    if points is None:
        scriptOp.store("motion_state", _initial_state(now))
        _write_outputs(scriptOp)
        return

    shoulder_width = _distance(points["left_shoulder"], points["right_shoulder"])
    shoulders_are_zero = all(
        abs(value) < 1e-6
        for point_name in ("left_shoulder", "right_shoulder")
        for value in points[point_name]
    )
    tracking_ok = (not shoulders_are_zero) and shoulder_width >= 0.05

    if not tracking_ok:
        scriptOp.store("motion_state", _initial_state(now))
        _write_outputs(scriptOp)
        return

    smooth = _blend(state["smooth"], points, SMOOTHING)
    state["smooth"] = smooth
    state["history"].append((now, dict(smooth), shoulder_width))
    state["history"] = [item for item in state["history"] if now - item[0] <= 0.5]

    target_time = now - COMPARE_SECONDS
    older = [item for item in state["history"] if item[0] <= target_time]
    if not older:
        scriptOp.store("motion_state", state)
        _write_outputs(scriptOp, tracking=1.0)
        return

    old_time, old_points, old_shoulder_width = older[-1]
    scale_change = abs(shoulder_width - old_shoulder_width) / max(old_shoulder_width, 0.08)
    scale = max((shoulder_width + old_shoulder_width) * 0.5, 0.08)

    current_center = _midpoint(smooth["left_shoulder"], smooth["right_shoulder"])
    old_center = _midpoint(old_points["left_shoulder"], old_points["right_shoulder"])
    body_motion = _distance(current_center, old_center) / scale

    limb_motions = []
    for name in ("left_elbow", "right_elbow", "left_wrist", "right_wrist"):
        current_relative = _subtract(smooth[name], current_center)
        old_relative = _subtract(old_points[name], old_center)
        limb_motions.append(_distance(current_relative, old_relative) / scale)
    limb_motions.sort(reverse=True)
    second_largest_limb = limb_motions[1]

    raw_score = max(
        body_motion / BODY_THRESHOLD,
        second_largest_limb / LIMB_THRESHOLD,
    )

    # A sudden scale jump is usually a landmark re-acquisition rather than a
    # genuine movement, so ignore that comparison window.
    if scale_change > 0.20 or now - state["valid_since"] < TRACKING_WARMUP_SECONDS:
        raw_score = 0.0

    intensity = max(0.0, min(1.0, (raw_score - 0.5) / 1.5))
    pulse = 0.0

    if raw_score >= TRIGGER_LEVEL:
        state["confirm"] += 1
    else:
        state["confirm"] = 0

    if (
        state["armed"]
        and state["confirm"] >= CONFIRM_FRAMES
        and now - state["last_trigger"] >= COOLDOWN_SECONDS
    ):
        pulse = 1.0
        state["armed"] = False
        state["last_trigger"] = now
        state["active_until"] = now + ACTIVE_SECONDS
        state["confirm"] = 0

    if raw_score < RELEASE_LEVEL and now - state["last_trigger"] >= COOLDOWN_SECONDS:
        state["armed"] = True

    active = 1.0 if now < state["active_until"] else 0.0
    scriptOp.store("motion_state", state)
    _write_outputs(scriptOp, intensity, pulse, active, 1.0)
