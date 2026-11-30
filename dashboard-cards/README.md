# Dashboard cards

Custom Lovelace cards written for this home. Each is a single plain-JavaScript file with no build step.

## Install / update
1. Copy the `.js` file to `/config/www/`.
2. Settings → Dashboards → ⋮ → Resources → add `/local/<file>.js?v=<version>` as a **JavaScript module**.
   When updating a file, bump the `?v=` number so browsers and the app load the new copy.
   (`../dashboards/resources.json` lists everything that's loaded at home.)

These aren't installed through HACS, so they never update by themselves — the copies here are the source.

## Cards
| File | Card type(s) | What it does |
|---|---|---|
| `home-cards.js` | `custom:room-card`, `custom:rooms-card`, `custom:attention-card`, `custom:tabs-card` | Room rows with lights/AC controls, the alert strip at the top, and the tabbed left column (equal-height on tablets, natural height on phones) |
| `energy-flow-card.js` | `custom:energy-flow-card` | Live solar / grid / home / car flow. Tap the car for the car card, tap Home for the house breakdown |
| `car-card.js` | `custom:car-card` | BYD Sealion 6: battery & fuel, range, tyres on a car outline, locks/doors/windows, charging with learned time-to-full, charger on/off |
| `house-power-card.js` | `custom:house-power-card` | Every power-metered device now and today, plus "everything else"; finds new plugs automatically |
| `energy-history-card.js` | `custom:energy-history-card` | Solar & power chart with export shading; tap the title for a larger slidable chart |
| `temp-history-card.js` | `custom:temp-history-card` | Inside vs outside temperatures with rain bars; tap the title for a larger slidable chart |
| `gate-watch-card.js` | `custom:gate-watch-card` | The Gate tab: live check, recent checks, 24-hour chart, saved pictures, labelling |
| `ducted-ac-card.js` | `custom:ducted-ac-card` | iZone ducted AC with per-zone controls |
| `temp-humidity-tile-card.js` | `custom:temp-humidity-tile-card` | Temperature/humidity tile |
| `timer-tile-card.js`, `timer-tile-more-info.js` | `custom:timer-tile-card` | Tiles that turn something on for a set time (uses `../scripts/timer_tile.yaml`) |

Each file starts with a short comment listing its options.
