# Group Games Hub — هدزآپ فارسی (Farsi Heads Up!)

A lightweight, zero-dependency multiplayer web hub for playing phone party games with 4–16 friends — starting with **Farsi Heads Up! (هدزآپ فارسی)** and architected for a full lineup of social, strategy, and living-room party games.

## Games Lineup
- 🎯 **هدزآپ فارسی (Farsi Heads Up!)** — **Live!** 400+ curated Farsi words across 10 categories, multiplayer rooms (Blue vs Red teams or Free-For-All), landscape forehead tilt mode, remote clue-giver controls, end-of-round correction, and Quick Solo mode.
- ⚖️ **مهندسی جمع (Precision Room / 50-50 Split)** — Planned
- 🐺 **کلمه مخفی / گرگینه (Werewords × Insider)** — Planned
- 🕵️ **تابلو نشو! (Fakin' It 10p Living Room)** — Planned
- 💰 **صندوق مشترک و گلدن بالز (Public Goods + Golden Balls)** — Planned
- 🧠 **آزمایشگاه ذهن (Mind Lab Game-Theory Arena)** — Planned
- ⚔️ **آوالون (Avalon Mobile)** — Planned

## Run Locally
Requires **Node.js >= 18** (zero `npm install` dependencies needed):
```bash
npm start
```
Open `http://localhost:3000` (or `http://<your-local-ip>:3000` on your home Wi-Fi).

## Push to GitHub & Deploy Free with HTTPS (Required for Phone Tilt Sensors!)
Mobile browsers (especially iPhone Safari) require **HTTPS** for accelerometer/gyroscope tilt controls. This repo includes a ready-to-use `render.yaml` Blueprint (and a `Dockerfile` for Koyeb / Fly.io / Railway).

1. **Create an empty GitHub repo** (e.g., `group-games-hub`) and push:
   ```bash
   git remote add origin https://github.com/<your-username>/group-games-hub.git
   git push -u origin main
   ```
2. **Deploy free on Render.com (no credit card required):**
   - Open [Render Dashboard](https://dashboard.render.com) → **New +** → **Blueprint** → select your repo → click **Apply**.
   - Render builds in seconds and gives you an automatic `https://...onrender.com` URL with full WebSockets (`wss://`) and `/api/health` monitoring.
3. **Add to Home Screen:** Friends can install the site as a full-screen PWA on iPhone or Android (`public/manifest.json`).

## Optional: Supabase Member Profiles & Leaderboards
The hub runs smoothly in-memory with zero database setup. When you want persistent friend profiles, session history, play time, and cross-game leaderboards:
1. Copy `.env.example` to `.env` (or add the variables in Render's dashboard).
2. Run `supabase/schema.sql` once in your Supabase **SQL Editor**.
3. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the multi-game plugin contract, Supabase schema details, and deployment comparison.
