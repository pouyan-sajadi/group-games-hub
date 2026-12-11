/**
 * Optional zero-dependency Supabase persistence bridge.
 *
 * Uses Node's built-in `fetch` against the Supabase PostgREST API whenever
 * `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided in environment
 * variables. Gracefully no-ops (in-memory only) when not configured so local
 * development and free deployments work immediately with zero setup.
 */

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
 * Normalize a player's display name or handle into a consistent username key.
 * Keeps Persian/Unicode letters, Latin alphanumerics, underscores, and hyphens.
 */
function normalizeUsername(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .slice(0, 32);
  return cleaned || 'guest';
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
  const timeout = setTimeout(() => controller.abort(), 6000);

  try {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Supabase ${method} ${path} failed (${res.status}): ${text.slice(0, 200)}`);
    }

    if (res.status === 204) return { ok: true, data: null };
    const text = await res.text();
    return { ok: true, data: text ? JSON.parse(text) : null };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Lightweight member upsert on room create/join.
 */
async function touchMember({ username, displayName }) {
  if (!isConfigured()) return { skipped: true };

  const cleanDisplay = String(displayName || username || 'بازیکن').trim().slice(0, 40) || 'بازیکن';
  const cleanUsername = normalizeUsername(username || cleanDisplay);

  try {
    const res = await supabaseRequest('members?on_conflict=username', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: [
        {
          username: cleanUsername,
          display_name: cleanDisplay,
          last_seen_at: new Date().toISOString(),
        },
      ],
    });
    const row = Array.isArray(res.data) ? res.data[0] : res.data;
    return { ok: true, member: row || null };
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
  if (!isConfigured()) return { skipped: true };
  if (!session || !session.gameType) return { skipped: true };

  try {
    const startedAt = session.startedAt
      ? new Date(session.startedAt).toISOString()
      : new Date().toISOString();
    const endedAt = session.endedAt
      ? new Date(session.endedAt).toISOString()
      : new Date().toISOString();
    const durationSeconds = Math.max(0, Math.round(Number(session.durationSeconds) || 0));

    // 1. Upsert all participating members first so we have their UUIDs
    const rawParticipants = Array.isArray(session.participants) ? session.participants : [];
    const memberMap = new Map(); // normalized username -> participant payload

    for (const p of rawParticipants) {
      const displayName = String(p.displayName || p.name || p.username || 'بازیکن').trim().slice(0, 40);
      const username = normalizeUsername(p.username || displayName);
      if (!memberMap.has(username)) {
        memberMap.set(username, {
          username,
          displayName,
          team: p.team || null,
          score: Number(p.score) || 0,
          won: Boolean(p.won),
          secondsPlayed: Math.max(0, Math.round(Number(p.secondsPlayed) || durationSeconds)),
          metrics: p.metrics && typeof p.metrics === 'object' ? p.metrics : {},
        });
      }
    }

    const memberRowsToUpsert = Array.from(memberMap.values()).map((m) => ({
      username: m.username,
      display_name: m.displayName,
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

module.exports = {
  isConfigured,
  normalizeUsername,
  touchMember,
  recordGameSession,
};
