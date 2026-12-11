# Group Games Hub — Architecture & Operations Guide

## 1. Repository Map

```text
Group Games/
├── server/
│   ├── index.js                 # HTTP static/API server + WebSocket message router
│   ├── ws.js                    # Zero-dependency RFC 6455 WebSocket server + 25s heartbeat
│   ├── rooms.js                 # Shared multi-game room/lobby manager & team balancing
│   ├── games/
│   │   ├── registry.js          # Central game catalog + `createGameInstance()` factory
│   │   ├── headsup.js           # Live game: Farsi Heads Up! (هدزآپ فارسی)
│   │   └── <future-game>.js     # Plug-in modules for upcoming games
│   └── platform/
│       └── persistence.js       # Optional zero-dependency Supabase REST bridge
├── data/
│   └── farsi-words.js           # Curated Farsi word decks for Heads Up!
├── public/
│   ├── index.html               # RTL Farsi mobile shell + PWA manifest links
│   ├── styles.css               # Shared UI primitives + responsive forehead mode
│   ├── app.js                   # Shared lobby/WS client + Heads Up! renderer
│   ├── manifest.json            # PWA manifest ("Add to Home Screen")
│   ├── icon.svg                 # Vector app icon
│   └── games/                   # (Optional) Future per-game client UI modules
├── supabase/
│   └── schema.sql               # PostgreSQL tables, indexes, rollup trigger & leaderboards
├── docs/
│   └── ARCHITECTURE.md          # This document
├── render.yaml                  # 1-click Render.com Free Tier Blueprint (HTTPS + WSS)
├── Dockerfile                   # Slim Node 22 Alpine container (Koyeb / Fly.io / Railway)
├── .dockerignore
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

---

## 2. Plugging New Games into the Hub

The platform decouples **room management** (`server/rooms.js`) from **game rules** (`server/games/*`) via `server/games/registry.js`.

### Server-Side Game Contract
To add a new game (e.g. `server/games/precision-room.js`):
1. Implement a game class accepting `(room, broadcastFn, hooks = {})`:
   - `phase` string (`'lobby'` initially, plus game-specific phases)
   - `startGame()` — returns `{ ok: true }` or `{ error: '...' }`
   - `getStateForPlayer(viewerId)` — returns the per-player serialized view (so hidden roles/words stay secret!)
   - `clearTimers()` — cleans up any active `setTimeout` / `setInterval`
   - `returnToLobby(playerId)` — resets back to `'lobby'`
   - Call `hooks.onGameComplete(summary)` when a match finishes so Supabase automatically records history & wins.
2. Register it in `server/games/registry.js`:
   - Flip `status: 'live'`
   - Set `create: (room, broadcastFn, hooks) => new YourGame(room, broadcastFn, hooks)`
3. Route any game-specific WebSocket action types in `server/index.js` (or expose a generic `game.handleAction(playerId, msg)` method).

### Client-Side Game UI
- Future games can place modular views in `public/games/<game-id>.js` and mount into `#app` whenever `state.room.settings.gameType === '<game-id>'`.
- The shared lobby (`select_game`, player roster, team balancer, reconnects, and `GET /api/games`) works across every registered game.

---

## 3. Supabase Member Profiles & Metrics Flow

Persistence is **100% optional**:
- When `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are unset, `server/platform/persistence.js` silently no-ops and the server runs purely in-memory.
- When configured:
  1. **Join / Create Room:** `rooms.js` fires a non-blocking `persistence.touchMember({ username, displayName })` to upsert the friend in `public.members` and update `last_seen_at`.
  2. **Game Complete:** Each game invokes `hooks.onGameComplete(summary)`. `persistence.recordGameSession(summary)` upserts all participating members, inserts one row into `public.game_sessions`, and inserts each player's row into `public.session_participants` (including flexible `metrics jsonb`).
  3. **Automatic Rollups:** A PostgreSQL trigger (`trg_sync_member_stats`) atomically increments `members.total_games_played`, `members.total_wins`, and `members.total_seconds_played`.
  4. **Leaderboards:** Query `public.member_leaderboard` (cross-game wins, win rate, minutes played, favorite game) or `public.game_leaderboard` (per-game stats).

To activate Supabase:
1. Create a free project at [supabase.com](https://supabase.com).
2. Open **SQL Editor** → paste and run `supabase/schema.sql`.
3. Copy **Project URL** (`SUPABASE_URL`) and **Service Role Key** (`SUPABASE_SERVICE_ROLE_KEY`) into your `.env` (local) or Render Environment Variables (production).

---

## 4. Free HTTPS + WebSockets Deployment Comparison

iPhone Safari and modern Android browsers **require HTTPS** to grant access to `DeviceMotionEvent` (forehead tilt sensors).

| Provider | Free Tier | Credit Card? | Auto HTTPS + WSS | Cold Start | Best For |
| --- | --- | --- | --- | --- | --- |
| **Render.com** (`render.yaml`) | Free Web Service (750 hrs/mo) | **No** | Yes (`*.onrender.com`) | ~30–50s after 15m idle | **Recommended:** 1-click Blueprint, zero Docker/CLI needed |
| **Koyeb** (`Dockerfile`) | 1 Free Nano Web Service | Card verification may apply | Yes (`*.koyeb.app`) | Scale-to-zero | Fast global edge Docker deploys |
| **Fly.io** (`Dockerfile`) | Pay-as-you-go (small usage waived < $5) | Yes | Yes (`*.fly.dev`) | Fast (<5s) | Lowest latency near specific region |
| **Railway** (`Dockerfile`) | $5 trial / Hobby $5/mo | Trial / Paid | Yes | None | Always-on paid option |

### Step-by-Step: GitHub + 1-Click Render Blueprint Deploy (~2 minutes)
1. **Create a GitHub repository** (e.g. `group-games-hub`) at [github.com/new](https://github.com/new) (leave it empty—no README/gitignore).
2. **Push this local repository:**
   ```bash
   git remote add origin https://github.com/<your-username>/group-games-hub.git
   git push -u origin main
   ```
3. **Deploy on Render.com (Free, Automatic HTTPS):**
   - Go to [dashboard.render.com](https://dashboard.render.com) → **New +** → **Blueprint**.
   - Connect your `group-games-hub` GitHub repo.
   - Render detects `render.yaml` automatically (`plan: free`, `healthCheckPath: /api/health`).
   - Click **Apply** (leave `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` blank for now unless you already set up Supabase).
4. **Play on phones:**
   - Open your `https://group-games-hub.onrender.com` link on iPhone/Android.
   - Tilt sensors work immediately over HTTPS, and friends can tap **Share → Add to Home Screen** for full-screen PWA play!
