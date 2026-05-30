# MindState

**MindState** is a Chrome extension (Manifest V3) that estimates cognitive load from passive browsing behavior—typing rhythm, scroll patterns, idle time, and copy/paste frequency—**without reading page content or keystrokes**.

Built for **quantified-self / research-style self-awareness**: live Cognitive Load Score (CLS), per-site attention drain, emotional check-ins, recovery patterns, and optional adaptive nudges when load stays high.

> *"Your browser knows your mental state — MindState makes it visible."*

## Features

| Area | What it does |
|------|----------------|
| **Live CLS (0–100)** | Smoothed score from behavioral signals; states: Calm, Focused, Scattered, Overloaded |
| **Popup** | Real-time meter, domain drain badge, session stats, manual calibration, 1–7 workload check-ins |
| **Dashboard** | CLS timeline, focus-by-hour, site drain leaderboard, emotional calibration (CLS vs self-rating), recovery patterns |
| **Adaptive responses** | Optional nudge, page dim, or pause overlay after sustained high load |
| **Privacy** | All data stays in `chrome.storage.local`; no backend, no page text capture |

## How it works

```
Content script (every page)  →  signals every 2s
        ↓
Background service worker    →  CLS + ADS + storage + triggers
        ↓
Popup / Dashboard          →  visualization + export JSON
```

**Signals used:** typing WPM & variance, scroll velocity, idle duration, copy/paste rate (timing only, never key content).

**Emotional calibration:** optional 1–7 self-ratings (NASA-TLX style) with 10-minute CLS context; dashboard shows correlation, calibration error, and site-level emotional cost.

**Recovery patterns:** episodes when CLS ≥ 70 then drops below 55; median recovery time, distribution, fastest/slowest sites and hours.

## Install (developer / local)

1. Clone this repo.
2. Open Chrome → `chrome://extensions` → enable **Developer mode**.
3. Click **Load unpacked** and select the project root (folder containing `manifest.json`).
4. Browse normally for a few minutes; open the extension popup or **Dashboard** (options page).

## Project structure

```
mindstate/
├── manifest.json
├── background/service-worker.js   # CLS, ADS, storage, adaptive triggers
├── content/content-script.js      # Passive signal collection
├── popup/                         # Toolbar UI
├── dashboard/                     # Analytics (Chart.js)
├── adaptive/injector.js           # In-page nudges (Shadow DOM)
├── lib/chart.min.js
└── icons/
```

## Tech stack

- Chrome Extension **Manifest V3**
- Vanilla JS, HTML, CSS
- [Chart.js](https://www.chartjs.org/) (bundled in `lib/`)

## Limitations (honest)

- Heuristic model—not clinical or diagnostic.
- Best with regular browsing + occasional check-ins for calibration insights.
- Per-site drain (ADS) improves with repeated visits over days.

## Data & export

Use **Export JSON** on the dashboard to download local session history, domain stats, and check-ins for your own analysis.

## License

MIT — see [LICENSE](LICENSE).

## Author

Harsh — portfolio / research project. Feedback and issues welcome via GitHub.
