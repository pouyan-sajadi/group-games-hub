const crypto = require('crypto');

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 16;
const MAX_WORD_LENGTH = 60;
const ACTION_DEBOUNCE_MS = 300;

const ROUND_META = {
  1: {
    round: 1,
    emoji: '🗣️',
    titleFa: 'دور ۱ از ۳ — توضیح آزاد',
    shortTitleFa: 'توضیح آزاد',
    ruleFa: 'هر چقدر می‌خوای توضیح بده، فقط خود کلمه یا بخشی ازش رو نگو!',
  },
  2: {
    round: 2,
    emoji: '☝️',
    titleFa: 'دور ۲ از ۳ — فقط ۱ کلمه!',
    shortTitleFa: 'فقط ۱ کلمه',
    ruleFa: 'برای هر کلمه فقط اجازه داری یک تک‌کلمه بگی — نه بیشتر!',
  },
  3: {
    round: 3,
    emoji: '🎭',
    titleFa: 'دور ۳ از ۳ — پانتومیم!',
    shortTitleFa: 'پانتومیم',
    ruleFa: 'کاملاً بی‌صدا! فقط با حرکت و ادا نشون بده!',
  },
};

function cryptoShuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

class FishbowlGame {
  constructor(room, broadcastFn, hooks = {}) {
    this.room = room;
    this.broadcast = broadcastFn;
    this.hooks = hooks || {};

    // lobby | word_submission | turn_ready | turn_active | turn_summary | game_over
    this.phase = 'lobby';
    this.mode = 'teams';
    this.gameStartedAt = null;
    this.gameCompletedEmitted = false;

    // Match settings snapshot
    this.wordsPerPlayer = 3;
    this.turnDuration = 60;
    this.allowPass = true;
    this.actionDebounceMs = ACTION_DEBOUNCE_MS;

    // Leftover-time carry-over state (when emptying bowl with >= 3s left in Round 1 or 2)
    this.carryOverSeconds = 0;
    this.carryOverPlayerId = null;
    this.nextTurnDurationSec = this.turnDuration;
    this.activeTurnDurationSec = this.turnDuration;
    this.isCarryOverTurn = false;

    // Participants & team rotation
    this.participantIds = [];
    this.playersState = new Map(); // playerId -> { id, username, team, removed }
    this.blueOrder = [];
    this.redOrder = [];
    this.blueCursor = 0;
    this.redCursor = 0;

    // Bowl & word submission state (duplicates EXPLICITLY allowed!)
    this.slipSeq = 0;
    this.allWords = []; // [{ id, text, authorId }]
    this.submittedPlayerIds = new Set();
    this.wordsSubmittedByPlayer = {}; // playerId -> number
    this.bowlDeck = []; // [{ id, text, authorId }]

    // Round & Turn state
    this.roundNumber = 1; // 1 | 2 | 3
    this.activeTeam = 'blue'; // 'blue' | 'red'
    this.activePlayerId = null;
    this.currentWord = null; // { id, text, authorId } | null
    this.turnHistory = []; // [{ id, text, status: 'correct' | 'pass' }] (passes NEVER leaked!)
    this.turnGuessedSlips = new Map(); // wordId -> slip (for undo in turn_summary)
    this.turnEndedByEmptyBowl = false;
    this.turnEndsAt = null;
    this.turnTimer = null;
    this.lastActionAt = 0;

    // Scores
    this.scores = {
      teams: { blue: 0, red: 0 },
      roundTeams: {
        1: { blue: 0, red: 0 },
        2: { blue: 0, red: 0 },
        3: { blue: 0, red: 0 },
      },
      players: {},
    };

    // Game Over summary
    this.winnerTeam = null; // 'blue' | 'red' | 'tie'
  }

  clearTimers() {
    if (this.turnTimer) {
      clearTimeout(this.turnTimer);
      this.turnTimer = null;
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

  _getLatestUsername(playerId, fallback) {
    const rp = this.room.players.get(playerId);
    if (rp && (rp.username || rp.name)) return rp.username || rp.name;
    const ps = this.playersState.get(playerId);
    if (ps && ps.username) return ps.username;
    return fallback || 'guest';
  }

  _getPlayerTeam(playerId) {
    const rp = this.room.players.get(playerId);
    if (rp && (rp.team === 'blue' || rp.team === 'red')) return rp.team;
    const ps = this.playersState.get(playerId);
    if (ps && (ps.team === 'blue' || ps.team === 'red')) return ps.team;
    return 'blue';
  }

  _haveAllConnectedSubmitted() {
    const connected = this.participantIds.filter((id) => this._isPlayerConnected(id));
    if (connected.length === 0) return false;
    return connected.every((id) => this.submittedPlayerIds.has(id));
  }

  _pickNextFromTeam(team) {
    const order = team === 'blue' ? this.blueOrder : this.redOrder;
    if (!order || order.length === 0) return null;

    const startCursor = team === 'blue' ? this.blueCursor : this.redCursor;
    const len = order.length;

    // Prefer next connected player in that team's rotation
    for (let offset = 0; offset < len; offset++) {
      const idx = (startCursor + offset) % len;
      const pid = order[idx];
      if (this._isPlayerConnected(pid)) {
        const nextCursor = (idx + 1) % len;
        if (team === 'blue') this.blueCursor = nextCursor;
        else this.redCursor = nextCursor;
        return pid;
      }
    }

    // Fallback if entire team is offline: advance cursor anyway so Host can skip/manage
    const idx = startCursor % len;
    const pid = order[idx];
    const nextCursor = (idx + 1) % len;
    if (team === 'blue') this.blueCursor = nextCursor;
    else this.redCursor = nextCursor;
    return pid;
  }

  _teamHasConnected(team) {
    const order = team === 'blue' ? this.blueOrder : this.redOrder;
    return order.some((pid) => this._isPlayerConnected(pid));
  }

  _selectFirstTurn() {
    if (this._teamHasConnected('blue') || (this.blueOrder.length > 0 && !this._teamHasConnected('red'))) {
      this.activeTeam = 'blue';
      this.activePlayerId = this._pickNextFromTeam('blue');
    } else if (this.redOrder.length > 0) {
      this.activeTeam = 'red';
      this.activePlayerId = this._pickNextFromTeam('red');
    } else if (this.blueOrder.length > 0) {
      this.activeTeam = 'blue';
      this.activePlayerId = this._pickNextFromTeam('blue');
    } else {
      this.activeTeam = 'blue';
      this.activePlayerId = null;
    }
  }

  _advanceToNextTurn() {
    this.nextTurnDurationSec = this.turnDuration;
    this.isCarryOverTurn = false;
    const otherTeam = this.activeTeam === 'blue' ? 'red' : 'blue';

    if (this._teamHasConnected(otherTeam)) {
      this.activeTeam = otherTeam;
      this.activePlayerId = this._pickNextFromTeam(otherTeam);
      return;
    }
    if (this._teamHasConnected(this.activeTeam)) {
      this.activePlayerId = this._pickNextFromTeam(this.activeTeam);
      return;
    }
    const otherOrder = otherTeam === 'blue' ? this.blueOrder : this.redOrder;
    if (otherOrder.length > 0) {
      this.activeTeam = otherTeam;
      this.activePlayerId = this._pickNextFromTeam(otherTeam);
      return;
    }
    this.activePlayerId = this._pickNextFromTeam(this.activeTeam);
  }

  // --- Phase 0 -> 1: startGame() ---
  startGame() {
    this.clearTimers();
    const players = this.room.getActivePlayers();
    if (players.length === 0) {
      return { error: 'هیچ بازیکنی در اتاق نیست.' };
    }
    if (players.length > MAX_PLAYERS) {
      return { error: `حداکثر ${MAX_PLAYERS} بازیکن می‌توانند در تنگ ماهی شرکت کنند.` };
    }

    // Ensure both teams have players when 2+ players are in the room
    if (players.length >= 2) {
      const blues = players.filter((p) => p.team === 'blue');
      const reds = players.filter((p) => p.team === 'red');
      if (blues.length === 0 || reds.length === 0) {
        this.room.balanceTeams();
      }
    }

    const settings = this.room.settings || {};
    this.wordsPerPlayer = [2, 3, 4, 5].includes(Number(settings.fbWordsPerPlayer))
      ? Number(settings.fbWordsPerPlayer)
      : 3;
    this.turnDuration = [45, 60, 90].includes(Number(settings.fbTurnDuration))
      ? Number(settings.fbTurnDuration)
      : 60;
    this.allowPass = typeof settings.fbAllowPass === 'boolean' ? settings.fbAllowPass : true;

    this.gameStartedAt = Date.now();
    this.gameCompletedEmitted = false;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    this.participantIds = players.map((p) => p.id);
    this.playersState.clear();
    this.wordsSubmittedByPlayer = {};
    this.scores = {
      teams: { blue: 0, red: 0 },
      roundTeams: {
        1: { blue: 0, red: 0 },
        2: { blue: 0, red: 0 },
        3: { blue: 0, red: 0 },
      },
      players: {},
    };

    const blueIds = [];
    const redIds = [];
    for (const p of players) {
      const team = p.team === 'red' ? 'red' : 'blue';
      p.team = team;
      p.waitingForNextRound = false;
      p.joinedGameAt = this.gameStartedAt;
      this.playersState.set(p.id, {
        id: p.id,
        username: p.username || p.name,
        team,
        removed: false,
      });
      this.scores.players[p.id] = 0;
      this.wordsSubmittedByPlayer[p.id] = 0;
      if (team === 'blue') blueIds.push(p.id);
      else redIds.push(p.id);
    }

    this.blueOrder = cryptoShuffle(blueIds);
    this.redOrder = cryptoShuffle(redIds);
    this.blueCursor = 0;
    this.redCursor = 0;

    this.slipSeq = 0;
    this.allWords = [];
    this.submittedPlayerIds = new Set();
    this.bowlDeck = [];

    this.roundNumber = 1;
    this.activeTeam = 'blue';
    this.activePlayerId = null;
    this.currentWord = null;
    this.turnHistory = [];
    this.turnGuessedSlips = new Map();
    this.turnEndedByEmptyBowl = false;
    this.turnEndsAt = null;
    this.lastActionAt = 0;
    this.winnerTeam = null;
    this.carryOverSeconds = 0;
    this.carryOverPlayerId = null;
    this.nextTurnDurationSec = this.turnDuration;
    this.activeTurnDurationSec = this.turnDuration;
    this.isCarryOverTurn = false;

    this.phase = 'word_submission';
    this.broadcast();
    return { ok: true };
  }

  // --- Phase 1: word_submission ---
  submitWords(playerId, words) {
    if (this.phase !== 'word_submission') {
      return { error: 'الان مرحله نوشتن کلمه‌ها نیست.' };
    }
    if (!this.participantIds.includes(playerId)) {
      return { error: 'شما در این دست تماشاچی هستید.' };
    }
    if (this.submittedPlayerIds.has(playerId)) {
      return { error: 'کلمه‌هایت قبلاً داخل تنگ ماهی ثبت شده است!' };
    }
    if (!Array.isArray(words) || words.length !== this.wordsPerPlayer) {
      return {
        error: `باید دقیقاً ${this.wordsPerPlayer} کلمه وارد کنی.`,
      };
    }

    const cleaned = [];
    for (let i = 0; i < words.length; i++) {
      const raw = typeof words[i] === 'string' ? words[i] : '';
      const trimmed = raw.trim();
      if (!trimmed) {
        return { error: 'همه کادرها را پر کن — کلمه خالی قابل ثبت نیست!' };
      }
      if (trimmed.length > MAX_WORD_LENGTH) {
        return { error: `هر کلمه حداکثر ${MAX_WORD_LENGTH} کاراکتر می‌تواند باشد.` };
      }
      cleaned.push(trimmed);
    }

    // DUPLICATES ARE EXPLICITLY ALLOWED: every word gets its own unique slip id!
    for (const text of cleaned) {
      this.slipSeq += 1;
      this.allWords.push({
        id: `w_${this.slipSeq}`,
        text,
        authorId: playerId,
      });
    }

    this.submittedPlayerIds.add(playerId);
    this.wordsSubmittedByPlayer[playerId] =
      (this.wordsSubmittedByPlayer[playerId] || 0) + cleaned.length;

    if (this._haveAllConnectedSubmitted() && this.allWords.length >= 1) {
      this._startRound1FromBowl();
      return { ok: true, advanced: true };
    }

    this.broadcast();
    return { ok: true, advanced: false };
  }

  forceStartBowl(requesterId) {
    if (this.phase !== 'word_submission') {
      return { error: 'الان مرحله نوشتن کلمه‌ها نیست.' };
    }
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند دور اول را دستی شروع کند.' };
    }
    if (this.allWords.length < 1) {
      return { error: 'حداقل ۱ کلمه باید در تنگ ماهی باشد تا بازی شروع شود!' };
    }

    this._startRound1FromBowl();
    return { ok: true };
  }

  _startRound1FromBowl() {
    this.clearTimers();
    this.roundNumber = 1;
    this.bowlDeck = cryptoShuffle(this.allWords.map((w) => ({ ...w })));
    this.carryOverSeconds = 0;
    this.carryOverPlayerId = null;
    this.nextTurnDurationSec = this.turnDuration;
    this.activeTurnDurationSec = this.turnDuration;
    this.isCarryOverTurn = false;
    this._selectFirstTurn();
    this.currentWord = null;
    this.turnHistory = [];
    this.turnGuessedSlips.clear();
    this.turnEndedByEmptyBowl = false;
    this.turnEndsAt = null;
    this.phase = 'turn_ready';
    this.broadcast();
  }

  // --- Phase 2: turn_ready ---
  startTurn(requesterId) {
    if (this.phase !== 'turn_ready') {
      return { error: 'الان نوبت آماده شروع نیست.' };
    }
    const isActivePlayer = requesterId === this.activePlayerId;
    if (!isActivePlayer) {
      return { error: 'الان فقط بازیکن نوبت فعلی می‌تواند نوبت را شروع کند. اگر آفلاین است، میزبان می‌تواند نوبتش را رد کند.' };
    }

    if (this.bowlDeck.length === 0) {
      if (this.roundNumber < 3) {
        this.roundNumber += 1;
        this.bowlDeck = cryptoShuffle(this.allWords.map((w) => ({ ...w })));
      } else {
        this._enterGameOver();
        return { ok: true, gameOver: true };
      }
    }

    this.clearTimers();
    this.currentWord = this.bowlDeck.pop();
    this.turnHistory = [];
    this.turnGuessedSlips.clear();
    this.turnEndedByEmptyBowl = false;
    this.lastActionAt = 0;

    const durSec = this.nextTurnDurationSec || this.turnDuration;
    this.activeTurnDurationSec = durSec;
    const durationMs = durSec * 1000;
    this.turnEndsAt = Date.now() + durationMs;
    this.phase = 'turn_active';

    this.turnTimer = setTimeout(() => {
      this._finishTurn(false);
    }, durationMs);

    this.broadcast({ fbEvent: { type: 'turn_start', at: Date.now() } });
    return { ok: true, durationSec: durSec };
  }

  skipTurn(requesterId) {
    if (this.phase !== 'turn_ready') {
      return { error: 'رد کردن نفر فقط قبل از شروع نوبت ممکن است.' };
    }
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند نوبت یک بازیکن را رد کند.' };
    }

    this.carryOverSeconds = 0;
    this.carryOverPlayerId = null;
    this._advanceToNextTurn();
    this.broadcast();
    return { ok: true, activePlayerId: this.activePlayerId, activeTeam: this.activeTeam };
  }

  // --- Phase 3: turn_active ---
  handleWordAction(playerId, action) {
    if (this.phase !== 'turn_active') {
      return { error: 'الان نوبت فعالی در جریان نیست.' };
    }
    if (playerId !== this.activePlayerId) {
      return { error: 'فقط بازیکن فعال این نوبت می‌تواند کلمات را ثبت کند.' };
    }
    if (action !== 'correct' && action !== 'pass') {
      return { error: 'عملیات نامعتبر است.' };
    }
    if (!this.currentWord) {
      return { error: 'کلمه‌ای برای ثبت وجود ندارد.' };
    }

    const now = Date.now();
    if (this.actionDebounceMs > 0 && now - this.lastActionAt < this.actionDebounceMs) {
      return { ok: true, debounced: true };
    }

    if (action === 'correct') {
      this.lastActionAt = now;
      const slip = this.currentWord;
      this.currentWord = null;

      this.scores.teams[this.activeTeam] = (this.scores.teams[this.activeTeam] || 0) + 1;
      this.scores.roundTeams[this.roundNumber][this.activeTeam] =
        (this.scores.roundTeams[this.roundNumber][this.activeTeam] || 0) + 1;
      this.scores.players[this.activePlayerId] =
        (this.scores.players[this.activePlayerId] || 0) + 1;

      this.turnHistory.push({
        id: slip.id,
        text: slip.text,
        status: 'correct',
      });
      this.turnGuessedSlips.set(slip.id, slip);

      if (this.bowlDeck.length === 0) {
        this._finishTurn(true);
        return { ok: true, bowlEmpty: true };
      }

      this.currentWord = this.bowlDeck.pop();
      this.broadcast({ fbEvent: { type: 'correct', at: now } });
      return { ok: true };
    }

    // action === 'pass'
    if (!this.allowPass) {
      return { error: 'رد کردن کلمه در تنظیمات این بازی غیرفعال است!' };
    }
    if (this.bowlDeck.length < 1) {
      return { error: 'آخرین کلمه تنگه و قابل رد کردن نیست!' };
    }

    this.lastActionAt = now;
    const passedSlip = this.currentWord;
    // Logged internally ONLY — never exposed in getStateForPlayer!
    this.turnHistory.push({
      id: passedSlip.id,
      text: passedSlip.text,
      status: 'pass',
    });

    // Pop a guaranteed different word first, then return passedSlip to a random index in bowlDeck
    const nextSlip = this.bowlDeck.pop();
    const insertIdx = crypto.randomInt(this.bowlDeck.length + 1);
    this.bowlDeck.splice(insertIdx, 0, passedSlip);
    this.currentWord = nextSlip;

    this.broadcast({ fbEvent: { type: 'pass', at: now } });
    return { ok: true };
  }

  endTurnEarly(requesterId) {
    if (this.phase !== 'turn_active') {
      return { error: 'الان نوبت فعالی در جریان نیست.' };
    }
    if (requesterId !== this.room.hostId && requesterId !== this.activePlayerId) {
      return { error: 'فقط میزبان یا بازیکن فعال می‌تواند نوبت را تمام کند.' };
    }
    this._finishTurn(false);
    return { ok: true };
  }

  _finishTurn(emptiedBowl = false) {
    this.clearTimers();
    if (this.phase !== 'turn_active') return;

    // Return unguessed currentWord back into bowlDeck at a random index and reshuffle
    if (this.currentWord) {
      const insertIdx = crypto.randomInt(this.bowlDeck.length + 1);
      this.bowlDeck.splice(insertIdx, 0, this.currentWord);
      this.bowlDeck = cryptoShuffle(this.bowlDeck);
      this.currentWord = null;
    }

    const bowlIsEmpty = Boolean(emptiedBowl && this.bowlDeck.length === 0);

    // Classic Fishbowl Leftover-Time Carry-Over (>= 3s left on Round 1 or 2 bowl empty)
    this.carryOverSeconds = 0;
    this.carryOverPlayerId = null;
    if (bowlIsEmpty && this.roundNumber < 3 && this.turnEndsAt) {
      const remainingSec = Math.max(
        0,
        Math.min(this.turnDuration, Math.ceil((this.turnEndsAt - Date.now()) / 1000))
      );
      if (remainingSec >= 3) {
        this.carryOverSeconds = remainingSec;
        this.carryOverPlayerId = this.activePlayerId;
      }
    }

    this.turnEndsAt = null;
    this.turnEndedByEmptyBowl = Boolean(emptiedBowl || this.bowlDeck.length === 0);
    this.phase = 'turn_summary';

    this.broadcast({
      fbEvent: {
        type: this.turnEndedByEmptyBowl ? 'bowl_empty' : 'time_up',
        at: Date.now(),
      },
    });
  }

  // --- Phase 4: turn_summary ---
  undoWord(requesterId, wordId) {
    if (this.phase !== 'turn_summary') {
      return { error: 'اصلاح کلمات فقط در خلاصه پایان نوبت ممکن است.' };
    }
    if (requesterId !== this.room.hostId && requesterId !== this.activePlayerId) {
      return { error: 'فقط میزبان یا بازیکن همین نوبت می‌تواند کلمه را برگرداند.' };
    }
    if (typeof wordId !== 'string' || !wordId) {
      return { error: 'کلمه مورد نظر معتبر نیست.' };
    }

    const histIdx = this.turnHistory.findIndex(
      (h) => h.id === wordId && h.status === 'correct'
    );
    if (histIdx === -1) {
      return { error: 'این کلمه در لیست حدس‌های درست این نوبت پیدا نشد.' };
    }

    const slip = this.turnGuessedSlips.get(wordId);
    if (!slip) {
      return { error: 'برگه این کلمه برای بازگشت پیدا نشد.' };
    }

    this.turnHistory.splice(histIdx, 1);
    this.turnGuessedSlips.delete(wordId);

    this.scores.teams[this.activeTeam] = Math.max(
      0,
      (this.scores.teams[this.activeTeam] || 0) - 1
    );
    this.scores.roundTeams[this.roundNumber][this.activeTeam] = Math.max(
      0,
      (this.scores.roundTeams[this.roundNumber][this.activeTeam] || 0) - 1
    );
    this.scores.players[this.activePlayerId] = Math.max(
      0,
      (this.scores.players[this.activePlayerId] || 0) - 1
    );

    this.bowlDeck.push(slip);
    this.bowlDeck = cryptoShuffle(this.bowlDeck);
    this.turnEndedByEmptyBowl = this.bowlDeck.length === 0;
    if (this.bowlDeck.length > 0) {
      this.carryOverSeconds = 0;
      this.carryOverPlayerId = null;
    }

    this.broadcast();
    return { ok: true, remainingInBowl: this.bowlDeck.length };
  }

  nextTurn(requesterId) {
    if (this.phase !== 'turn_summary') {
      return { error: 'الان مرحله خلاصه نوبت نیست.' };
    }
    if (requesterId !== this.room.hostId && requesterId !== this.activePlayerId) {
      return { error: 'فقط میزبان یا بازیکن همین نوبت می‌تواند ادامه دهد.' };
    }

    // Bowl still has words -> stay in same round, alternate to next team's player with full time
    if (this.bowlDeck.length > 0) {
      this.carryOverSeconds = 0;
      this.carryOverPlayerId = null;
      this._advanceToNextTurn();
      this.turnHistory = [];
      this.turnGuessedSlips.clear();
      this.turnEndedByEmptyBowl = false;
      this.phase = 'turn_ready';
      this.broadcast();
      return { ok: true, nextPhase: 'turn_ready', roundNumber: this.roundNumber };
    }

    // Bowl empty & rounds remaining -> refill ALL original words (duplicates preserved!)
    if (this.roundNumber < 3) {
      this.roundNumber += 1;
      this.bowlDeck = cryptoShuffle(this.allWords.map((w) => ({ ...w })));

      const carryId = this.carryOverPlayerId;
      const carrySec = this.carryOverSeconds;
      const carryRoomPlayer = carryId ? this.room.players.get(carryId) : null;
      const carryState = carryId ? this.playersState.get(carryId) : null;
      const canCarryOver = Boolean(
        carrySec >= 3 &&
          carryRoomPlayer &&
          (!carryState || !carryState.removed) &&
          this._isPlayerConnected(carryId)
      );

      this.carryOverSeconds = 0;
      this.carryOverPlayerId = null;

      if (canCarryOver) {
        // Keep SAME player & SAME team with leftover seconds!
        this.activePlayerId = carryId;
        this.nextTurnDurationSec = carrySec;
        this.isCarryOverTurn = true;
      } else {
        this._advanceToNextTurn();
      }

      this.turnHistory = [];
      this.turnGuessedSlips.clear();
      this.turnEndedByEmptyBowl = false;
      this.phase = 'turn_ready';
      this.broadcast();
      return {
        ok: true,
        nextPhase: 'turn_ready',
        roundNumber: this.roundNumber,
        refilled: true,
        carryOverApplied: canCarryOver,
      };
    }

    // Bowl empty after Round 3 -> Game Over!
    this.carryOverSeconds = 0;
    this.carryOverPlayerId = null;
    this.nextTurnDurationSec = this.turnDuration;
    this.isCarryOverTurn = false;
    this._enterGameOver();
    return { ok: true, nextPhase: 'game_over' };
  }

  // --- Phase 5: game_over ---
  _enterGameOver() {
    this.clearTimers();
    this.phase = 'game_over';
    this.currentWord = null;
    this.turnEndsAt = null;

    const blue = this.scores.teams.blue || 0;
    const red = this.scores.teams.red || 0;
    this.winnerTeam = blue > red ? 'blue' : red > blue ? 'red' : 'tie';

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    this._emitGameComplete();
    this.broadcast({ fbEvent: { type: 'game_over', at: Date.now() } });
  }

  _emitGameComplete() {
    if (this.gameCompletedEmitted) return;
    this.gameCompletedEmitted = true;
    if (!this.hooks || typeof this.hooks.onGameComplete !== 'function') return;

    const endedAt = Date.now();
    const startedAt = this.gameStartedAt || endedAt;
    const durationSeconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
    const allowWin = this.participantIds.length >= 2 && this.winnerTeam !== 'tie';

    const participants = this.participantIds.map((pid) => {
      const rp = this.room.players.get(pid);
      const ps = this.playersState.get(pid);
      const username = this._getLatestUsername(pid, ps ? ps.username : 'guest');
      const team = this._getPlayerTeam(pid);
      const playerStart = (rp && rp.joinedGameAt) || startedAt;
      const secondsPlayed = Math.max(0, Math.round((endedAt - playerStart) / 1000));
      const wordsGuessed = this.scores.players[pid] || 0;
      const wordsSubmitted = this.wordsSubmittedByPlayer[pid] || 0;
      const won = Boolean(allowWin && team === this.winnerTeam);

      return {
        playerId: pid,
        username,
        displayName: username,
        team,
        score: wordsGuessed,
        won,
        secondsPlayed,
        metrics: {
          team,
          teamScore: this.scores.teams[team] || 0,
          wordsGuessed,
          wordsSubmitted,
          roundTeams: {
            1: { ...this.scores.roundTeams[1] },
            2: { ...this.scores.roundTeams[2] },
            3: { ...this.scores.roundTeams[3] },
          },
        },
      };
    });

    try {
      this.hooks.onGameComplete({
        roomCode: this.room.code,
        gameType: 'fishbowl',
        mode: 'teams',
        startedAt,
        endedAt,
        durationSeconds,
        winnerSummary: {
          mode: 'teams',
          winningTeam: this.winnerTeam,
          scores: { ...this.scores.teams },
          roundTeams: {
            1: { ...this.scores.roundTeams[1] },
            2: { ...this.scores.roundTeams[2] },
            3: { ...this.scores.roundTeams[3] },
          },
          totalWordsInBowl: this.allWords.length,
          winnerNames: participants.filter((p) => p.won).map((p) => p.username),
        },
        participants,
      });
    } catch (_) {}
  }

  // --- Disconnect, Removal & Late-Joiner Resilience ---
  onPlayerDisconnected(_playerId) {
    if (this.phase === 'word_submission') {
      if (this.allWords.length >= 1 && this._haveAllConnectedSubmitted()) {
        this._startRound1FromBowl();
      }
    }
  }

  onPlayerRemoved(removedId) {
    const ps = this.playersState.get(removedId);
    if (ps) ps.removed = true;

    this.blueOrder = this.blueOrder.filter((id) => id !== removedId);
    this.redOrder = this.redOrder.filter((id) => id !== removedId);

    if (this.carryOverPlayerId === removedId) {
      this.carryOverSeconds = 0;
      this.carryOverPlayerId = null;
    }

    if (this.phase === 'word_submission') {
      if (this.allWords.length >= 1 && this._haveAllConnectedSubmitted()) {
        this._startRound1FromBowl();
      }
      return;
    }

    if ((this.phase === 'turn_ready' || this.phase === 'turn_active') && this.activePlayerId === removedId) {
      this.clearTimers();
      if (this.phase === 'turn_active' && this.currentWord) {
        this.bowlDeck.unshift(this.currentWord);
        this.bowlDeck = cryptoShuffle(this.bowlDeck);
        this.currentWord = null;
      }
      this.turnEndsAt = null;
      if (this.blueOrder.length === 0 && this.redOrder.length === 0) {
        this._enterGameOver();
        return;
      }
      this._advanceToNextTurn();
      this.phase = 'turn_ready';
      this.broadcast();
    }
  }

  addLateJoiner(playerId) {
    if (this.phase === 'lobby' || this.phase === 'game_over') return;
    const rp = this.room.players.get(playerId);
    if (!rp) return;

    const team = rp.team === 'red' ? 'red' : 'blue';
    rp.team = team;

    if (!this.participantIds.includes(playerId)) {
      this.participantIds.push(playerId);
    }
    this.playersState.set(playerId, {
      id: playerId,
      username: rp.username || rp.name,
      team,
      removed: false,
    });

    if (this.scores.players[playerId] === undefined) {
      this.scores.players[playerId] = 0;
    }
    if (this.wordsSubmittedByPlayer[playerId] === undefined) {
      this.wordsSubmittedByPlayer[playerId] = 0;
    }

    if (team === 'blue') {
      if (!this.blueOrder.includes(playerId)) {
        this.blueOrder.push(playerId);
      }
    } else if (!this.redOrder.includes(playerId)) {
      this.redOrder.push(playerId);
    }

    this.broadcast();
  }

  returnToLobby(requesterId) {
    if (requesterId !== this.room.hostId) return;
    this.clearTimers();
    this.phase = 'lobby';
    this.participantIds = [];
    this.playersState.clear();
    this.blueOrder = [];
    this.redOrder = [];
    this.blueCursor = 0;
    this.redCursor = 0;
    this.slipSeq = 0;
    this.allWords = [];
    this.submittedPlayerIds.clear();
    this.wordsSubmittedByPlayer = {};
    this.bowlDeck = [];
    this.roundNumber = 1;
    this.activeTeam = 'blue';
    this.activePlayerId = null;
    this.currentWord = null;
    this.turnHistory = [];
    this.turnGuessedSlips.clear();
    this.turnEndedByEmptyBowl = false;
    this.turnEndsAt = null;
    this.winnerTeam = null;
    this.carryOverSeconds = 0;
    this.carryOverPlayerId = null;
    this.nextTurnDurationSec = this.turnDuration;
    this.activeTurnDurationSec = this.turnDuration;
    this.isCarryOverTurn = false;
    this.scores = {
      teams: { blue: 0, red: 0 },
      roundTeams: {
        1: { blue: 0, red: 0 },
        2: { blue: 0, red: 0 },
        3: { blue: 0, red: 0 },
      },
      players: {},
    };

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }
    for (const p of this.room.getActivePlayers()) {
      p.waitingForNextRound = false;
    }
    this.broadcast();
  }

  getStateForPlayer(viewerId) {
    const isLobby = this.phase === 'lobby';
    const isGameOver = this.phase === 'game_over';
    const viewerIsParticipant = !isLobby && this.participantIds.includes(viewerId);
    const isActiveViewer =
      this.phase === 'turn_active' && viewerId === this.activePlayerId;

    // STRICT PRIVACY: ONLY activePlayerId receives currentWord during turn_active!
    const safeCurrentWord =
      isActiveViewer && this.currentWord
        ? { id: this.currentWord.id, text: this.currentWord.text }
        : null;

    // STRICT PRIVACY: NEVER leak 'pass' words — only expose 'correct' words!
    const publicTurnHistory = this.turnHistory
      .filter((h) => h.status === 'correct')
      .map((h) => ({ id: h.id, text: h.text, status: 'correct' }));

    const participants = this.participantIds.map((pid) => ({
      id: pid,
      username: this._getLatestUsername(pid, 'guest'),
      team: this._getPlayerTeam(pid),
      connected: this._isPlayerConnected(pid),
      isHost: pid === this.room.hostId,
      submitted: this.submittedPlayerIds.has(pid),
      wordsSubmitted: this.wordsSubmittedByPlayer[pid] || 0,
      score: this.scores.players[pid] || 0,
    }));

    const connectedCount = participants.filter((p) => p.connected).length;
    const connectedSubmittedCount = participants.filter(
      (p) => p.connected && p.submitted
    ).length;

    // Viewer's own submitted words during word_submission (strictly private to author)
    const viewerSubmittedWords =
      this.phase === 'word_submission' && this.submittedPlayerIds.has(viewerId)
        ? this.allWords.filter((w) => w.authorId === viewerId).map((w) => w.text)
        : [];

    // Full bowl words drawer ONLY revealed on game_over!
    const allWordsReveal = isGameOver
      ? this.allWords.map((w) => ({
          id: w.id,
          text: w.text,
          authorId: w.authorId,
          authorUsername: this._getLatestUsername(w.authorId, 'guest'),
          authorTeam: this._getPlayerTeam(w.authorId),
        }))
      : [];

    const roundInfo = ROUND_META[this.roundNumber] || ROUND_META[1];

    return {
      gameType: 'fishbowl',
      phase: this.phase,
      mode: 'teams',
      wordsPerPlayer: this.wordsPerPlayer,
      turnDuration: this.turnDuration,
      allowPass: this.allowPass,
      carryOverSeconds: this.carryOverSeconds,
      nextTurnDurationSec: this.nextTurnDurationSec || this.turnDuration,
      activeTurnDurationSec: this.activeTurnDurationSec || this.nextTurnDurationSec || this.turnDuration,
      isCarryOverTurn: Boolean(this.isCarryOverTurn),
      roundNumber: this.roundNumber,
      roundInfo,
      totalWordsInBowl: this.allWords.length,
      remainingInBowl: this.bowlDeck.length,
      activeTeam: this.activeTeam,
      activePlayerId: this.activePlayerId,
      activePlayerUsername: this.activePlayerId
        ? this._getLatestUsername(this.activePlayerId, 'guest')
        : null,
      activePlayerConnected: this.activePlayerId
        ? this._isPlayerConnected(this.activePlayerId)
        : false,
      viewerIsParticipant,
      viewerSubmitted: this.submittedPlayerIds.has(viewerId),
      viewerSubmittedWords,
      viewerIsActive: Boolean(this.activePlayerId && viewerId === this.activePlayerId),
      currentWord: safeCurrentWord,
      canPassCurrent: Boolean(
        isActiveViewer && this.allowPass && this.bowlDeck.length >= 1
      ),
      turnEndsAt: this.turnEndsAt,
      turnHistory: publicTurnHistory,
      turnCorrectCount: publicTurnHistory.length,
      turnEndedByEmptyBowl: this.turnEndedByEmptyBowl,
      participants,
      connectedCount,
      submittedCount: this.submittedPlayerIds.size,
      connectedSubmittedCount,
      scores: {
        teams: { ...this.scores.teams },
        roundTeams: {
          1: { ...this.scores.roundTeams[1] },
          2: { ...this.scores.roundTeams[2] },
          3: { ...this.scores.roundTeams[3] },
        },
        players: { ...this.scores.players },
      },
      winnerTeam: isGameOver ? this.winnerTeam : null,
      allWords: allWordsReveal,
    };
  }
}

module.exports = {
  FishbowlGame,
  MIN_PLAYERS,
  MAX_PLAYERS,
  MAX_WORD_LENGTH,
  ROUND_META,
  cryptoShuffle,
};
