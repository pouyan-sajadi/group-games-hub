const crypto = require('crypto');
const { getWordsForCategory, getCategoryMeta } = require('../../data/farsi-words');

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 16;
const TRANSITION_MS = 2000;
const SKIP_LOCK_MS = 10000;
const SKIP_GRACE_MS = 9800;
const GUESS_DEBOUNCE_MS = 600;
const FOUL_PENALTY_MS = 15000;
const PLAYER_UNDO_WINDOW_MS = 8000;

const DOWR_TEAMS = [
  { id: 0, nameFa: 'تیم ۱', emoji: '🔵', color: '#3b82f6' },
  { id: 1, nameFa: 'تیم ۲', emoji: '🔴', color: '#f43f5e' },
  { id: 2, nameFa: 'تیم ۳', emoji: '🟢', color: '#10b981' },
  { id: 3, nameFa: 'تیم ۴', emoji: '🟡', color: '#eab308' },
  { id: 4, nameFa: 'تیم ۵', emoji: '🟣', color: '#a855f7' },
  { id: 5, nameFa: 'تیم ۶', emoji: '🟠', color: '#f97316' },
  { id: 6, nameFa: 'تیم ۷', emoji: '🩵', color: '#06b6d4' },
  { id: 7, nameFa: 'تیم ۸', emoji: '🩷', color: '#ec4899' },
];

function cryptoShuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Interleaves active teams round-robin so every pair sits on exact opposite
 * sides of the circle.
 * Example (4 pairs): [A1, B1, C1, D1, A2, B2, C2, D2]
 * Example (odd 7p):  [A1, B1, C1, A2, B2, C2, A3]
 */
function buildCircleOrder(teams) {
  const active = (teams || []).filter(
    (t) => t && Array.isArray(t.memberIds) && t.memberIds.length > 0
  );
  if (active.length === 0) return [];
  const maxLen = Math.max(...active.map((t) => t.memberIds.length));
  const order = [];
  for (let slot = 0; slot < maxLen; slot++) {
    for (const team of active) {
      if (slot < team.memberIds.length) {
        order.push(team.memberIds[slot]);
      }
    }
  }
  return order;
}

class DowrGame {
  constructor(room, broadcastFn, hooks = {}) {
    this.room = room;
    this.broadcast = broadcastFn;
    this.hooks = hooks || {};

    // lobby | circle_setup | turn_transition | turn_active | paused | checkpoint | game_over
    this.phase = 'lobby';
    this.mode = 'teams';
    this.gameStartedAt = null;
    this.gameCompletedEmitted = false;

    // Configurable timings (overrideable in unit tests if needed)
    this.transitionDurationMs = TRANSITION_MS;
    this.skipLockMs = SKIP_LOCK_MS;
    this.skipGraceMs = SKIP_GRACE_MS;
    this.guessDebounceMs = GUESS_DEBOUNCE_MS;
    this.foulPenaltyMs = FOUL_PENALTY_MS;
    this.playerUndoWindowMs = PLAYER_UNDO_WINDOW_MS;

    // Match settings snapshot
    this.teamInitialSeconds = 150;
    this.teamInitialMs = 150000;
    this.categoryId = 'mix';

    // Participants, teams & circle seating
    this.participantIds = [];
    this.playersState = new Map(); // playerId -> { id, username, teamId, wordsGuessed, removed }
    this.teams = new Map(); // teamId (0..7) -> team object
    this.teamOrder = []; // ordered teamIds
    this.seatOrder = []; // playerId[] clockwise around circle
    this.activeSeatIndex = 0;
    this.activePlayerId = null;

    // Word deck
    this.wordSeq = 0;
    this.wordDeck = [];
    this.currentWord = null; // { id, word, categoryName, categoryEmoji } | null

    // Chess-clock & 10s skip timers
    this.turnTimer = null;
    this.transitionTimer = null;
    this.phaseEndsAt = null; // turn_transition end timestamp
    this.turnClockResumedAt = null; // when active team clock started/resumed
    this.teamEndsAt = null; // active team expiration timestamp
    this.turnActiveStartedAt = 0; // anti-double-tap debounce timestamp
    this.wordElapsedBeforePauseMs = 0;
    this.wordResumedAt = null;

    // Rounds, checkpoints, pause & undo state
    this.completedRounds = 0;
    this.turnsInRound = 0;
    this.eliminationSeq = 0;
    this.lastEliminatedTeamId = null;
    this.checkpointReason = null; // 'two_rounds' | 'team_eliminated' | null
    this.pauseReason = null; // 'host_paused' | 'undo_misclick' | 'active_disconnected' | null
    this.pausedFromPhase = null; // 'turn_active' | 'turn_transition' | null
    this.undoSnapshot = null;
    this.winnerTeamId = null;
  }

  clearTimers() {
    if (this.turnTimer) {
      clearTimeout(this.turnTimer);
      this.turnTimer = null;
    }
    if (this.transitionTimer) {
      clearTimeout(this.transitionTimer);
      this.transitionTimer = null;
    }
  }

  getCurrentPlayerId() {
    return this.activePlayerId || null;
  }

  _isPlayerConnected(playerId) {
    const rp = this.room.players.get(playerId);
    const ps = this.playersState.get(playerId);
    if (ps && ps.removed) return false;
    return Boolean(rp && rp.connected);
  }

  _getLatestUsername(playerId, fallback = 'guest') {
    const rp = this.room.players.get(playerId);
    if (rp && (rp.username || rp.name)) return rp.username || rp.name;
    const ps = this.playersState.get(playerId);
    if (ps && ps.username) return ps.username;
    return fallback;
  }

  _getTeamForPlayer(playerId) {
    const ps = this.playersState.get(playerId);
    if (!ps) return null;
    return this.teams.get(ps.teamId) || null;
  }

  _isSeatSurviving(playerId) {
    const ps = this.playersState.get(playerId);
    if (!ps || ps.removed) return false;
    const team = this.teams.get(ps.teamId);
    return Boolean(team && !team.eliminated);
  }

  _getSurvivingSeatIds() {
    return this.seatOrder.filter((pid) => this._isSeatSurviving(pid));
  }

  _getSurvivingTeams() {
    return this.teamOrder
      .map((tid) => this.teams.get(tid))
      .filter((t) => t && !t.eliminated);
  }

  _findFirstSurvivingSeatIndex() {
    for (let i = 0; i < this.seatOrder.length; i++) {
      if (this._isSeatSurviving(this.seatOrder[i])) return i;
    }
    return 0;
  }

  _findNextSurvivingSeatIndex(fromIndex) {
    const len = this.seatOrder.length;
    if (len === 0) return 0;
    for (let step = 1; step <= len; step++) {
      const idx = (fromIndex + step) % len;
      if (this._isSeatSurviving(this.seatOrder[idx])) {
        return idx;
      }
    }
    return fromIndex % len;
  }

  _drawWord() {
    if (this.wordDeck.length === 0) {
      const pool = getWordsForCategory(this.categoryId);
      this.wordDeck = cryptoShuffle(pool);
    }
    const item = this.wordDeck.pop() || {
      word: 'دُور',
      categoryName: 'عمومی',
      categoryEmoji: '🔄',
    };
    this.wordSeq += 1;
    return {
      id: `dw_${this.wordSeq}`,
      word: item.word,
      categoryName: item.categoryName || 'مخلوط',
      categoryEmoji: item.categoryEmoji || '🎲',
    };
  }

  _getCurrentWordElapsedMs(now = Date.now()) {
    let total = this.wordElapsedBeforePauseMs || 0;
    if (this.phase === 'turn_active' && this.wordResumedAt) {
      total += Math.max(0, now - this.wordResumedAt);
    }
    return total;
  }

  _freezeActiveClock(now = Date.now()) {
    if (this.phase === 'turn_active' && this.turnClockResumedAt) {
      const elapsed = Math.max(0, now - this.turnClockResumedAt);
      const team = this._getTeamForPlayer(this.activePlayerId);
      if (team && !team.eliminated) {
        team.remainingMs = Math.max(0, team.remainingMs - elapsed);
      }
      this.turnClockResumedAt = null;
      this.teamEndsAt = null;
    }
    if (this.wordResumedAt) {
      this.wordElapsedBeforePauseMs += Math.max(0, now - this.wordResumedAt);
      this.wordResumedAt = null;
    }
  }

  // --- Phase 0 -> 1: startGame() -> circle_setup ---
  startGame() {
    this.clearTimers();
    const players = this.room.getActivePlayers();
    if (players.length < MIN_PLAYERS) {
      return { error: `برای شروع بازی دُور حداقل ${MIN_PLAYERS} بازیکن لازم است.` };
    }
    if (players.length > MAX_PLAYERS) {
      return { error: `حداکثر ${MAX_PLAYERS} بازیکن می‌توانند در بازی دُور شرکت کنند.` };
    }

    // Ensure every player has a valid dwTeam (0..7)
    if (typeof this.room._ensureDowrTeamsAssigned === 'function') {
      this.room._ensureDowrTeamsAssigned();
    } else {
      players.forEach((p, idx) => {
        if (!Number.isInteger(p.dwTeam) || p.dwTeam < 0 || p.dwTeam > 7) {
          p.dwTeam = Math.min(7, Math.floor(idx / 2));
        }
      });
    }

    // Ensure at least 2 distinct teams have players!
    const distinctSet = new Set(players.map((p) => p.dwTeam));
    if (distinctSet.size < 2) {
      if (players.length === 2) {
        players[0].dwTeam = 0;
        players[1].dwTeam = 1;
      } else if (players.length === 3) {
        players[0].dwTeam = 0;
        players[1].dwTeam = 0;
        players[2].dwTeam = 1;
      } else {
        const pairCount = Math.min(8, Math.floor(players.length / 2));
        players.forEach((p, idx) => {
          p.dwTeam = idx < pairCount * 2 ? Math.floor(idx / 2) : 0;
        });
      }
    }

    const settings = this.room.settings || {};
    const rawSec = Number(settings.dwTeamSeconds);
    this.teamInitialSeconds = [120, 150, 180].includes(rawSec) ? rawSec : 150;
    this.teamInitialMs = this.teamInitialSeconds * 1000;
    this.categoryId =
      typeof settings.dwCategory === 'string' && settings.dwCategory.trim()
        ? settings.dwCategory.trim()
        : 'mix';

    this.gameStartedAt = Date.now();
    this.gameCompletedEmitted = false;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    this.participantIds = players.map((p) => p.id);
    this.playersState.clear();
    this.teams.clear();
    this.teamOrder = [];

    // Group players into active teams ordered by team index (0..7)
    const buckets = new Map();
    for (const p of players) {
      const tid = Number.isInteger(p.dwTeam) && p.dwTeam >= 0 && p.dwTeam <= 7 ? p.dwTeam : 0;
      p.dwTeam = tid;
      p.waitingForNextRound = false;
      p.joinedGameAt = this.gameStartedAt;

      if (!buckets.has(tid)) buckets.set(tid, []);
      buckets.get(tid).push(p.id);

      this.playersState.set(p.id, {
        id: p.id,
        username: p.username || p.name,
        teamId: tid,
        wordsGuessed: 0,
        removed: false,
      });
    }

    const sortedTeamIds = Array.from(buckets.keys()).sort((a, b) => a - b);
    const teamsArray = [];
    for (const tid of sortedTeamIds) {
      const meta = DOWR_TEAMS[tid] || DOWR_TEAMS[0];
      const teamObj = {
        id: tid,
        nameFa: meta.nameFa,
        emoji: meta.emoji,
        color: meta.color,
        memberIds: buckets.get(tid),
        remainingMs: this.teamInitialMs,
        initialMs: this.teamInitialMs,
        eliminated: false,
        eliminatedAtRound: null,
        eliminatedOrder: null,
        wordsGuessed: 0,
        wordsSkipped: 0,
        fouls: 0,
      };
      this.teams.set(tid, teamObj);
      this.teamOrder.push(tid);
      teamsArray.push(teamObj);
    }

    this.seatOrder = buildCircleOrder(teamsArray);
    this.activeSeatIndex = 0;
    this.activePlayerId = this.seatOrder[0] || null;

    // Shuffle word deck from 1,238-word Farsi bank
    this.wordSeq = 0;
    this.wordDeck = cryptoShuffle(getWordsForCategory(this.categoryId));
    this.currentWord = null;

    // Reset turn/round/pause/undo tracking
    this.phaseEndsAt = null;
    this.turnClockResumedAt = null;
    this.teamEndsAt = null;
    this.turnActiveStartedAt = 0;
    this.wordElapsedBeforePauseMs = 0;
    this.wordResumedAt = null;
    this.completedRounds = 0;
    this.turnsInRound = 0;
    this.eliminationSeq = 0;
    this.lastEliminatedTeamId = null;
    this.checkpointReason = null;
    this.pauseReason = null;
    this.pausedFromPhase = null;
    this.undoSnapshot = null;
    this.winnerTeamId = null;

    this.phase = 'circle_setup';
    this.broadcast({ dwEvent: { type: 'circle_setup', at: Date.now() } });
    return { ok: true };
  }

  // --- Phase 1 -> 2: Host confirms everyone is seated around the circle ---
  startPlay(requesterId) {
    if (this.phase !== 'circle_setup') {
      return { error: 'الان مرحله چیدمان دایره نیست.' };
    }
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند بازی را شروع کند.' };
    }
    if (this.seatOrder.length === 0) {
      return { error: 'هیچ بازیکنی در دایره ثبت نشده است.' };
    }

    this.activeSeatIndex = this._findFirstSurvivingSeatIndex();
    this.activePlayerId = this.seatOrder[this.activeSeatIndex] || null;
    this._enterTurnTransition();
    return { ok: true };
  }

  // --- Phase 2: turn_transition (2.0s handoff beat — clock does NOT burn!) ---
  _enterTurnTransition(extraEvent = null) {
    this.clearTimers();
    const now = Date.now();
    this.phase = 'turn_transition';
    this.currentWord = null;
    this.turnClockResumedAt = null;
    this.teamEndsAt = null;
    this.wordElapsedBeforePauseMs = 0;
    this.wordResumedAt = null;
    this.pauseReason = null;
    this.pausedFromPhase = null;
    this.checkpointReason = null;
    this.phaseEndsAt = now + this.transitionDurationMs;

    this.transitionTimer = setTimeout(() => {
      this._enterTurnActive(false);
    }, this.transitionDurationMs);

    this.broadcast({
      dwEvent: extraEvent || {
        type: 'handoff',
        playerId: this.activePlayerId,
        at: now,
      },
    });
  }

  readyNow(requesterId) {
    if (this.phase !== 'turn_transition') {
      return { error: 'الان در مرحله آماده‌باش نوبت نیست.' };
    }
    const isActive = requesterId === this.activePlayerId;
    const isHostFallback =
      requesterId === this.room.hostId && !this._isPlayerConnected(this.activePlayerId);
    if (!isActive && !isHostFallback) {
      return { error: 'فقط بازیکن نوبت فعلی می‌تواند سریع‌تر شروع کند.' };
    }

    this._enterTurnActive(false);
    return { ok: true };
  }

  // --- Phase 3: turn_active (live per-team chess clock + 10s visual skip lock) ---
  _enterTurnActive(resumeExisting = false) {
    this.clearTimers();
    const team = this._getTeamForPlayer(this.activePlayerId);
    if (!team || team.eliminated || team.remainingMs <= 0) {
      this._onTeamTimeExpired(false);
      return;
    }

    const now = Date.now();
    if (!resumeExisting || !this.currentWord) {
      this.currentWord = this._drawWord();
      this.wordElapsedBeforePauseMs = 0;
    }

    this.phase = 'turn_active';
    this.phaseEndsAt = null;
    this.pauseReason = null;
    this.pausedFromPhase = null;
    this.turnClockResumedAt = now;
    this.wordResumedAt = now;
    this.turnActiveStartedAt = now;
    this.teamEndsAt = now + team.remainingMs;

    this.turnTimer = setTimeout(() => {
      this._onTeamTimeExpired(false);
    }, team.remainingMs);

    this.broadcast({
      dwEvent: {
        type: resumeExisting ? 'resumed' : 'turn_active',
        playerId: this.activePlayerId,
        teamId: team.id,
        at: now,
      },
    });
  }

  wordGuessed(requesterId) {
    if (this.phase !== 'turn_active') {
      return { error: 'الان نوبت فعالی در جریان نیست.' };
    }
    if (requesterId !== this.activePlayerId) {
      return { error: 'فقط بازیکن فعال این نوبت می‌تواند حدس درست را ثبت کند.' };
    }

    const now = Date.now();
    if (
      this.guessDebounceMs > 0 &&
      this.turnActiveStartedAt &&
      now - this.turnActiveStartedAt < this.guessDebounceMs
    ) {
      return { ok: true, debounced: true };
    }

    const team = this._getTeamForPlayer(this.activePlayerId);
    if (!team || team.eliminated) {
      return { error: 'تیم فعال معتبر نیست.' };
    }

    // Immediately freeze team clock!
    this._freezeActiveClock(now);
    this.clearTimers();

    if (team.remainingMs <= 0) {
      this._onTeamTimeExpired(false);
      return { ok: true, expired: true };
    }

    const prevPlayerId = this.activePlayerId;
    const prevSeatIndex = this.activeSeatIndex;
    const prevTeamId = team.id;
    const prevTeamRemainingMs = team.remainingMs;
    const prevWord = this.currentWord;
    const prevTurnCountInRound = this.turnsInRound;
    const prevRoundNumber = this.completedRounds;

    team.wordsGuessed += 1;
    const ps = this.playersState.get(prevPlayerId);
    if (ps) ps.wordsGuessed += 1;

    // Check 2-full-round checkpoint
    const survivingCount = this._getSurvivingSeatIds().length;
    this.turnsInRound += 1;
    let hitTwoRoundCheckpoint = false;
    if (survivingCount > 0 && this.turnsInRound >= survivingCount) {
      this.turnsInRound = 0;
      this.completedRounds += 1;
      if (this.completedRounds % 2 === 0) {
        hitTwoRoundCheckpoint = true;
      }
    }

    // Advance clockwise to next surviving seat
    const nextSeatIndex = this._findNextSurvivingSeatIndex(this.activeSeatIndex);
    const nextPlayerId = this.seatOrder[nextSeatIndex] || prevPlayerId;
    const nextTeam = this._getTeamForPlayer(nextPlayerId);

    this.activeSeatIndex = nextSeatIndex;
    this.activePlayerId = nextPlayerId;
    this.currentWord = null;
    this.wordElapsedBeforePauseMs = 0;
    this.wordResumedAt = null;

    // Save undo snapshot (100% lossless rollback safety net!)
    this.undoSnapshot = {
      prevPlayerId,
      prevSeatIndex,
      prevTeamId,
      prevTeamRemainingMs,
      prevWord,
      prevTurnCountInRound,
      prevRoundNumber,
      nextTeamId: nextTeam ? nextTeam.id : null,
      nextTeamRemainingMsBeforeTurn: nextTeam ? nextTeam.remainingMs : 0,
      timestamp: now,
      canUndo: true,
    };

    if (hitTwoRoundCheckpoint) {
      this.phase = 'checkpoint';
      this.checkpointReason = 'two_rounds';
      this.lastEliminatedTeamId = null;
      this.phaseEndsAt = null;
      this.broadcast({
        dwEvent: {
          type: 'checkpoint',
          reason: 'two_rounds',
          at: now,
        },
      });
      return { ok: true, checkpoint: true, checkpointReason: 'two_rounds' };
    }

    this._enterTurnTransition({
      type: 'guessed',
      prevPlayerId,
      nextPlayerId,
      at: now,
    });
    return { ok: true, checkpoint: false };
  }

  skipWord(requesterId) {
    if (this.phase !== 'turn_active') {
      return { error: 'تعویض کلمه فقط هنگام نوبت فعال ممکن است.' };
    }
    if (requesterId !== this.activePlayerId) {
      return { error: 'فقط بازیکن فعال می‌تواند کلمه را عوض کند.' };
    }

    const now = Date.now();
    const elapsed = this._getCurrentWordElapsedMs(now);
    if (elapsed < this.skipGraceMs) {
      const remSec = Math.max(1, Math.ceil((this.skipLockMs - elapsed) / 1000));
      return {
        error: `دکمه تعویض کلمه تا ${remSec} ثانیه دیگر قفل است!`,
      };
    }

    const team = this._getTeamForPlayer(this.activePlayerId);
    if (team) team.wordsSkipped += 1;

    this.undoSnapshot = null;
    this.currentWord = this._drawWord();
    this.wordElapsedBeforePauseMs = 0;
    this.wordResumedAt = now;

    this.broadcast({
      dwEvent: {
        type: 'word_skipped',
        playerId: this.activePlayerId,
        at: now,
      },
    });
    return { ok: true, word: this.currentWord };
  }

  reportFoul(requesterId) {
    if (this.phase !== 'turn_active') {
      return { error: 'ثبت خطا فقط در حین نوبت فعال ممکن است.' };
    }
    if (requesterId !== this.activePlayerId && requesterId !== this.room.hostId) {
      return { error: 'فقط بازیکن فعال یا میزبان می‌تواند خطا ثبت کند.' };
    }

    const team = this._getTeamForPlayer(this.activePlayerId);
    if (!team || team.eliminated) {
      return { error: 'تیم فعال معتبر نیست.' };
    }

    const now = Date.now();
    this.undoSnapshot = null;
    this._freezeActiveClock(now);
    this.clearTimers();

    team.remainingMs = Math.max(0, team.remainingMs - this.foulPenaltyMs);
    team.fouls += 1;

    if (team.remainingMs <= 0) {
      this._onTeamTimeExpired(true);
      return { ok: true, eliminated: true, remainingMs: 0 };
    }

    // Deal fresh word, reset 10s skip timer, resume active team's clock
    this.currentWord = this._drawWord();
    this.wordElapsedBeforePauseMs = 0;
    this.wordResumedAt = now;
    this.turnClockResumedAt = now;
    this.teamEndsAt = now + team.remainingMs;

    this.turnTimer = setTimeout(() => {
      this._onTeamTimeExpired(false);
    }, team.remainingMs);

    this.broadcast({
      dwEvent: {
        type: 'foul',
        teamId: team.id,
        at: now,
      },
    });
    return { ok: true, eliminated: false, remainingMs: team.remainingMs };
  }

  // --- Undo Accidental Guess (Host anytime while snapshot valid, OR prev player within 8s / turn_transition) ---
  undoLastGuess(requesterId) {
    const snap = this.undoSnapshot;
    if (!snap || !snap.canUndo) {
      return { error: 'حدسی برای برگشت دادن وجود ندارد.' };
    }
    if (!['turn_transition', 'turn_active', 'paused', 'checkpoint'].includes(this.phase)) {
      return { error: 'در این مرحله امکان برگشت نوبت نیست.' };
    }

    const now = Date.now();
    const isHost = requesterId === this.room.hostId;
    const isPrevPlayer = requesterId === snap.prevPlayerId;
    const withinPlayerWindow =
      this.phase === 'turn_transition' || now - snap.timestamp <= this.playerUndoWindowMs;

    if (!isHost && !(isPrevPlayer && withinPlayerWindow)) {
      return { error: 'زمان برگشت برای بازیکن تمام شده؛ فقط میزبان می‌تواند نوبت را برگرداند.' };
    }

    this.clearTimers();

    // 1. Refund 100% of any milliseconds burned by nextTeamId!
    if (snap.nextTeamId !== null && snap.nextTeamId !== undefined) {
      const nextTeam = this.teams.get(snap.nextTeamId);
      if (nextTeam && !nextTeam.eliminated) {
        nextTeam.remainingMs = snap.nextTeamRemainingMsBeforeTurn;
      }
    }

    // 2. Decrement previous team & player word count and restore exact remainingMs!
    const prevTeam = this.teams.get(snap.prevTeamId);
    if (prevTeam) {
      prevTeam.wordsGuessed = Math.max(0, prevTeam.wordsGuessed - 1);
      prevTeam.remainingMs = snap.prevTeamRemainingMs;
    }
    const prevPs = this.playersState.get(snap.prevPlayerId);
    if (prevPs) {
      prevPs.wordsGuessed = Math.max(0, prevPs.wordsGuessed - 1);
    }

    // 3. Restore turn & round tracking back to prevPlayerId with a FRESH unused word!
    this.activeSeatIndex = snap.prevSeatIndex;
    this.activePlayerId = snap.prevPlayerId;
    this.turnsInRound = snap.prevTurnCountInRound;
    this.completedRounds = snap.prevRoundNumber;

    this.currentWord = this._drawWord();
    this.wordElapsedBeforePauseMs = 0;
    this.wordResumedAt = null;
    this.turnClockResumedAt = null;
    this.teamEndsAt = null;
    this.phaseEndsAt = null;
    this.checkpointReason = null;
    this.undoSnapshot = null;

    // 4. Place cleanly in paused state so everyone resets calmly before Host resumes!
    this.phase = 'paused';
    this.pausedFromPhase = 'turn_active';
    this.pauseReason = 'undo_misclick';

    this.broadcast({
      dwEvent: {
        type: 'undo',
        restoredPlayerId: this.activePlayerId,
        at: now,
      },
    });
    return { ok: true, restoredPlayerId: this.activePlayerId };
  }

  // --- Phase 4: Host Pause / Resume / Replace Word / Skip Player ---
  _pauseInternal(reason = 'host_paused', shouldBroadcast = true) {
    if (this.phase !== 'turn_active' && this.phase !== 'turn_transition') {
      return false;
    }
    const now = Date.now();
    const fromPhase = this.phase;
    if (fromPhase === 'turn_active') {
      this._freezeActiveClock(now);
    }
    this.clearTimers();

    this.pausedFromPhase = fromPhase;
    this.pauseReason = reason;
    this.phase = 'paused';
    this.phaseEndsAt = null;
    this.teamEndsAt = null;

    if (shouldBroadcast) {
      this.broadcast({
        dwEvent: {
          type: 'paused',
          reason,
          at: now,
        },
      });
    }
    return true;
  }

  pauseGame(requesterId) {
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند بازی را متوقف کند.' };
    }
    if (this.phase !== 'turn_active' && this.phase !== 'turn_transition') {
      return { error: 'الان بازی در حال اجرا نیست که متوقف شود.' };
    }
    this._pauseInternal('host_paused', true);
    return { ok: true };
  }

  resumeGame(requesterId) {
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند بازی را ادامه دهد.' };
    }
    if (this.phase !== 'paused') {
      return { error: 'بازی در حالت توقف نیست.' };
    }

    const targetPhase = this.pausedFromPhase || 'turn_active';
    this.pausedFromPhase = null;
    this.pauseReason = null;

    if (!this._isSeatSurviving(this.activePlayerId)) {
      const survivors = this._getSurvivingTeams();
      if (survivors.length <= 1) {
        this._enterGameOver(survivors[0] || null);
        return { ok: true, gameOver: true };
      }
      this.activeSeatIndex = this._findNextSurvivingSeatIndex(this.activeSeatIndex);
      this.activePlayerId = this.seatOrder[this.activeSeatIndex] || null;
      this.wordElapsedBeforePauseMs = 0;
      this._enterTurnTransition();
      return { ok: true };
    }

    if (targetPhase === 'turn_transition') {
      this._enterTurnTransition();
    } else {
      this._enterTurnActive(true);
    }
    return { ok: true };
  }

  hostReplaceWord(requesterId) {
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند کلمه را تعویض کند.' };
    }
    if (this.phase !== 'paused') {
      return { error: 'تعویض کلمه توسط میزبان فقط در حالت توقف ممکن است.' };
    }

    this.currentWord = this._drawWord();
    this.wordElapsedBeforePauseMs = 0;
    this.wordResumedAt = null;
    this.pausedFromPhase = 'turn_active';

    this.broadcast({
      dwEvent: {
        type: 'word_replaced',
        at: Date.now(),
      },
    });
    return { ok: true };
  }

  skipActivePlayer(requesterId) {
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند نوبت بازیکن را رد کند.' };
    }
    if (this.phase !== 'paused' && this.phase !== 'turn_transition') {
      return { error: 'رد کردن نوبت بازیکن فقط در حالت توقف یا آماده‌باش ممکن است.' };
    }

    this.clearTimers();
    this.undoSnapshot = null;
    this.currentWord = null;
    this.wordElapsedBeforePauseMs = 0;
    this.wordResumedAt = null;
    this.pauseReason = null;
    this.pausedFromPhase = null;

    const nextIdx = this._findNextSurvivingSeatIndex(this.activeSeatIndex);
    this.activeSeatIndex = nextIdx;
    this.activePlayerId = this.seatOrder[nextIdx] || null;

    this._enterTurnTransition({
      type: 'player_skipped',
      nextPlayerId: this.activePlayerId,
      at: Date.now(),
    });
    return { ok: true, activePlayerId: this.activePlayerId };
  }

  // --- Phase 5: Elimination & Checkpoints ---
  _onTeamTimeExpired(fromFoul = false) {
    this.clearTimers();
    if (this.phase !== 'turn_active' && !fromFoul) return;

    const team = this._getTeamForPlayer(this.activePlayerId);
    if (!team) return;

    const now = Date.now();
    team.remainingMs = 0;
    team.eliminated = true;
    team.eliminatedAtRound = this.completedRounds + 1;
    this.eliminationSeq += 1;
    team.eliminatedOrder = this.eliminationSeq;
    this.lastEliminatedTeamId = team.id;

    this.currentWord = null;
    this.wordElapsedBeforePauseMs = 0;
    this.wordResumedAt = null;
    this.turnClockResumedAt = null;
    this.teamEndsAt = null;
    this.phaseEndsAt = null;
    this.undoSnapshot = null;

    const surviving = this._getSurvivingTeams();
    if (surviving.length <= 1) {
      this._enterGameOver(surviving[0] || null);
      return;
    }

    // Advance clockwise to next surviving player for resume after checkpoint
    const nextIdx = this._findNextSurvivingSeatIndex(this.activeSeatIndex);
    this.activeSeatIndex = nextIdx;
    this.activePlayerId = this.seatOrder[nextIdx] || null;
    this.turnsInRound = 0;

    this.phase = 'checkpoint';
    this.checkpointReason = 'team_eliminated';
    this.broadcast({
      dwEvent: {
        type: 'eliminated',
        teamId: team.id,
        fromFoul: Boolean(fromFoul),
        at: now,
      },
    });
  }

  continueCheckpoint(requesterId) {
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند بازی را از استراحت ادامه دهد.' };
    }
    if (this.phase !== 'checkpoint') {
      return { error: 'الان در مرحله استراحت نیستیم.' };
    }

    this.checkpointReason = null;
    this.lastEliminatedTeamId = null;
    // Ensure activePlayerId is surviving
    if (!this._isSeatSurviving(this.activePlayerId)) {
      this.activeSeatIndex = this._findFirstSurvivingSeatIndex();
      this.activePlayerId = this.seatOrder[this.activeSeatIndex] || null;
    }
    this._enterTurnTransition();
    return { ok: true };
  }

  // --- Phase 6: Game Over & Supabase Persistence ---
  _enterGameOver(winningTeam) {
    this.clearTimers();
    this.phase = 'game_over';
    this.winnerTeamId = winningTeam ? winningTeam.id : null;
    this.currentWord = null;
    this.teamEndsAt = null;
    this.phaseEndsAt = null;
    this.turnClockResumedAt = null;
    this.wordResumedAt = null;
    this.undoSnapshot = null;
    this.pauseReason = null;
    this.pausedFromPhase = null;
    this.checkpointReason = null;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    this._emitGameComplete();
    this.broadcast({
      dwEvent: {
        type: 'game_over',
        winnerTeamId: this.winnerTeamId,
        at: Date.now(),
      },
    });
  }

  _emitGameComplete() {
    if (this.gameCompletedEmitted) return;
    this.gameCompletedEmitted = true;
    if (!this.hooks || typeof this.hooks.onGameComplete !== 'function') return;

    const endedAt = Date.now();
    const startedAt = this.gameStartedAt || endedAt;
    const durationSeconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
    const allowWin = this.participantIds.length >= 2 && this.winnerTeamId !== null;
    const winningTeam = this.winnerTeamId !== null ? this.teams.get(this.winnerTeamId) : null;

    const participants = this.participantIds.map((pid) => {
      const rp = this.room.players.get(pid);
      const ps = this.playersState.get(pid);
      const username = this._getLatestUsername(pid, ps ? ps.username : 'guest');
      const team = ps ? this.teams.get(ps.teamId) : null;
      const playerStart = (rp && rp.joinedGameAt) || startedAt;
      const secondsPlayed = Math.max(0, Math.round((endedAt - playerStart) / 1000));
      const wordsGuessed = ps ? ps.wordsGuessed || 0 : 0;
      const won = Boolean(allowWin && team && team.id === this.winnerTeamId);

      return {
        playerId: pid,
        username,
        displayName: username,
        team: team ? team.nameFa : '',
        score: wordsGuessed,
        won,
        secondsPlayed,
        metrics: {
          teamName: team ? team.nameFa : '',
          remainingSec: team ? Math.round(team.remainingMs / 1000) : 0,
          wordsGuessed,
          eliminated: team ? Boolean(team.eliminated) : false,
        },
      };
    });

    try {
      this.hooks.onGameComplete({
        roomCode: this.room.code,
        gameType: 'dowr',
        mode: 'teams',
        startedAt,
        endedAt,
        durationSeconds,
        winnerSummary: {
          mode: 'teams',
          winningTeamId: this.winnerTeamId,
          winningTeamName: winningTeam ? winningTeam.nameFa : null,
          remainingSec: winningTeam ? Math.round(winningTeam.remainingMs / 1000) : 0,
          completedRounds: this.completedRounds,
          winnerNames: participants.filter((p) => p.won).map((p) => p.username),
        },
        participants,
      });
    } catch (_) {}
  }

  // --- Disconnect & Removal Resilience ---
  onPlayerDisconnected(playerId) {
    // Auto-pause immediately if activePlayerId disconnects during turn_active or turn_transition!
    if (
      (this.phase === 'turn_active' || this.phase === 'turn_transition') &&
      playerId === this.activePlayerId
    ) {
      // Room.disconnectPlayer / soft-leave broadcasts right after this hook
      this._pauseInternal('active_disconnected', false);
    }
  }

  onPlayerRemoved(removedId) {
    const ps = this.playersState.get(removedId);
    if (ps) ps.removed = true;

    if (this.phase === 'lobby' || this.phase === 'game_over') return;

    // If active player was hard-removed, pause safely so clock doesn't burn
    if (
      (this.phase === 'turn_active' || this.phase === 'turn_transition') &&
      removedId === this.activePlayerId
    ) {
      this._pauseInternal('active_disconnected', false);
    }

    // If a team now has zero non-removed members, mark it eliminated
    for (const team of this.teams.values()) {
      if (team.eliminated) continue;
      const aliveMembers = team.memberIds.filter((pid) => {
        const m = this.playersState.get(pid);
        return m && !m.removed;
      });
      if (aliveMembers.length === 0) {
        team.eliminated = true;
        team.remainingMs = 0;
        team.eliminatedAtRound = this.completedRounds + 1;
        this.eliminationSeq += 1;
        team.eliminatedOrder = this.eliminationSeq;
      }
    }

    const surviving = this._getSurvivingTeams();
    if (surviving.length <= 1 && this.phase !== 'circle_setup') {
      this._enterGameOver(surviving[0] || null);
    }
  }

  returnToLobby(requesterId) {
    if (requesterId !== this.room.hostId) return;
    this.clearTimers();
    this.phase = 'lobby';
    this.participantIds = [];
    this.playersState.clear();
    this.teams.clear();
    this.teamOrder = [];
    this.seatOrder = [];
    this.activeSeatIndex = 0;
    this.activePlayerId = null;
    this.wordSeq = 0;
    this.wordDeck = [];
    this.currentWord = null;
    this.phaseEndsAt = null;
    this.turnClockResumedAt = null;
    this.teamEndsAt = null;
    this.turnActiveStartedAt = 0;
    this.wordElapsedBeforePauseMs = 0;
    this.wordResumedAt = null;
    this.completedRounds = 0;
    this.turnsInRound = 0;
    this.eliminationSeq = 0;
    this.lastEliminatedTeamId = null;
    this.checkpointReason = null;
    this.pauseReason = null;
    this.pausedFromPhase = null;
    this.undoSnapshot = null;
    this.winnerTeamId = null;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }
    for (const p of this.room.getActivePlayers()) {
      p.waitingForNextRound = false;
    }
    this.broadcast();
  }

  // --- Per-Player Serialized View (STRICT PRIVACY!) ---
  getStateForPlayer(viewerId) {
    const now = Date.now();
    const isLobby = this.phase === 'lobby';
    const viewerIsParticipant = !isLobby && this.participantIds.includes(viewerId);
    const isActiveViewer =
      this.phase === 'turn_active' && viewerId === this.activePlayerId;

    // STRICT PRIVACY: ONLY activePlayerId receives currentWord during turn_active!
    // Hidden for teammates, opponents, AND hidden for EVERYONE during paused / turn_transition / checkpoint!
    const safeCurrentWord =
      isActiveViewer && this.currentWord
        ? {
            id: this.currentWord.id,
            word: this.currentWord.word,
            categoryName: this.currentWord.categoryName,
            categoryEmoji: this.currentWord.categoryEmoji,
          }
        : null;

    const activeTeam = this.activePlayerId ? this._getTeamForPlayer(this.activePlayerId) : null;
    const viewerPs = this.playersState.get(viewerId);
    const viewerTeamId = viewerPs ? viewerPs.teamId : null;

    const teamsList = this.teamOrder.map((tid) => {
      const t = this.teams.get(tid);
      let liveRemainingMs = t.remainingMs;
      if (
        this.phase === 'turn_active' &&
        activeTeam &&
        activeTeam.id === t.id &&
        this.turnClockResumedAt
      ) {
        liveRemainingMs = Math.max(0, t.remainingMs - Math.max(0, now - this.turnClockResumedAt));
      }
      return {
        id: t.id,
        nameFa: t.nameFa,
        emoji: t.emoji,
        color: t.color,
        memberIds: [...t.memberIds],
        members: t.memberIds.map((pid) => {
          const ps = this.playersState.get(pid);
          return {
            id: pid,
            username: this._getLatestUsername(pid, ps ? ps.username : 'guest'),
            connected: this._isPlayerConnected(pid),
            wordsGuessed: ps ? ps.wordsGuessed || 0 : 0,
            removed: Boolean(ps && ps.removed),
          };
        }),
        remainingMs: liveRemainingMs,
        initialMs: t.initialMs,
        eliminated: Boolean(t.eliminated),
        eliminatedAtRound: t.eliminatedAtRound,
        eliminatedOrder: t.eliminatedOrder,
        wordsGuessed: t.wordsGuessed,
        wordsSkipped: t.wordsSkipped,
        fouls: t.fouls,
      };
    });

    const seatOrderView = this.seatOrder.map((pid, idx) => {
      const ps = this.playersState.get(pid);
      const team = ps ? this.teams.get(ps.teamId) : null;
      return {
        seatIndex: idx,
        playerId: pid,
        username: this._getLatestUsername(pid, ps ? ps.username : 'guest'),
        teamId: team ? team.id : 0,
        teamNameFa: team ? team.nameFa : 'تیم ۱',
        teamEmoji: team ? team.emoji : '🔵',
        teamColor: team ? team.color : '#3b82f6',
        eliminated: Boolean(!team || team.eliminated || (ps && ps.removed)),
        connected: this._isPlayerConnected(pid),
        isActive: pid === this.activePlayerId,
        wordsGuessed: ps ? ps.wordsGuessed || 0 : 0,
      };
    });

    const snap = this.undoSnapshot;
    const undoAvailable = Boolean(
      snap &&
        snap.canUndo &&
        ['turn_transition', 'turn_active', 'paused', 'checkpoint'].includes(this.phase)
    );
    const isHost = viewerId === this.room.hostId;
    const isPrevPlayer = Boolean(snap && viewerId === snap.prevPlayerId);
    const withinPlayerWindow = Boolean(
      snap &&
        (this.phase === 'turn_transition' || now - snap.timestamp <= this.playerUndoWindowMs)
    );
    const viewerCanUndo = Boolean(
      undoAvailable && (isHost || (isPrevPlayer && withinPlayerWindow))
    );

    const wordElapsedMs = this._getCurrentWordElapsedMs(now);
    const skipAvailableAt =
      this.phase === 'turn_active' && this.wordResumedAt
        ? this.wordResumedAt + Math.max(0, this.skipLockMs - this.wordElapsedBeforePauseMs)
        : null;

    const categoryMeta = getCategoryMeta(this.categoryId);

    return {
      gameType: 'dowr',
      phase: this.phase,
      mode: 'teams',
      teamInitialSeconds: this.teamInitialSeconds,
      teamInitialMs: this.teamInitialMs,
      categoryId: this.categoryId,
      categoryName: categoryMeta.name,
      categoryEmoji: categoryMeta.emoji,
      teams: teamsList,
      seatOrder: seatOrderView,
      activeSeatIndex: this.activeSeatIndex,
      activePlayerId: this.activePlayerId,
      activePlayerUsername: this.activePlayerId
        ? this._getLatestUsername(this.activePlayerId, 'guest')
        : null,
      activePlayerConnected: this.activePlayerId
        ? this._isPlayerConnected(this.activePlayerId)
        : false,
      activeTeamId: activeTeam ? activeTeam.id : null,
      viewerIsParticipant,
      viewerTeamId,
      viewerIsActive: Boolean(this.activePlayerId && viewerId === this.activePlayerId),
      currentWord: safeCurrentWord,
      phaseEndsAt: this.phase === 'turn_transition' ? this.phaseEndsAt : null,
      teamEndsAt: this.phase === 'turn_active' ? this.teamEndsAt : null,
      skipLockMs: this.skipLockMs,
      wordElapsedBeforePauseMs: this.wordElapsedBeforePauseMs,
      wordResumedAt: this.phase === 'turn_active' ? this.wordResumedAt : null,
      wordElapsedMs,
      skipAvailableAt,
      canSkipNow: Boolean(isActiveViewer && wordElapsedMs >= this.skipGraceMs),
      completedRounds: this.completedRounds,
      turnsInRound: this.turnsInRound,
      survivingSeatCount: this._getSurvivingSeatIds().length,
      pauseReason: this.pauseReason,
      pausedFromPhase: this.pausedFromPhase,
      checkpointReason: this.checkpointReason,
      lastEliminatedTeamId: this.lastEliminatedTeamId,
      undoAvailable,
      viewerCanUndo,
      undoPrevPlayerId: undoAvailable ? snap.prevPlayerId : null,
      undoPrevPlayerUsername: undoAvailable
        ? this._getLatestUsername(snap.prevPlayerId, 'guest')
        : null,
      undoExpiresAt:
        undoAvailable && isPrevPlayer && !isHost
          ? snap.timestamp + this.playerUndoWindowMs
          : null,
      winnerTeamId: this.phase === 'game_over' ? this.winnerTeamId : null,
    };
  }
}

module.exports = {
  DowrGame,
  DOWR_TEAMS,
  buildCircleOrder,
  cryptoShuffle,
  MIN_PLAYERS,
  MAX_PLAYERS,
  TRANSITION_MS,
  SKIP_LOCK_MS,
  SKIP_GRACE_MS,
  GUESS_DEBOUNCE_MS,
  FOUL_PENALTY_MS,
  PLAYER_UNDO_WINDOW_MS,
};
