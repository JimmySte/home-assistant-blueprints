# Gate Watch

A custom integration that tells whether the side gate is **open or closed** from a camera picture, entirely
inside Home Assistant (no cloud).

## How it decides
1. Every `scan_seconds` (and straight away when a motion/person sensor changes) it takes a snapshot and crops
   the gate area (`region`).
2. **Neural network** (`mobilenet.py`): MobileNetV2 turns the crop into 1,280 numbers, an edge-direction grid adds
   576 more, and a small classifier trained on your saved open/closed pictures gives the chance the gate is open.
   - Runs with NumPy and Pillow only (Home Assistant OS can't install onnxruntime).
   - The network weights (14 MB, from the ONNX model zoo) are downloaded once into `/config/gate_watch/` and checked
     against a SHA-256.
   - Retrains itself in seconds whenever a picture is saved, deleted or labelled. Lighting-altered copies of each
     picture are added during training so sun and shade matter less.
   - After each training every picture gets a "fit" score (how sure a model trained *without* it is), which flags
     odd or mislabelled pictures on the Gate tab.
3. **Picture match** (fallback, used until the network is ready): compares a small greyscale thumbnail with the
   saved references.
4. Rules on top: the answer must repeat `confirm_count` times; with no motion for a while the state is held
   (a gate can't move by itself); quiet-time snapshots it's unsure about are kept for review.

## Files
| File | What it is |
|---|---|
| `binary_sensor.py` | The sensor, services and the login-protected picture API used by the Gate tab card |
| `mobilenet.py` | The neural network runner, trainer and fit check |
| `services.yaml` | Service descriptions (capture_reference, label_review, label_recent, set_position, …) |
| `gate_watch.yaml` | The configuration used at home |

## Install
1. Copy this folder to `/config/custom_components/gate_watch/` (without `gate_watch.yaml`).
2. Put `gate_watch.yaml` in `/config/` and add `binary_sensor: !include gate_watch.yaml` to `configuration.yaml`.
3. Restart Home Assistant. Reference pictures live in `/config/gate_watch/` — they're **not** in this repo, so
   back that folder up separately (or save new ones from the Gate tab).
4. Use `dashboard-cards/gate-watch-card.js` for the Gate tab.

## Helper used on the dashboard
`sensor.side_gate_certainty` is a UI template helper (Settings → Helpers → Template sensor, unit `%`):
```jinja
{% set s = states.binary_sensor.side_gate %}{% set p = state_attr('binary_sensor.side_gate','probability_open') %}
{% if s is none or s.state not in ['on','off'] %}unavailable{% elif p is not none %}{{ (p if s.state == 'on' else 100 - p) | round(0) }}
{% else %}{{ (50 + (state_attr('binary_sensor.side_gate','confidence') | float(0)) / 2) | round(0) }}{% endif %}
```
