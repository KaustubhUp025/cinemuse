# CineMuse 🎬 — the muse for your passion film

**▶ Live demo: https://cinemuse-orcin.vercel.app** — no login, just bring a short film.

Built for the [DEV Weekend Challenge: Passion Edition](https://dev.to/challenges/weekend-2026-07-09) · MIT licensed — fork it, run it, remix it.

An AI film mentor for the short films people pour their nights into. Upload your film (animated or
live action, up to 12 min), share your plot & intent, and CineMuse **watches the whole thing** with
Google Gemini — then hands back an interactive critique:

- 🎯 **The annotated cut** — time-coded notes rendered as clickable, color-coded markers on the
  timeline (Frame.io-style, but the AI writes the annotations). Click a marker → the film seeks there.
- 🎬 **Scene-by-scene breakdown** with real thumbnails (captured client-side, in your browser).
- 📈 **Emotional story arc** — an interactive intensity graph of your film's beats.
- 🏆 **Craft report** — scores for story, pacing, visual craft, composition & color, sound.
- 🩺 **The plot doctor** — stakes read, alternative directions, ending ideas, what to cut.
- 💬 **Ask the Muse** — a follow-up chat grounded in what the AI actually saw (zero re-watching cost).

Built for the **DEV Weekend Challenge: Passion Edition** (uses Google Gemini → Google AI category).

## How it works
```
Browser: pick film → duration/aspect + cover thumb
  ├─ POST /api/video/start   → Gemini resumable upload session (key stays server-side)
  ├─ browser → Google direct  → the file uploads straight to the CORS-enabled session URL
  │                             (no key needed, no proxy size limits, real progress events)
  └─ POST /api/analyze
        MAP    → gemini-flash-lite watches each ~20s segment (low-res, by time offset)
        REDUCE → gemini-flash writes the critique from the text notes + your plot/intent
        (then the file is deleted from Gemini)
  └─ POST /api/ask            → follow-up Q&A over the saved observations (text-only)
```
Whole-film analysis, but video tokens are paid once, cheaply — the expensive reasoning is text-only.
Sessions save to localStorage ("My screening room"). Open demo, no login; per-IP rate limits protect
the free Gemini quota.

## Run it yourself (~3 minutes)
All you need is Node 18+ and a **free** Gemini key (no credit card):
```bash
git clone https://github.com/KaustubhUp025/cinemuse.git && cd cinemuse
cp .env.example .env.local   # paste your key from https://aistudio.google.com/apikey
npm run dev                  # → http://localhost:3000
```
No dependencies to install — the dev server is a single Node file, the frontend is vanilla HTML/CSS/JS.

## Deploy your own (Vercel free tier)
```bash
vercel link
# set GEMINI_API_KEY (+ optionally GEMINI_MODEL, GEMINI_MAP_MODEL) in Vercel → Settings → Env Vars
vercel deploy --prod
```

## Privacy
The film is uploaded to Google's Gemini for analysis and deleted immediately after (Gemini also
auto-expires files within 48h). Nothing is stored server-side; saved sessions live only in your browser.
