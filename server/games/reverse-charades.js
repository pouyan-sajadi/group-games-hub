'use strict';

const crypto = require('crypto');
const {
  getActionsForDifficulty,
  getDifficultyMeta,
} = require('../../data/charades-actions');

const MIN_PLAYERS = 4;
const MAX_PLAYERS = 16;
const ACTION_DEBOUNCE_MS = 500;
const SKIP_TURN_GUARD_MS = 1200;

const RC_TEAM_META = [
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

class ReverseCharadesGame {
  constructor(room, broadcastFn, hooks = {}) {
    this.room = room;
    this.broadcast = typeof broadcastFn === 'function' ? broadcastFn : () => {};
    this.hooks = hooks || {};

    // lobby | turn_ready | turn_active | turn_summary | game_over
    this.phase = 'lobby';
    this.mode = 'teams';
    this.gameStartedAt = null;
    this.gameCompletedEmitted = false;

    // Configurable timing guards (overrideable in unit tests if needed)
    this.actionDebounceMs = ACTION_DEBOUNCE_MS;
    this.skipGuardMs = SKIP_TURN_GUARD_MS;

    // Match settings snapshot
    this.turnDuration = 90; // 60 | 90 | 120
    this.rounds = 1; // 1 | 2
    this.difficultyId = 'mix'; // 'mix' | 'easy' | 'medium' | 'hard'
    this.maxPasses = 3; // 2 | 3 | -1 (unlimited)
    this.showWordToSpectators = true;

    // Participants & teams
    this.participantIds = [];
    this.playersState = new Map(); // playerId -> { id, username, teamId, score, wordsAsDirector, wordsAsActor, removed }
    this.teams = new Map(); // teamId (0..7) -> team object
    this.teamOrder = []; // sorted teamIds

    // Turn queue & progression
    this.turnQueue = []; // [{ roundNumber, halfCycle, teamId, directorId, actorId }]
    this.turnIndex = 0;
    this.phaseEnteredAt = Date.now();
    this.turnEndsAt = null;
    this.turnTimer = null;
    this.lastActionAt = 0;

    // Deck & turn log
    this.wordSeq = 0;
    this.wordDeck = [];
    this.usedWords = new Set();
    this.currentWord = null;
    this.passesUsed = 0;
    this.turnHistory = []; // [{ id, word, difficulty, difficultyName, difficultyEmoji, status: 'correct'|'pass'|'foul' }]
    this.allTurnsLog = [];
    this.winnerTeamIds = [];
    this.isTie = false;
  }

  clearTimers() {
    if (this.turnTimer) {
      clearTimeout(this.turnTimer);
      this.turnTimer = null;
    }
  }

  destroy() {
    this.clearTimers();
  }

  getCurrentTurn() {
    if (this.turnIndex < 0 || this.turnIndex >= this.turnQueue.length) return null;
    return this.turnQueue[this.turnIndex] || null;
  }

  getCurrentPlayerId() {
    const turn = this.getCurrentTurn();
    return turn ? turn.directorId : null;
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

  _drawWord() {
    if (this.wordDeck.length === 0) {
      const allPool = getActionsForDifficulty(this.difficultyId);
      let unused = allPool.filter((item) => !this.usedWords.has(item.word));
      if (unused.length === 0) {
        this.usedWords.clear();
        unused = allPool;
      }
      this.wordDeck = cryptoShuffle(unused);
    }

    const picked = this.wordDeck.pop() || {
      word: 'مسواک زدن',
      difficulty: 'easy',
      difficultyName: 'آسان',
      difficultyEmoji: '🟢',
      difficultyColor: '#10b981',
    };

    this.usedWords.add(picked.word);
    this.wordSeq += 1;
    return {
      id: `rc_${this.wordSeq}`,
      word: picked.word,
      difficulty: picked.difficulty,
      difficultyName: picked.difficultyName,
      difficultyEmoji: picked.difficultyEmoji,
      difficultyColor: picked.difficultyColor,
    };
  }

  // --- Start Game & Strict 2-Person Team Validation ---
  startGame() {
    this.clearTimers();
    const players = this.room.getActivePlayers();

    if (players.length < MIN_PLAYERS) {
      return {
        error: 'برای شروع عروسک‌گردان حداقل ۴ بازیکن (۲ تیم دونفره) لازم است.',
      };
    }
    if (players.length > MAX_PLAYERS) {
      return {
        error: `حداکثر ${MAX_PLAYERS} بازیکن می‌توانند در عروسک‌گردان شرکت کنند.`,
      };
    }

    // If any active player has no valid dwTeam (0..7), initialize teams first
    const hasUnassigned = players.some(
      (p) => !Number.isInteger(p.dwTeam) || p.dwTeam < 0 || p.dwTeam > 7
    );
    if (hasUnassigned) {
      if (typeof this.room._ensureDowrTeamsAssigned === 'function') {
        this.room._ensureDowrTeamsAssigned();
      } else {
        const pairCount = Math.min(8, Math.floor(players.length / 2));
        players.forEach((p, idx) => {
          if (!Number.isInteger(p.dwTeam) || p.dwTeam < 0 || p.dwTeam > 7) {
            p.dwTeam = idx < pairCount * 2 ? Math.floor(idx / 2) : 0;
          }
        });
      }
    }

    // Group active players by dwTeam (0..7)
    const buckets = new Map();
    for (const p of players) {
      const tid = p.dwTeam;
      if (!buckets.has(tid)) buckets.set(tid, []);
      buckets.get(tid).push(p);
    }

    const sortedTeamIds = Array.from(buckets.keys()).sort((a, b) => a - b);
    if (sortedTeamIds.length < 2) {
      return {
        error:
          'برای شروع عروسک‌گردان حداقل ۲ تیم دونفره لازم است! بازیکنان را در تیم‌های دونفره بچینید یا دکمه «🎲 چینش تصادفی زوج‌ها» را بزنید.',
      };
    }

    const soloTeamIds = sortedTeamIds.filter((tid) => buckets.get(tid).length < 2);
    if (soloTeamIds.length > 0) {
      const soloNames = soloTeamIds
        .map((tid) => {
          const meta = RC_TEAM_META[tid] || RC_TEAM_META[0];
          return `${meta.emoji} ${meta.nameFa}`;
        })
        .join('، ');
      return {
        error: `هر تیم در عروسک‌گردان باید حداقل ۲ نفر (کارگردان و بازیگر) داشته باشد! ${soloNames} فقط ۱ نفر دارد — هم‌تیمی اضافه کنید یا «🎲 چینش تصادفی زوج‌ها» را بزنید.`,
      };
    }

    // Snapshot validated settings
    const settings = this.room.settings || {};
    const rawDuration = Number(settings.rcTurnDuration);
    this.turnDuration = [60, 90, 120].includes(rawDuration) ? rawDuration : 90;

    const rawRounds = Number(settings.rcRounds);
    this.rounds = [1, 2].includes(rawRounds) ? rawRounds : 1;

    const rawDiff = typeof settings.rcDifficulty === 'string' ? settings.rcDifficulty.trim() : 'mix';
    this.difficultyId = ['mix', 'easy', 'medium', 'hard'].includes(rawDiff) ? rawDiff : 'mix';

    const rawPasses = Number(settings.rcMaxPasses);
    this.maxPasses = [2, 3, -1].includes(rawPasses) ? rawPasses : 3;

    this.showWordToSpectators =
      settings.rcShowWordToSpectators === undefined
        ? true
        : Boolean(settings.rcShowWordToSpectators);

    // Initialize match state
    this.gameStartedAt = Date.now();
    this.gameCompletedEmitted = false;
    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    this.participantIds = players.map((p) => p.id);
    this.playersState.clear();
    this.teams.clear();
    this.teamOrder = [];

    for (const tid of sortedTeamIds) {
      const meta = RC_TEAM_META[tid] || RC_TEAM_META[0];
      const members = buckets.get(tid);
      const memberIds = members.map((p) => p.id);

      for (const p of members) {
        p.waitingForNextRound = false;
        p.joinedGameAt = this.gameStartedAt;
        this.playersState.set(p.id, {
          id: p.id,
          username: p.username || p.name,
          teamId: tid,
          score: 0,
          wordsAsDirector: 0,
          wordsAsActor: 0,
          removed: false,
        });
      }

      this.teams.set(tid, {
        id: tid,
        nameFa: meta.nameFa,
        emoji: meta.emoji,
        color: meta.color,
        memberIds,
        score: 0,
        wordsGuessed: 0,
        passes: 0,
        fouls: 0,
        turnsPlayed: 0,
      });
      this.teamOrder.push(tid);
    }

    // Build interleaved turn queue:
    // Every round has 2 half-cycles so every team gets 2 turns per round (2 * rcRounds total).
    // For 2-person teams: half 1 = (m0 Director, m1 Actor), half 2 = (m1 Director, m0 Actor).
    // For 3+-person teams: cleanly rotates (members[slot % N], members[(slot + 1) % N]).
    this.turnQueue = [];
    for (let r = 0; r < this.rounds; r++) {
      for (let half = 0; half < 2; half++) {
        const teamSlot = r * 2 + half;
        for (const tid of this.teamOrder) {
          const team = this.teams.get(tid);
          const n = team.memberIds.length;
          const directorId = team.memberIds[teamSlot % n];
          const actorId = team.memberIds[(teamSlot + 1) % n];
          this.turnQueue.push({
            roundNumber: r + 1,
            halfCycle: half + 1,
            teamId: tid,
            directorId,
            actorId,
          });
        }
      }
    }

    // Shuffle fresh action deck
    this.wordSeq = 0;
    this.usedWords.clear();
    this.wordDeck = cryptoShuffle(getActionsForDifficulty(this.difficultyId));
    this.currentWord = null;
    this.passesUsed = 0;
    this.turnHistory = [];
    this.allTurnsLog = [];
    this.winnerTeamIds = [];
    this.isTie = false;
    this.turnIndex = 0;

    this._prepareTurn();
    return { ok: true };
  }

  _getAliveTeamMembers(teamId) {
    const t = this.teams.get(teamId);
    if (!t) return [];
    return t.memberIds.filter((pid) => {
      const m = this.playersState.get(pid);
      return m && !m.removed;
    });
  }

  _countPlayableTeams() {
    return this.teamOrder.filter((tid) => this._getAliveTeamMembers(tid).length >= 2).length;
  }

  _prepareTurn() {
    this.clearTimers();

    if (this.turnIndex >= this.turnQueue.length || this._countPlayableTeams() < 2) {
      this._enterGameOver();
      return;
    }

    const now = Date.now();
    this.phase = 'turn_ready';
    this.phaseEnteredAt = now;
    this.turnEndsAt = null;
    this.currentWord = null;
    this.passesUsed = 0;
    this.turnHistory = [];
    this.lastActionAt = 0;

    const turn = this.getCurrentTurn();
    this.broadcast({
      rcEvent: {
        type: 'turn_ready',
        turnIndex: this.turnIndex,
        teamId: turn ? turn.teamId : null,
        directorId: turn ? turn.directorId : null,
        actorId: turn ? turn.actorId : null,
        at: now,
      },
    });
  }

  // --- Phase: turn_ready -> turn_active ---
  startTurn(requesterId) {
    if (this.phase !== 'turn_ready') {
      return { error: 'الان مرحله آماده‌باش نوبت نیست.' };
    }
    const turn = this.getCurrentTurn();
    if (!turn) {
      return { error: 'نوبت فعالی در صف وجود ندارد.' };
    }
    if (requesterId !== turn.directorId) {
      return { error: 'فقط کارگردان این نوبت می‌تواند بازی را شروع کند.' };
    }

    this.clearTimers();
    const now = Date.now();
    this.phase = 'turn_active';
    this.phaseEnteredAt = now;
    this.turnEndsAt = now + this.turnDuration * 1000;
    this.lastActionAt = 0;
    this.passesUsed = 0;
    this.turnHistory = [];
    this.currentWord = this._drawWord();

    this.turnTimer = setTimeout(() => {
      this._finishTurn('time_up');
    }, this.turnDuration * 1000);

    this.broadcast({
      rcEvent: {
        type: 'turn_start',
        turnIndex: this.turnIndex,
        teamId: turn.teamId,
        directorId: turn.directorId,
        actorId: turn.actorId,
        at: now,
      },
    });
    return { ok: true };
  }

  // --- Phase: turn_active — Director marks Correct or Pass ---
  handleWordAction(requesterId, action) {
    if (this.phase !== 'turn_active') {
      return { error: 'الان نوبت فعالی در جریان نیست.' };
    }
    const turn = this.getCurrentTurn();
    if (!turn) {
      return { error: 'نوبت فعالی وجود ندارد.' };
    }
    if (requesterId !== turn.directorId) {
      return { error: 'فقط کارگردان این نوبت می‌تواند امتیاز یا رد کردن را ثبت کند.' };
    }
    if (action !== 'correct' && action !== 'pass') {
      return { error: 'عملیات نامعتبر است.' };
    }

    const now = Date.now();
    if (
      this.actionDebounceMs > 0 &&
      this.lastActionAt &&
      now - this.lastActionAt < this.actionDebounceMs
    ) {
      return { ok: true, debounced: true };
    }

    if (!this.currentWord) {
      return { error: 'حرکت فعالی برای ثبت وجود ندارد.' };
    }

    if (action === 'pass' && this.maxPasses !== -1 && this.passesUsed >= this.maxPasses) {
      return { error: 'سهمیه رد کردن در این نوبت تمام شده است!' };
    }

    this.lastActionAt = now;

    const team = this.teams.get(turn.teamId);
    const directorPs = this.playersState.get(turn.directorId);
    const actorPs = this.playersState.get(turn.actorId);

    this.turnHistory.push({
      id: this.currentWord.id,
      word: this.currentWord.word,
      difficulty: this.currentWord.difficulty,
      difficultyName: this.currentWord.difficultyName,
      difficultyEmoji: this.currentWord.difficultyEmoji,
      status: action,
    });

    if (action === 'correct') {
      if (team) {
        team.score += 1;
        team.wordsGuessed += 1;
      }
      if (directorPs) {
        directorPs.score += 1;
        directorPs.wordsAsDirector += 1;
      }
      if (actorPs) {
        actorPs.score += 1;
        actorPs.wordsAsActor += 1;
      }
    } else if (action === 'pass') {
      this.passesUsed += 1;
      if (team) {
        team.passes += 1;
      }
    }

    this.currentWord = this._drawWord();
    this.broadcast({
      rcEvent: {
        type: action,
        teamId: turn.teamId,
        by: requesterId,
        at: now,
      },
    });
    return { ok: true, action };
  }

  // --- Phase: turn_active — Director or Host reports Foul (0 pts, next word) ---
  reportFoul(requesterId) {
    if (this.phase !== 'turn_active') {
      return { error: 'ثبت خطا فقط در حین نوبت فعال ممکن است.' };
    }
    const turn = this.getCurrentTurn();
    if (!turn) {
      return { error: 'نوبت فعالی وجود ندارد.' };
    }
    if (requesterId !== turn.directorId && requesterId !== this.room.hostId) {
      return { error: 'فقط کارگردان نوبت یا میزبان می‌تواند خطا ثبت کند.' };
    }

    const now = Date.now();
    if (
      this.actionDebounceMs > 0 &&
      this.lastActionAt &&
      now - this.lastActionAt < this.actionDebounceMs
    ) {
      return { ok: true, debounced: true };
    }

    if (!this.currentWord) {
      return { error: 'حرکت فعالی برای ثبت خطا وجود ندارد.' };
    }

    this.lastActionAt = now;
    const team = this.teams.get(turn.teamId);
    if (team) {
      team.fouls += 1;
    }

    this.turnHistory.push({
      id: this.currentWord.id,
      word: this.currentWord.word,
      difficulty: this.currentWord.difficulty,
      difficultyName: this.currentWord.difficultyName,
      difficultyEmoji: this.currentWord.difficultyEmoji,
      status: 'foul',
    });

    this.currentWord = this._drawWord();
    this.broadcast({
      rcEvent: {
        type: 'foul',
        teamId: turn.teamId,
        by: requesterId,
        at: now,
      },
    });
    return { ok: true };
  }

  // --- Phase: turn_active -> turn_summary (early end) ---
  endTurnEarly(requesterId) {
    if (this.phase !== 'turn_active') {
      return { error: 'الان نوبت فعالی در جریان نیست.' };
    }
    const turn = this.getCurrentTurn();
    if (!turn) {
      return { error: 'نوبت فعالی وجود ندارد.' };
    }
    if (requesterId !== turn.directorId && requesterId !== this.room.hostId) {
      return { error: 'فقط کارگردان نوبت یا میزبان می‌تواند نوبت را تمام کند.' };
    }
    this._finishTurn('ended_early');
    return { ok: true };
  }

  _finishTurn(reason = 'time_up') {
    this.clearTimers();
    const now = Date.now();
    const turn = this.getCurrentTurn();
    const team = turn ? this.teams.get(turn.teamId) : null;

    if (team) {
      team.turnsPlayed += 1;
    }

    const correctCount = this.turnHistory.filter((h) => h.status === 'correct').length;
    const passedCount = this.turnHistory.filter((h) => h.status === 'pass').length;
    const foulCount = this.turnHistory.filter((h) => h.status === 'foul').length;

    if (turn) {
      this.allTurnsLog.push({
        turnIndex: this.turnIndex,
        roundNumber: turn.roundNumber,
        halfCycle: turn.halfCycle,
        teamId: turn.teamId,
        teamNameFa: team ? team.nameFa : 'تیم',
        teamEmoji: team ? team.emoji : '🎭',
        teamColor: team ? team.color : '#8b5cf6',
        directorId: turn.directorId,
        directorUsername: this._getLatestUsername(turn.directorId),
        actorId: turn.actorId,
        actorUsername: this._getLatestUsername(turn.actorId),
        correct: correctCount,
        passed: passedCount,
        fouls: foulCount,
        reason,
      });
    }

    this.phase = 'turn_summary';
    this.phaseEnteredAt = now;
    this.currentWord = null;
    this.turnEndsAt = null;

    this.broadcast({
      rcEvent: {
        type: reason === 'time_up' ? 'time_up' : 'turn_ended',
        turnIndex: this.turnIndex,
        teamId: turn ? turn.teamId : null,
        at: now,
      },
    });
  }

  // --- Phase: turn_summary — Director or Host corrects a word status ---
  toggleWordStatus(requesterId, index) {
    if (this.phase !== 'turn_summary') {
      return { error: 'اصلاح کلمات فقط در صفحه نتیجه نوبت امکان‌پذیر است.' };
    }
    const turn = this.getCurrentTurn();
    if (!turn) {
      return { error: 'نوبت فعالی وجود ندارد.' };
    }
    if (requesterId !== turn.directorId && requesterId !== this.room.hostId) {
      return { error: 'فقط کارگردان نوبت یا میزبان می‌تواند وضعیت کلمات را اصلاح کند.' };
    }

    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.turnHistory.length) {
      return { error: 'شماره کلمه نامعتبر است.' };
    }

    const item = this.turnHistory[idx];
    const prevStatus = item.status;
    let nextStatus = 'correct';
    if (prevStatus === 'correct') {
      nextStatus = 'pass';
    } else {
      // 'pass' -> 'correct' and 'foul' -> 'correct'
      nextStatus = 'correct';
    }
    item.status = nextStatus;

    const scoreDelta = nextStatus === 'correct' ? 1 : -1;
    const team = this.teams.get(turn.teamId);
    const directorPs = this.playersState.get(turn.directorId);
    const actorPs = this.playersState.get(turn.actorId);

    if (team) {
      team.score = Math.max(0, team.score + scoreDelta);
      team.wordsGuessed = Math.max(0, team.wordsGuessed + scoreDelta);
      if (prevStatus === 'pass' && nextStatus === 'correct') {
        team.passes = Math.max(0, team.passes - 1);
      } else if (prevStatus === 'correct' && nextStatus === 'pass') {
        team.passes += 1;
      } else if (prevStatus === 'foul' && nextStatus === 'correct') {
        team.fouls = Math.max(0, team.fouls - 1);
      }
    }

    if (directorPs) {
      directorPs.score = Math.max(0, directorPs.score + scoreDelta);
      directorPs.wordsAsDirector = Math.max(0, directorPs.wordsAsDirector + scoreDelta);
    }
    if (actorPs) {
      actorPs.score = Math.max(0, actorPs.score + scoreDelta);
      actorPs.wordsAsActor = Math.max(0, actorPs.wordsAsActor + scoreDelta);
    }

    const latestLog =
      this.allTurnsLog.length > 0 ? this.allTurnsLog[this.allTurnsLog.length - 1] : null;
    if (latestLog && latestLog.turnIndex === this.turnIndex) {
      latestLog.correct = this.turnHistory.filter((h) => h.status === 'correct').length;
      latestLog.passed = this.turnHistory.filter((h) => h.status === 'pass').length;
      latestLog.fouls = this.turnHistory.filter((h) => h.status === 'foul').length;
    }

    this.broadcast();
    return { ok: true, status: nextStatus };
  }

  // --- Phase: turn_summary -> next turn (STRICT guard against double-taps!) ---
  nextTurn(requesterId, expectedTurnIndex) {
    if (this.phase !== 'turn_summary') {
      return { ok: false, ignored: true };
    }
    const turn = this.getCurrentTurn();
    if (!turn) {
      return { ok: false, ignored: true };
    }
    if (requesterId !== turn.directorId && requesterId !== this.room.hostId) {
      return { error: 'فقط کارگردان این نوبت یا میزبان می‌تواند به نوبت بعدی برود.' };
    }
    if (
      expectedTurnIndex !== undefined &&
      expectedTurnIndex !== null &&
      Number(expectedTurnIndex) !== this.turnIndex
    ) {
      return { ok: false, ignored: true, stale: true };
    }

    this.turnIndex += 1;
    this._prepareTurn();
    return { ok: true };
  }

  // --- Phase: turn_ready -> skip turn (Host-only, 1200ms + expectedTurnIndex guard!) ---
  skipTurn(requesterId, expectedTurnIndex) {
    if (this.phase !== 'turn_ready') {
      return { ok: false, ignored: true };
    }
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند نوبت را رد کند.' };
    }
    if (Date.now() - (this.phaseEnteredAt || 0) < this.skipGuardMs) {
      return { ok: false, ignored: true, guarded: true };
    }
    if (
      expectedTurnIndex !== undefined &&
      expectedTurnIndex !== null &&
      Number(expectedTurnIndex) !== this.turnIndex
    ) {
      return { ok: false, ignored: true, stale: true };
    }

    this.turnIndex += 1;
    this._prepareTurn();
    return { ok: true };
  }

  // --- Game Over & Platform Completion Hook ---
  _enterGameOver() {
    this.clearTimers();
    const now = Date.now();
    this.phase = 'game_over';
    this.phaseEnteredAt = now;
    this.currentWord = null;
    this.turnEndsAt = null;
    this.turnHistory = [];

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    const teamsArr = this.teamOrder.map((tid) => this.teams.get(tid)).filter(Boolean);
    const maxScore = teamsArr.length > 0 ? Math.max(...teamsArr.map((t) => t.score || 0)) : 0;
    const topTeams = teamsArr.filter((t) => (t.score || 0) === maxScore);

    this.isTie = teamsArr.length < 2 || topTeams.length !== 1;
    this.winnerTeamIds = this.isTie ? [] : [topTeams[0].id];

    this._emitGameComplete();
    this.broadcast({
      rcEvent: {
        type: 'game_over',
        winnerTeamIds: [...this.winnerTeamIds],
        isTie: this.isTie,
        at: now,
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

    const teamsArr = this.teamOrder.map((tid) => this.teams.get(tid)).filter(Boolean);
    const winnerTeamId = !this.isTie && this.winnerTeamIds.length === 1 ? this.winnerTeamIds[0] : null;
    const winnerTeam = winnerTeamId !== null ? this.teams.get(winnerTeamId) : null;
    const allowWin = teamsArr.length >= 2 && winnerTeam !== null;

    const participants = this.participantIds.map((pid) => {
      const ps = this.playersState.get(pid);
      const rp = this.room.players.get(pid);
      const handle = this._getLatestUsername(pid, ps ? ps.username : 'guest');
      const teamId = ps ? ps.teamId : null;
      const teamObj = teamId !== null ? this.teams.get(teamId) : null;
      const playerStart = (rp && rp.joinedGameAt) || startedAt;
      const secondsPlayed = Math.max(0, Math.round((endedAt - playerStart) / 1000));

      return {
        playerId: pid,
        username: handle,
        displayName: handle,
        team: teamObj ? teamObj.nameFa : null,
        teamId,
        score: ps ? ps.score || 0 : 0,
        won: Boolean(allowWin && teamId === winnerTeamId),
        secondsPlayed,
        metrics: {
          teamScore: teamObj ? teamObj.score || 0 : 0,
          wordsAsDirector: ps ? ps.wordsAsDirector || 0 : 0,
          wordsAsActor: ps ? ps.wordsAsActor || 0 : 0,
          teamFouls: teamObj ? teamObj.fouls || 0 : 0,
        },
      };
    });

    const winnerSummary = {
      mode: 'teams',
      isTie: this.isTie,
      winnerTeamId,
      winnerTeamName: winnerTeam ? winnerTeam.nameFa : null,
      winnerTeamEmoji: winnerTeam ? winnerTeam.emoji : null,
      teamScores: teamsArr.map((t) => ({
        teamId: t.id,
        nameFa: t.nameFa,
        emoji: t.emoji,
        score: t.score,
      })),
    };

    try {
      this.hooks.onGameComplete({
        roomCode: this.room.code,
        gameType: 'reverse-charades',
        mode: 'teams',
        startedAt,
        endedAt,
        durationSeconds,
        winnerSummary,
        participants,
      });
    } catch (_) {}
  }

  // --- Disconnect & Removal Resilience ---
  onPlayerDisconnected(_playerId) {
    // Room broadcasts updated connection state immediately after this hook.
  }

  onPlayerRemoved(removedId) {
    const ps = this.playersState.get(removedId);
    if (ps) ps.removed = true;

    if (this.phase === 'lobby' || this.phase === 'game_over') return;

    const currentTurn = this.getCurrentTurn();
    const removedInCurrentTurn = Boolean(
      currentTurn && (currentTurn.directorId === removedId || currentTurn.actorId === removedId)
    );

    // Repair or drop future turns (strictly after current turnIndex if currently in summary/active,
    // or starting from turnIndex if in turn_ready)
    const startRepairIdx = this.phase === 'turn_ready' ? this.turnIndex : this.turnIndex + 1;
    const prefix = this.turnQueue.slice(0, startRepairIdx);
    const repairedFuture = [];
    const perTeamSlot = new Map();

    for (let i = startRepairIdx; i < this.turnQueue.length; i++) {
      const t = this.turnQueue[i];
      const alive = this._getAliveTeamMembers(t.teamId);
      if (alive.length < 2) {
        // Team no longer has 2 players to form Director + Actor
        continue;
      }
      if (t.directorId !== removedId && t.actorId !== removedId) {
        repairedFuture.push(t);
      } else {
        const slot = perTeamSlot.get(t.teamId) || 0;
        perTeamSlot.set(t.teamId, slot + 1);
        repairedFuture.push({
          ...t,
          directorId: alive[slot % alive.length],
          actorId: alive[(slot + 1) % alive.length],
        });
      }
    }

    this.turnQueue = [...prefix, ...repairedFuture];

    const playableTeamsCount = this._countPlayableTeams();

    if (removedInCurrentTurn) {
      if (this.phase === 'turn_active') {
        this._finishTurn('player_removed');
        return;
      }
      if (this.phase === 'turn_ready') {
        if (playableTeamsCount < 2 || this.turnIndex >= this.turnQueue.length) {
          this._enterGameOver();
          return;
        }
        this._prepareTurn();
        return;
      }
    }

    if (playableTeamsCount < 2 && this.phase === 'turn_ready') {
      this._enterGameOver();
      return;
    }

    this.broadcast();
  }

  returnToLobby(requesterId) {
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند بازی را به لابی برگرداند.' };
    }
    this.clearTimers();
    this.phase = 'lobby';
    this.phaseEnteredAt = Date.now();
    this.participantIds = [];
    this.playersState.clear();
    this.teams.clear();
    this.teamOrder = [];
    this.turnQueue = [];
    this.turnIndex = 0;
    this.turnEndsAt = null;
    this.lastActionAt = 0;
    this.wordSeq = 0;
    this.wordDeck = [];
    this.usedWords.clear();
    this.currentWord = null;
    this.passesUsed = 0;
    this.turnHistory = [];
    this.allTurnsLog = [];
    this.winnerTeamIds = [];
    this.isTie = false;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }
    for (const p of this.room.getActivePlayers()) {
      p.waitingForNextRound = false;
    }
    this.broadcast();
    return { ok: true };
  }

  // --- Per-Player Serialized View (STRICT PRIVACY!) ---
  getStateForPlayer(viewerId) {
    const turn = this.getCurrentTurn();
    const activeTeam = turn ? this.teams.get(turn.teamId) : null;

    const viewerPs = this.playersState.get(viewerId);
    const viewerTeamId = viewerPs ? viewerPs.teamId : null;
    const isDirector = Boolean(turn && viewerId === turn.directorId);
    const isActor = Boolean(turn && viewerId === turn.actorId);
    const isOnActiveTeam = Boolean(
      turn && viewerTeamId !== null && viewerTeamId === turn.teamId
    );
    const isSpectator = Boolean(turn && !isDirector && !isActor && !isOnActiveTeam);

    // STRICT PRIVACY:
    // - actorId NEVER receives currentWord!
    // - Any 3rd teammate on the active team also NEVER receives currentWord!
    // - ONLY directorId OR spectators on OTHER teams (when showWordToSpectators is true) receive currentWord during turn_active!
    const canSeeWord =
      this.phase === 'turn_active' &&
      Boolean(this.currentWord) &&
      (isDirector || (this.showWordToSpectators && isSpectator));

    const safeCurrentWord = canSeeWord
      ? {
          id: this.currentWord.id,
          word: this.currentWord.word,
          difficulty: this.currentWord.difficulty,
          difficultyName: this.currentWord.difficultyName,
          difficultyEmoji: this.currentWord.difficultyEmoji,
          difficultyColor: this.currentWord.difficultyColor,
        }
      : null;

    const teamsList = this.teamOrder.map((tid) => {
      const t = this.teams.get(tid);
      return {
        id: t.id,
        nameFa: t.nameFa,
        emoji: t.emoji,
        color: t.color,
        score: t.score,
        wordsGuessed: t.wordsGuessed,
        passes: t.passes,
        fouls: t.fouls,
        turnsPlayed: t.turnsPlayed,
        memberIds: [...t.memberIds],
        members: t.memberIds.map((pid) => {
          const ps = this.playersState.get(pid);
          return {
            id: pid,
            username: this._getLatestUsername(pid, ps ? ps.username : 'guest'),
            connected: this._isPlayerConnected(pid),
            score: ps ? ps.score || 0 : 0,
            wordsAsDirector: ps ? ps.wordsAsDirector || 0 : 0,
            wordsAsActor: ps ? ps.wordsAsActor || 0 : 0,
            removed: Boolean(ps && ps.removed),
          };
        }),
      };
    });

    const passesRemaining =
      this.maxPasses === -1 ? -1 : Math.max(0, this.maxPasses - this.passesUsed);
    const canPassNow = this.maxPasses === -1 || this.passesUsed < this.maxPasses;

    const turnCorrectCount = this.turnHistory.filter((h) => h.status === 'correct').length;
    const turnPassCount = this.turnHistory.filter((h) => h.status === 'pass').length;
    const turnFoulCount = this.turnHistory.filter((h) => h.status === 'foul').length;

    const difficultyMeta = getDifficultyMeta(this.difficultyId);

    return {
      gameType: 'reverse-charades',
      phase: this.phase,
      mode: 'teams',
      turnDuration: this.turnDuration,
      rounds: this.rounds,
      difficultyId: this.difficultyId,
      difficultyMeta,
      maxPasses: this.maxPasses,
      passesUsed: this.passesUsed,
      passesRemaining,
      canPassNow,
      showWordToSpectators: this.showWordToSpectators,
      turnIndex: this.turnIndex,
      totalTurns: this.turnQueue.length,
      currentRound: turn ? turn.roundNumber : this.rounds,
      activeTeamId: activeTeam ? activeTeam.id : null,
      activeTeam: activeTeam
        ? {
            id: activeTeam.id,
            nameFa: activeTeam.nameFa,
            emoji: activeTeam.emoji,
            color: activeTeam.color,
            score: activeTeam.score,
          }
        : null,
      directorId: turn ? turn.directorId : null,
      directorUsername: turn ? this._getLatestUsername(turn.directorId) : null,
      directorConnected: turn ? this._isPlayerConnected(turn.directorId) : false,
      actorId: turn ? turn.actorId : null,
      actorUsername: turn ? this._getLatestUsername(turn.actorId) : null,
      actorConnected: turn ? this._isPlayerConnected(turn.actorId) : false,
      viewerTeamId,
      viewerRole: isDirector
        ? 'director'
        : isActor
        ? 'actor'
        : isOnActiveTeam
        ? 'teammate'
        : 'spectator',
      viewerIsDirector: isDirector,
      viewerIsActor: isActor,
      viewerIsParticipant: this.participantIds.includes(viewerId),
      turnEndsAt: this.phase === 'turn_active' ? this.turnEndsAt : null,
      phaseEnteredAt: this.phaseEnteredAt,
      currentWord: safeCurrentWord,
      turnHistory: this.turnHistory,
      turnCorrectCount,
      turnPassCount,
      turnFoulCount,
      teams: teamsList,
      allTurnsLog: this.allTurnsLog,
      winnerTeamIds: this.phase === 'game_over' ? [...this.winnerTeamIds] : [],
      isTie: this.phase === 'game_over' ? this.isTie : false,
    };
  }
}

module.exports = {
  ReverseCharadesGame,
  RC_TEAM_META,
  cryptoShuffle,
  MIN_PLAYERS,
  MAX_PLAYERS,
  ACTION_DEBOUNCE_MS,
  SKIP_TURN_GUARD_MS,
};
