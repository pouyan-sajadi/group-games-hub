/**
 * Optional zero-dependency Supabase persistence bridge.
 *
 * Uses Node's built-in `fetch` against the Supabase PostgREST API whenever
 * `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided in environment
 * variables. Gracefully falls back to a lightweight in-memory store when not
 * configured so local development and free deployments work immediately.
 */

// Lightweight in-memory fallback used ONLY when Supabase is not configured locally
const localMembers = new Map(); // username -> member row
const localSessions = []; // recent session records

function getConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { url, serviceKey };
}

function isConfigured() {
  const { url, serviceKey } = getConfig();
  return Boolean(url && serviceKey);
}

/**
 * Clean a raw username input into a normalized handle.
 * Keeps Persian/Unicode letters, Latin alphanumerics, underscores, and hyphens.
 * Returns empty string if no valid characters exist.
 */
function cleanUsernameInput(raw) {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .slice(0, 32);
}

/**
 * Normalize a username with a safe non-empty fallback for internal usage.
 */
function normalizeUsername(raw) {
  return cleanUsernameInput(raw) || 'guest';
}

function enrichMemberRow(row) {
  if (!row) return null;
  const totalGames = Number(row.total_games_played) || 0;
  const totalWins = Number(row.total_wins) || 0;
  const totalSeconds = Number(row.total_seconds_played) || 0;
  return {
    id: row.id || null,
    username: row.username,
    display_name: row.username,
    created_at: row.created_at || new Date().toISOString(),
    last_seen_at: row.last_seen_at || new Date().toISOString(),
    total_seconds_played: totalSeconds,
    total_games_played: totalGames,
    total_wins: totalWins,
    win_rate_pct: totalGames > 0 ? Math.round((totalWins / totalGames) * 1000) / 10 : 0,
  };
}

function ensureLocalMember(username) {
  const now = new Date().toISOString();
  let row = localMembers.get(username);
  if (!row) {
    row = {
      id: `local_${username}`,
      username,
      display_name: username,
      created_at: now,
      last_seen_at: now,
      total_seconds_played: 0,
      total_games_played: 0,
      total_wins: 0,
    };
    localMembers.set(username, row);
  } else {
    row.last_seen_at = now;
  }
  return row;
}

async function supabaseRequest(path, { method = 'GET', body, prefer } = {}) {
  const { url, serviceKey } = getConfig();
  if (!url || !serviceKey) {
    return { skipped: true };
  }

  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  };
  if (prefer) {
    headers.Prefer = prefer;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);

  try {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new Error(`Supabase ${method} ${path} failed (${res.status}): ${text.slice(0, 220)}`);
      err.httpStatus = res.status;
      err.body = text;
      throw err;
    }

    if (res.status === 204) return { ok: true, data: null };
    const text = await res.text();
    return { ok: true, data: text ? JSON.parse(text) : null };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Sign in with an existing username (no password).
 */
async function signInMember(rawUsername) {
  const username = cleanUsernameInput(rawUsername);
  if (username.length < 2) {
    return {
      ok: false,
      status: 400,
      error: 'نام کاربری باید حداقل ۲ کاراکتر (حروف یا عدد) باشد.',
    };
  }

  if (!isConfigured()) {
    const row = ensureLocalMember(username);
    return { ok: true, status: 200, configured: false, member: enrichMemberRow(row) };
  }

  try {
    const lookup = await supabaseRequest(
      `members?username=eq.${encodeURIComponent(username)}&select=*&limit=1`
    );
    const existing = Array.isArray(lookup.data) ? lookup.data[0] : null;
    if (!existing) {
      return {
        ok: false,
        status: 404,
        error: 'این نام کاربری پیدا نشد! از بخش «ساخت نام کاربری جدید» بسازش.',
      };
    }

    const updatedRes = await supabaseRequest(
      `members?id=eq.${encodeURIComponent(existing.id)}`,
      {
        method: 'PATCH',
        prefer: 'return=representation',
        body: { last_seen_at: new Date().toISOString() },
      }
    );
    const updated = Array.isArray(updatedRes.data) ? updatedRes.data[0] : existing;
    return { ok: true, status: 200, configured: true, member: enrichMemberRow(updated || existing) };
  } catch (err) {
    console.warn('[persistence] signInMember error:', err.message);
    return {
      ok: false,
      status: 502,
      error: 'خطا در ارتباط با سرور پروفایل. لطفاً چند لحظه بعد دوباره امتحان کن.',
    };
  }
}

/**
 * Register a brand-new username (no password).
 */
async function registerMember(rawUsername) {
  const username = cleanUsernameInput(rawUsername);
  if (username.length < 2) {
    return {
      ok: false,
      status: 400,
      error: 'نام کاربری باید حداقل ۲ کاراکتر (حروف یا عدد) باشد.',
    };
  }

  if (!isConfigured()) {
    const row = ensureLocalMember(username);
    return { ok: true, status: 201, configured: false, member: enrichMemberRow(row) };
  }

  try {
    const lookup = await supabaseRequest(
      `members?username=eq.${encodeURIComponent(username)}&select=id,username&limit=1`
    );
    if (Array.isArray(lookup.data) && lookup.data.length > 0) {
      return {
        ok: false,
        status: 409,
        error: 'این نام کاربری قبلاً ثبت شده! اگه مال خودته از بخش «ورود» وارد شو.',
      };
    }

    const createdRes = await supabaseRequest('members', {
      method: 'POST',
      prefer: 'return=representation',
      body: [
        {
          username,
          display_name: username,
          last_seen_at: new Date().toISOString(),
        },
      ],
    });
    const created = Array.isArray(createdRes.data) ? createdRes.data[0] : createdRes.data;
    return { ok: true, status: 201, configured: true, member: enrichMemberRow(created) };
  } catch (err) {
    if (err.httpStatus === 409 || String(err.body || '').includes('23505')) {
      return {
        ok: false,
        status: 409,
        error: 'این نام کاربری قبلاً ثبت شده! اگه مال خودته از بخش «ورود» وارد شو.',
      };
    }
    console.warn('[persistence] registerMember error:', err.message);
    return {
      ok: false,
      status: 502,
      error: 'خطا در ساخت نام کاربری. لطفاً دوباره امتحان کن.',
    };
  }
}

/**
 * Lightweight member upsert on room create/join.
 */
async function touchMember({ username, displayName }) {
  const cleanUsername = normalizeUsername(username || displayName);

  if (!isConfigured()) {
    const row = ensureLocalMember(cleanUsername);
    return { ok: true, skipped: true, member: enrichMemberRow(row) };
  }

  try {
    const res = await supabaseRequest('members?on_conflict=username', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: [
        {
          username: cleanUsername,
          display_name: cleanUsername,
          last_seen_at: new Date().toISOString(),
        },
      ],
    });
    const row = Array.isArray(res.data) ? res.data[0] : res.data;
    return { ok: true, member: enrichMemberRow(row) };
  } catch (err) {
    console.warn('[persistence] touchMember skipped:', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Persist a completed game session and its participants.
 * Database trigger in `supabase/schema.sql` automatically increments each member's
 * `total_games_played`, `total_wins`, `total_seconds_played`, and `last_seen_at`.
 */
async function recordGameSession(session) {
  if (!session || !session.gameType) return { skipped: true };

  const startedAt = session.startedAt
    ? new Date(session.startedAt).toISOString()
    : new Date().toISOString();
  const endedAt = session.endedAt
    ? new Date(session.endedAt).toISOString()
    : new Date().toISOString();
  const durationSeconds = Math.max(0, Math.round(Number(session.durationSeconds) || 0));

  const rawParticipants = Array.isArray(session.participants) ? session.participants : [];
  const memberMap = new Map();

  for (const p of rawParticipants) {
    const username = normalizeUsername(p.username || p.displayName || p.name);
    if (!memberMap.has(username)) {
      memberMap.set(username, {
        username,
        displayName: username,
        team: p.team || null,
        score: Number(p.score) || 0,
        won: Boolean(p.won),
        secondsPlayed: Math.max(
          0,
          Math.round(
            p.secondsPlayed !== undefined && p.secondsPlayed !== null
              ? Number(p.secondsPlayed)
              : durationSeconds
          )
        ),
        metrics: p.metrics && typeof p.metrics === 'object' ? p.metrics : {},
      });
    }
  }

  if (!isConfigured()) {
    const sessionRecord = {
      id: `local_sess_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      room_code: String(session.roomCode || '').slice(0, 12),
      game_type: String(session.gameType),
      mode: String(session.mode || 'default'),
      started_at: startedAt,
      ended_at: endedAt,
      duration_seconds: durationSeconds,
      winner_summary:
        session.winnerSummary && typeof session.winnerSummary === 'object'
          ? session.winnerSummary
          : {},
      participants: Array.from(memberMap.values()),
    };
    localSessions.unshift(sessionRecord);
    if (localSessions.length > 200) localSessions.length = 200;

    for (const p of memberMap.values()) {
      const m = ensureLocalMember(p.username);
      m.total_games_played += 1;
      m.total_wins += p.won ? 1 : 0;
      m.total_seconds_played += p.secondsPlayed;
      m.last_seen_at = endedAt;
    }

    return { ok: true, skipped: true, sessionId: sessionRecord.id, participantsSaved: memberMap.size };
  }

  try {
    // 1. Upsert all participating members first so we have their UUIDs
    const memberRowsToUpsert = Array.from(memberMap.values()).map((m) => ({
      username: m.username,
      display_name: m.username,
      last_seen_at: endedAt,
    }));

    const memberIdsByUsername = new Map();
    if (memberRowsToUpsert.length > 0) {
      const membersRes = await supabaseRequest('members?on_conflict=username', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: memberRowsToUpsert,
      });
      for (const row of membersRes.data || []) {
        if (row && row.username && row.id) {
          memberIdsByUsername.set(row.username, row.id);
        }
      }
    }

    // 2. Insert the game session
    const sessionRes = await supabaseRequest('game_sessions', {
      method: 'POST',
      prefer: 'return=representation',
      body: [
        {
          room_code: String(session.roomCode || '').slice(0, 12),
          game_type: String(session.gameType),
          mode: String(session.mode || 'default'),
          started_at: startedAt,
          ended_at: endedAt,
          duration_seconds: durationSeconds,
          winner_summary:
            session.winnerSummary && typeof session.winnerSummary === 'object'
              ? session.winnerSummary
              : {},
        },
      ],
    });

    const createdSession = Array.isArray(sessionRes.data) ? sessionRes.data[0] : sessionRes.data;
    if (!createdSession || !createdSession.id) {
      return { ok: false, error: 'Failed to create session record' };
    }

    // 3. Insert session participants (DB trigger updates members rollup counters)
    const participantRows = [];
    for (const [username, p] of memberMap.entries()) {
      const memberId = memberIdsByUsername.get(username);
      if (!memberId) continue;
      participantRows.push({
        session_id: createdSession.id,
        member_id: memberId,
        team: p.team,
        score: p.score,
        won: p.won,
        seconds_played: p.secondsPlayed,
        metrics: p.metrics,
      });
    }

    if (participantRows.length > 0) {
      await supabaseRequest('session_participants', {
        method: 'POST',
        prefer: 'return=minimal',
        body: participantRows,
      });
    }

    return { ok: true, sessionId: createdSession.id, participantsSaved: participantRows.length };
  } catch (err) {
    console.warn('[persistence] recordGameSession skipped:', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Fetch a member's full profile: aggregate stats, per-game breakdown, and last 10 sessions.
 */
async function getMemberProfile(rawUsername) {
  const username = cleanUsernameInput(rawUsername);
  if (username.length < 2) {
    return { ok: false, status: 400, error: 'نام کاربری نامعتبر است.' };
  }

  if (!isConfigured()) {
    const memberRow = localMembers.get(username) || ensureLocalMember(username);
    const byGame = new Map();
    const recentSessions = [];

    for (const s of localSessions) {
      const p = s.participants.find((part) => part.username === username);
      if (!p) continue;
      if (recentSessions.length < 10) {
        recentSessions.push({
          session_id: s.id,
          room_code: s.room_code,
          game_type: s.game_type,
          mode: s.mode,
          ended_at: s.ended_at,
          team: p.team,
          score: p.score,
          won: p.won,
          seconds_played: p.secondsPlayed,
          metrics: p.metrics,
        });
      }
      const g = byGame.get(s.game_type) || {
        game_type: s.game_type,
        games_played: 0,
        wins: 0,
        total_score: 0,
        best_score: 0,
        seconds_played: 0,
        last_played_at: s.ended_at,
      };
      g.games_played += 1;
      g.wins += p.won ? 1 : 0;
      g.total_score += Number(p.score) || 0;
      g.best_score = Math.max(g.best_score, Number(p.score) || 0);
      g.seconds_played += p.secondsPlayed;
      byGame.set(s.game_type, g);
    }

    const perGame = Array.from(byGame.values()).map((g) => ({
      game_type: g.game_type,
      games_played: g.games_played,
      wins: g.wins,
      avg_score: g.games_played > 0 ? Math.round((g.total_score / g.games_played) * 100) / 100 : 0,
      best_score: g.best_score,
      seconds_played: g.seconds_played,
      last_played_at: g.last_played_at,
    }));

    return {
      ok: true,
      status: 200,
      configured: false,
      member: enrichMemberRow(memberRow),
      perGame,
      recentSessions,
    };
  }

  try {
    const memberRes = await supabaseRequest(
      `members?username=eq.${encodeURIComponent(username)}&select=*&limit=1`
    );
    const memberRow = Array.isArray(memberRes.data) ? memberRes.data[0] : null;
    if (!memberRow) {
      return { ok: false, status: 404, error: 'پروفایلی با این نام کاربری پیدا نشد.' };
    }

    const [perGameRes, sessionsRes] = await Promise.all([
      supabaseRequest(
        `game_leaderboard?username=eq.${encodeURIComponent(username)}&select=*&order=wins.desc,games_played.desc`
      ).catch(() => ({ data: [] })),
      supabaseRequest(
        `session_participants?member_id=eq.${encodeURIComponent(memberRow.id)}&select=id,team,score,won,seconds_played,metrics,created_at,game_sessions(id,room_code,game_type,mode,started_at,ended_at,duration_seconds,winner_summary)&order=created_at.desc&limit=10`
      ).catch(() => ({ data: [] })),
    ]);

    const perGame = (Array.isArray(perGameRes.data) ? perGameRes.data : []).map((g) => ({
      game_type: g.game_type,
      games_played: Number(g.games_played) || 0,
      wins: Number(g.wins) || 0,
      avg_score: Number(g.avg_score) || 0,
      best_score: Number(g.best_score) || 0,
      seconds_played: Number(g.seconds_played) || 0,
      last_played_at: g.last_played_at || null,
    }));

    const recentSessions = (Array.isArray(sessionsRes.data) ? sessionsRes.data : []).map((row) => {
      const gs = row.game_sessions || {};
      return {
        session_id: gs.id || row.id,
        room_code: gs.room_code || '',
        game_type: gs.game_type || 'headsup',
        mode: gs.mode || 'default',
        ended_at: gs.ended_at || row.created_at,
        team: row.team || null,
        score: Number(row.score) || 0,
        won: Boolean(row.won),
        seconds_played: Number(row.seconds_played) || 0,
        metrics: row.metrics || {},
      };
    });

    return {
      ok: true,
      status: 200,
      configured: true,
      member: enrichMemberRow(memberRow),
      perGame,
      recentSessions,
    };
  } catch (err) {
    console.warn('[persistence] getMemberProfile error:', err.message);
    return { ok: false, status: 502, error: 'خطا در دریافت اطلاعات پروفایل.' };
  }
}

/**
 * Fetch cross-game or per-game group leaderboard.
 */
async function getLeaderboard(gameType = 'all') {
  const cleanGame = String(gameType || 'all').trim().toLowerCase() || 'all';

  if (!isConfigured()) {
    if (cleanGame === 'all') {
      const entries = Array.from(localMembers.values())
        .map((m) => {
          const enriched = enrichMemberRow(m);
          return {
            member_id: enriched.id,
            username: enriched.username,
            total_games_played: enriched.total_games_played,
            total_wins: enriched.total_wins,
            win_rate_pct: enriched.win_rate_pct,
            total_seconds_played: enriched.total_seconds_played,
            best_score: null,
            avg_score: null,
            favorite_game: null,
            last_seen_at: enriched.last_seen_at,
          };
        })
        .sort(
          (a, b) =>
            b.total_wins - a.total_wins ||
            b.total_games_played - a.total_games_played ||
            b.total_seconds_played - a.total_seconds_played
        );
      return { ok: true, status: 200, configured: false, game: 'all', entries };
    }

    const map = new Map();
    for (const s of localSessions) {
      if (s.game_type !== cleanGame) continue;
      for (const p of s.participants) {
        const cur = map.get(p.username) || {
          username: p.username,
          total_games_played: 0,
          total_wins: 0,
          total_score: 0,
          best_score: 0,
          total_seconds_played: 0,
          last_seen_at: s.ended_at,
        };
        cur.total_games_played += 1;
        cur.total_wins += p.won ? 1 : 0;
        cur.total_score += Number(p.score) || 0;
        cur.best_score = Math.max(cur.best_score, Number(p.score) || 0);
        cur.total_seconds_played += p.secondsPlayed;
        map.set(p.username, cur);
      }
    }
    const entries = Array.from(map.values())
      .map((e) => ({
        username: e.username,
        total_games_played: e.total_games_played,
        total_wins: e.total_wins,
        win_rate_pct:
          e.total_games_played > 0
            ? Math.round((e.total_wins / e.total_games_played) * 1000) / 10
            : 0,
        total_seconds_played: e.total_seconds_played,
        best_score: e.best_score,
        avg_score:
          e.total_games_played > 0
            ? Math.round((e.total_score / e.total_games_played) * 100) / 100
            : 0,
        last_seen_at: e.last_seen_at,
      }))
      .sort(
        (a, b) =>
          b.total_wins - a.total_wins ||
          (b.best_score || 0) - (a.best_score || 0) ||
          b.total_seconds_played - a.total_seconds_played
      );
    return { ok: true, status: 200, configured: false, game: cleanGame, entries };
  }

  try {
    if (cleanGame === 'all') {
      const res = await supabaseRequest('member_leaderboard?select=*&limit=100');
      const entries = (Array.isArray(res.data) ? res.data : []).map((row) => ({
        member_id: row.member_id,
        username: row.username,
        total_games_played: Number(row.total_games_played) || 0,
        total_wins: Number(row.total_wins) || 0,
        win_rate_pct: Number(row.win_rate_pct) || 0,
        total_seconds_played: Number(row.total_seconds_played) || 0,
        best_score: null,
        avg_score: null,
        favorite_game: row.favorite_game || null,
        last_seen_at: row.last_seen_at || null,
      }));
      return { ok: true, status: 200, configured: true, game: 'all', entries };
    }

    const res = await supabaseRequest(
      `game_leaderboard?game_type=eq.${encodeURIComponent(cleanGame)}&select=*&order=wins.desc,best_score.desc,seconds_played.desc&limit=100`
    );
    const entries = (Array.isArray(res.data) ? res.data : []).map((row) => {
      const gamesPlayed = Number(row.games_played) || 0;
      const wins = Number(row.wins) || 0;
      return {
        member_id: row.member_id,
        username: row.username,
        total_games_played: gamesPlayed,
        total_wins: wins,
        win_rate_pct: gamesPlayed > 0 ? Math.round((wins / gamesPlayed) * 1000) / 10 : 0,
        total_seconds_played: Number(row.seconds_played) || 0,
        best_score: Number(row.best_score) || 0,
        avg_score: Number(row.avg_score) || 0,
        favorite_game: cleanGame,
        last_seen_at: row.last_played_at || null,
      };
    });
    return { ok: true, status: 200, configured: true, game: cleanGame, entries };
  } catch (err) {
    console.warn('[persistence] getLeaderboard error:', err.message);
    return { ok: false, status: 502, error: 'خطا در دریافت جدول افتخارات.' };
  }
}

module.exports = {
  isConfigured,
  cleanUsernameInput,
  normalizeUsername,
  signInMember,
  registerMember,
  touchMember,
  recordGameSession,
  getMemberProfile,
  getLeaderboard,
};
