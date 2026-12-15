const { CATEGORIES } = require('../../data/farsi-words');

const MIN_PLAYERS = 4;
const MAX_PLAYERS = 16;
const HUNT_MERLIN_DURATION_MS = 45 * 1000;
const HUNT_WEREWOLF_DURATION_MS = 90 * 1000;
const MAX_REROLLS_PER_ROUND = 1;
const VALID_QUESTION_MINUTES = [1.5, 2, 3, 4];

function getAutoWerewolfCount(playerCount) {
  const n = Number(playerCount) || 0;
  if (n <= 6) return 1;
  if (n <= 10) return 2;
  if (n <= 14) return 3;
  return 4;
}

function computeRoleComposition(playerCount, settings = {}) {
  const n = Math.max(0, Number(playerCount) || 0);
  const availableNonMayor = Math.max(0, n - 1);

  const rawWolves = settings.wwWerewolves;
  const requestedWerewolves =
    rawWolves === 'auto' || rawWolves === undefined || rawWolves === null
      ? getAutoWerewolfCount(n)
      : [1, 2, 3, 4].includes(Number(rawWolves))
      ? Number(rawWolves)
      : getAutoWerewolfCount(n);

  const rawMerlins = settings.wwMerlins;
  const requestedMerlins = [0, 1, 2].includes(Number(rawMerlins)) ? Number(rawMerlins) : 1;

  const exceedsCapacity = n >= 1 && 1 + requestedWerewolves + requestedMerlins > n;

  // Gracefully clamp while always reserving 1 Mayor seat and at least 1 Werewolf when n >= 2
  const werewolves =
    availableNonMayor > 0 ? Math.max(1, Math.min(requestedWerewolves, availableNonMayor)) : 0;
  const merlins = Math.max(
    0,
    Math.min(requestedMerlins, Math.max(0, availableNonMayor - werewolves))
  );
  const villagers = Math.max(0, availableNonMayor - werewolves - merlins);

  return {
    playerCount: n,
    mayor: n >= 1 ? 1 : 0,
    werewolves,
    merlins,
    villagers,
    requestedWerewolves,
    requestedMerlins,
    exceedsCapacity,
    enoughPlayers: n >= MIN_PLAYERS,
  };
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function getOutcomeCopy(outcome) {
  switch (outcome) {
    case 'good_word_no_merlin':
      return {
        titleFa: '🎉 تیم خوب برنده شد!',
        reasonFa: 'کلمه مخفی پیدا شد و چون مرلینی در بازی نبود، شهروندها و شهردار مستقیم برنده شدن!',
        bannerTone: 'good',
      };
    case 'good_protected_merlin':
      return {
        titleFa: '🛡️ تیم خوب برنده شد!',
        reasonFa: 'کلمه مخفی پیدا شد و گرگینه‌ها نتونستن مرلین رو درست حدس بزنن!',
        bannerTone: 'good',
      };
    case 'wolves_sniped_merlin':
      return {
        titleFa: '🐺 گرگینه‌ها پیروزی رو دزدیدن!',
        reasonFa: 'کلمه پیدا شده بود، اما گرگینه‌ها مرلین رو دقیق شکار کردن و بازی رو برگردوندن!',
        bannerTone: 'evil',
      };
    case 'villagers_caught_wolf':
      return {
        titleFa: '🎯 تیم خوب برنده شد!',
        reasonFa: 'کلمه پیدا نشد، ولی جمع با مشورت درست گرگینه رو شکار کرد!',
        bannerTone: 'good',
      };
    case 'wolves_escaped':
      return {
        titleFa: '🐺 گرگینه‌ها برنده شدن!',
        reasonFa: 'کلمه پیدا نشد و گرگینه‌ها بدون اینکه لو برن جون سالم به در بردن!',
        bannerTone: 'evil',
      };
    default:
      return {
        titleFa: 'پایان دور',
        reasonFa: '',
        bannerTone: 'none',
      };
  }
}

class WerewordsGame {
  constructor(room, broadcastFn, hooks = {}) {
    this.room = room;
    this.broadcast = broadcastFn;
    this.hooks = hooks || {};

    // lobby | mayor_pick | role_reveal | questioning | mayor_confirm_word | hunt_merlin | hunt_werewolf | mayor_confirm_hunt | round_reveal | game_over
    this.phase = 'lobby';
    this.mode = 'werewords';
    this.gameStartedAt = null;
    this.gameCompletedEmitted = false;

    // Snapshotted settings at game start
    this.werewolvesSetting = 'auto';
    this.merlinsSetting = 1;
    this.questionMinutes = 2;
    this.totalRounds = 3;

    // Game-level tracking
    this.turnOrder = []; // playerId[]
    this.pastMayorIds = new Set(); // tracks who has already been Mayor so player count changes don't repeat
    this.playersState = new Map(); // playerId -> { id, username, score, roundsPlayed, rolesPlayed, active }
    this.usedWords = new Set();
    this.roundNumber = 0;
    this.roundHistory = [];

    // Round-level tracking
    this.roundParticipantIds = [];
    this.mayorId = null;
    this.candidateWords = [];
    this.rerollsRemaining = MAX_REROLLS_PER_ROUND;
    this.secretWord = null; // { word, categoryId, categoryName, categoryEmoji }
    this.roles = new Map(); // playerId -> 'mayor' | 'merlin' | 'werewolf' | 'villager'
    this.composition = null;
    this.readyPlayers = new Set();

    // Timers & in-person flow state
    this.phaseStartedAt = null;
    this.phaseEndsAt = null;
    this.phaseTimer = null;
    this.wordGuessed = false;
    this.questionElapsedSec = null;
    this.huntType = null; // 'merlin' | 'werewolf' | null

    // Results
    this.lastRoundResult = null;
    this.finalStandings = [];
  }

  clearTimers() {
    if (this.phaseTimer) {
      clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
  }

  _isPlayerConnected(playerId) {
    const rp = this.room.players.get(playerId);
    return Boolean(rp && rp.connected);
  }

  _canActAsMayorOrHost(playerId) {
    return playerId === this.mayorId || playerId === this.room.hostId;
  }

  _canConfirmAsMayor(playerId) {
    if (playerId === this.mayorId) return true;
    // Host fallback ONLY if Mayor disconnected so a room never deadlocks
    if (playerId === this.room.hostId && !this._isPlayerConnected(this.mayorId)) return true;
    return false;
  }

  _getLatestUsername(playerId, fallback) {
    const rp = this.room.players.get(playerId);
    if (rp && (rp.username || rp.name)) return rp.username || rp.name;
    return fallback || 'guest';
  }

  _getLeaderboard() {
    return Array.from(this.playersState.values())
      .map((ps) => {
        const rp = this.room.players.get(ps.id);
        const username = this._getLatestUsername(ps.id, ps.username);
        ps.username = username;
        return {
          id: ps.id,
          username,
          score: ps.score,
          roundsPlayed: ps.roundsPlayed,
          rolesPlayed: [...ps.rolesPlayed],
          active: ps.active,
          connected: Boolean(rp && rp.connected),
          isHost: ps.id === this.room.hostId,
        };
      })
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.roundsPlayed - a.roundsPlayed ||
          a.username.localeCompare(b.username)
      );
  }

  _dealFiveCategoryWords(excludeWords = new Set()) {
    const selectedCats = shuffleArray(CATEGORIES).slice(0, 5);
    const picked = [];

    for (const cat of selectedCats) {
      let available = cat.words.filter(
        (w) => !this.usedWords.has(w) && !excludeWords.has(w)
      );
      if (available.length === 0) {
        available = cat.words.filter((w) => !excludeWords.has(w));
      }
      if (available.length === 0) {
        available = cat.words;
      }
      const chosenWord = available[Math.floor(Math.random() * available.length)];
      if (chosenWord) {
        this.usedWords.add(chosenWord);
        picked.push({
          word: chosenWord,
          categoryId: cat.id,
          categoryName: cat.name,
          categoryEmoji: cat.emoji,
        });
      }
    }

    return picked;
  }

  startGame() {
    this.clearTimers();
    const players = this.room.getActivePlayers();
    if (players.length < MIN_PLAYERS) {
      return { error: `برای شروع بازی گرگینه کلمات حداقل ${MIN_PLAYERS} بازیکن در اتاق لازم است.` };
    }
    if (players.length > MAX_PLAYERS) {
      return { error: `حداکثر ${MAX_PLAYERS} بازیکن می‌توانند در این بازی شرکت کنند.` };
    }

    const s = this.room.settings || {};
    this.mode = 'werewords';
    this.werewolvesSetting =
      s.wwWerewolves === 'auto'
        ? 'auto'
        : [1, 2, 3, 4].includes(Number(s.wwWerewolves))
        ? Number(s.wwWerewolves)
        : 'auto';
    this.merlinsSetting = [0, 1, 2].includes(Number(s.wwMerlins)) ? Number(s.wwMerlins) : 1;
    this.questionMinutes = VALID_QUESTION_MINUTES.includes(Number(s.wwQuestionMinutes))
      ? Number(s.wwQuestionMinutes)
      : 2;
    this.totalRounds = [1, 2, 3, 5].includes(Number(s.wwRounds)) ? Number(s.wwRounds) : 3;

    this.gameStartedAt = Date.now();
    this.gameCompletedEmitted = false;
    this.roundNumber = 0;
    this.roundHistory = [];
    this.usedWords.clear();
    this.pastMayorIds.clear();
    this.playersState.clear();
    this.lastRoundResult = null;
    this.finalStandings = [];

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    for (const p of players) {
      p.waitingForNextRound = false;
      p.joinedGameAt = this.gameStartedAt;
      this.playersState.set(p.id, {
        id: p.id,
        username: p.username || p.name,
        score: 0,
        roundsPlayed: 0,
        rolesPlayed: [],
        active: true,
      });
    }

    this.turnOrder = shuffleArray(players.map((p) => p.id));
    this._startRound(1);
    return { ok: true };
  }

  _startRound(roundNum) {
    this.clearTimers();

    // Admit any waiting players at the start of a new round
    for (const rp of this.room.getActivePlayers()) {
      if (rp.waitingForNextRound) {
        rp.waitingForNextRound = false;
        rp.joinedGameAt = rp.joinedGameAt || Date.now();
        if (!this.playersState.has(rp.id)) {
          this.playersState.set(rp.id, {
            id: rp.id,
            username: rp.username || rp.name,
            score: 0,
            roundsPlayed: 0,
            rolesPlayed: [],
            active: true,
          });
          this.turnOrder.push(rp.id);
        } else {
          this.playersState.get(rp.id).active = true;
        }
      }
    }

    // Only deal round roles to connected active players (never assign Mayor/Merlin/Wolf to offline players!)
    const connectedOrder = this.turnOrder.filter((id) => {
      const ps = this.playersState.get(id);
      return ps && ps.active && this._isPlayerConnected(id);
    });

    if (connectedOrder.length < 3) {
      this._enterGameOver();
      return;
    }

    this.roundNumber = roundNum;
    this.roundParticipantIds = [...connectedOrder];

    // Pick a connected Mayor who hasn't been Mayor yet; reset cycle once everyone has served
    let eligibleMayors = connectedOrder.filter((id) => !this.pastMayorIds.has(id));
    if (eligibleMayors.length === 0) {
      this.pastMayorIds.clear();
      eligibleMayors = connectedOrder;
    }
    this.mayorId = eligibleMayors[0];
    this.pastMayorIds.add(this.mayorId);

    this.phase = 'mayor_pick';
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = null;
    this.candidateWords = this._dealFiveCategoryWords();
    this.rerollsRemaining = MAX_REROLLS_PER_ROUND;
    this.secretWord = null;
    this.roles.clear();
    this.composition = computeRoleComposition(this.roundParticipantIds.length, {
      wwWerewolves: this.werewolvesSetting,
      wwMerlins: this.merlinsSetting,
    });
    this.readyPlayers.clear();
    this.wordGuessed = false;
    this.questionElapsedSec = null;
    this.huntType = null;
    this.lastRoundResult = null;

    this.broadcast();
  }

  rerollWords(playerId) {
    if (this.phase !== 'mayor_pick') return { error: 'الان مرحله انتخاب کلمه نیست.' };
    if (playerId !== this.mayorId) return { error: 'فقط شهردار می‌تواند کلمات را عوض کند.' };
    if (this.rerollsRemaining <= 0) {
      return { error: 'فرصت تغییر کلمات در این دور تمام شده است.' };
    }

    const prevSet = new Set(this.candidateWords.map((w) => w.word));
    this.rerollsRemaining -= 1;
    this.candidateWords = this._dealFiveCategoryWords(prevSet);
    this.broadcast();
    return { ok: true };
  }

  rotateMayor(playerId) {
    if (this.phase !== 'mayor_pick') return { error: 'تعویض شهردار فقط در مرحله انتخاب کلمه ممکن است.' };
    if (playerId !== this.room.hostId) return { error: 'فقط میزبان می‌تواند شهردار را عوض کند.' };

    const connectedCandidates = this.roundParticipantIds.filter(
      (id) => id !== this.mayorId && this._isPlayerConnected(id)
    );
    if (connectedCandidates.length === 0) {
      return { error: 'بازیکن متصل دیگری برای شهرداری وجود ندارد.' };
    }

    // Prefer a connected participant who hasn't been Mayor yet; otherwise cycle from current position
    const currentIdx = this.roundParticipantIds.indexOf(this.mayorId);
    const orderedAfter = [];
    for (let offset = 1; offset <= this.roundParticipantIds.length; offset++) {
      const pid = this.roundParticipantIds[(currentIdx + offset) % this.roundParticipantIds.length];
      if (pid !== this.mayorId && this._isPlayerConnected(pid)) {
        orderedAfter.push(pid);
      }
    }

    const freshCandidate = orderedAfter.find((id) => !this.pastMayorIds.has(id));
    const nextMayorId = freshCandidate || orderedAfter[0];

    const prevSet = new Set(this.candidateWords.map((w) => w.word));
    this.mayorId = nextMayorId;
    this.pastMayorIds.add(nextMayorId);
    this.candidateWords = this._dealFiveCategoryWords(prevSet);
    this.rerollsRemaining = MAX_REROLLS_PER_ROUND;
    this.broadcast();
    return { ok: true, mayorId: nextMayorId };
  }

  pickWord(playerId, rawWordIndex) {
    if (this.phase !== 'mayor_pick') return { error: 'الان مرحله انتخاب کلمه نیست.' };
    if (playerId !== this.mayorId) return { error: 'فقط شهردار می‌تواند کلمه مخفی را انتخاب کند.' };

    const wordIndex = Number(rawWordIndex);
    if (!Number.isInteger(wordIndex) || wordIndex < 0 || wordIndex >= this.candidateWords.length) {
      return { error: 'انتخاب کلمه نامعتبر است.' };
    }

    this.secretWord = { ...this.candidateWords[wordIndex] };
    this._assignRoundRoles();

    this.phase = 'role_reveal';
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = null;
    this.readyPlayers.clear();

    this.broadcast();
    return { ok: true };
  }

  _assignRoundRoles() {
    this.roles.clear();
    const participants = [...this.roundParticipantIds];
    this.composition = computeRoleComposition(participants.length, {
      wwWerewolves: this.werewolvesSetting,
      wwMerlins: this.merlinsSetting,
    });

    this.roles.set(this.mayorId, 'mayor');

    const others = shuffleArray(participants.filter((id) => id !== this.mayorId));
    let cursor = 0;

    for (let i = 0; i < this.composition.werewolves && cursor < others.length; i++) {
      this.roles.set(others[cursor++], 'werewolf');
    }
    for (let i = 0; i < this.composition.merlins && cursor < others.length; i++) {
      this.roles.set(others[cursor++], 'merlin');
    }
    while (cursor < others.length) {
      this.roles.set(others[cursor++], 'villager');
    }

    for (const pid of participants) {
      const ps = this.playersState.get(pid);
      const role = this.roles.get(pid);
      if (ps && role) {
        ps.username = this._getLatestUsername(pid, ps.username);
        ps.roundsPlayed += 1;
        ps.rolesPlayed.push(role);
      }
    }
  }

  markReady(playerId) {
    if (this.phase !== 'role_reveal') return { error: 'الان مرحله دیدن نقش‌ها نیست.' };
    if (!this.roundParticipantIds.includes(playerId)) {
      return { error: 'شما در این دور شرکت‌کننده نیستی.' };
    }

    // Do NOT auto-start questioning — Mayor (or Host) explicitly starts the timer!
    this.readyPlayers.add(playerId);
    this.broadcast();
    return { ok: true };
  }

  startQuestioning(playerId) {
    if (this.phase !== 'role_reveal') return { error: 'الان مرحله دیدن نقش‌ها نیست.' };
    if (!this._canActAsMayorOrHost(playerId)) {
      return { error: 'فقط شهردار یا میزبان می‌تواند تایمر سوال و جواب را شروع کند.' };
    }

    this.clearTimers();
    this.phase = 'questioning';
    const durationMs = Math.round(this.questionMinutes * 60 * 1000);
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = this.phaseStartedAt + durationMs;
    this.wordGuessed = false;
    this.huntType = null;

    this.phaseTimer = setTimeout(() => {
      this._enterMayorConfirmWord();
    }, durationMs);

    this.broadcast();
    return { ok: true };
  }

  endQuestioning(playerId) {
    if (this.phase !== 'questioning') return { error: 'الان زمان پرسش و پاسخ نیست.' };
    if (!this._canActAsMayorOrHost(playerId)) {
      return { error: 'فقط شهردار یا میزبان می‌تواند زمان را متوقف کند.' };
    }
    this._enterMayorConfirmWord();
    return { ok: true };
  }

  _enterMayorConfirmWord() {
    if (this.phase !== 'questioning') return;
    this.clearTimers();
    this.questionElapsedSec = Math.max(
      1,
      Math.round((Date.now() - (this.phaseStartedAt || Date.now())) / 1000)
    );
    this.phase = 'mayor_confirm_word';
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = null;
    this.broadcast();
  }

  confirmWord(playerId, guessed) {
    if (this.phase !== 'mayor_confirm_word') {
      return { error: 'الان مرحله تایید کلمه نیست.' };
    }
    if (!this._canConfirmAsMayor(playerId)) {
      return { error: 'فقط شهردار می‌تواند نتیجه حدس کلمه را ثبت کند.' };
    }
    if (typeof guessed !== 'boolean') {
      return { error: 'انتخاب نامعتبر است.' };
    }

    this.wordGuessed = guessed;

    if (guessed) {
      const hasMerlin = Array.from(this.roles.values()).includes('merlin');
      if (!hasMerlin) {
        this._resolveRound({
          outcome: 'good_word_no_merlin',
          winningSide: 'good',
        });
        return { ok: true, nextPhase: 'round_reveal' };
      }
      this._startHuntPhase('merlin');
      return { ok: true, nextPhase: 'hunt_merlin' };
    }

    this._startHuntPhase('werewolf');
    return { ok: true, nextPhase: 'hunt_werewolf' };
  }

  _startHuntPhase(huntType) {
    this.clearTimers();
    this.huntType = huntType;
    this.phase = huntType === 'merlin' ? 'hunt_merlin' : 'hunt_werewolf';
    const durationMs =
      huntType === 'merlin' ? HUNT_MERLIN_DURATION_MS : HUNT_WEREWOLF_DURATION_MS;
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = this.phaseStartedAt + durationMs;

    this.phaseTimer = setTimeout(() => {
      this._enterMayorConfirmHunt();
    }, durationMs);

    this.broadcast();
  }

  endHunt(playerId) {
    if (this.phase !== 'hunt_merlin' && this.phase !== 'hunt_werewolf') {
      return { error: 'الان مرحله مشورت و شکار نیست.' };
    }
    if (!this._canActAsMayorOrHost(playerId)) {
      return { error: 'فقط شهردار یا میزبان می‌تواند زمان مشورت را تمام کند.' };
    }
    this._enterMayorConfirmHunt();
    return { ok: true };
  }

  _enterMayorConfirmHunt() {
    if (this.phase !== 'hunt_merlin' && this.phase !== 'hunt_werewolf') return;
    this.clearTimers();
    this.phase = 'mayor_confirm_hunt';
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = null;
    this.broadcast();
  }

  confirmHunt(playerId, guessedRight) {
    if (this.phase !== 'mayor_confirm_hunt') {
      return { error: 'الان مرحله ثبت نتیجه شکار نیست.' };
    }
    if (!this._canConfirmAsMayor(playerId)) {
      return { error: 'فقط شهردار می‌تواند نتیجه شکار را ثبت کند.' };
    }
    if (typeof guessedRight !== 'boolean') {
      return { error: 'انتخاب نامعتبر است.' };
    }

    if (this.huntType === 'merlin') {
      if (guessedRight) {
        this._resolveRound({
          outcome: 'wolves_sniped_merlin',
          winningSide: 'evil',
        });
      } else {
        this._resolveRound({
          outcome: 'good_protected_merlin',
          winningSide: 'good',
        });
      }
      return { ok: true };
    }

    if (guessedRight) {
      this._resolveRound({
        outcome: 'villagers_caught_wolf',
        winningSide: 'good',
      });
    } else {
      this._resolveRound({
        outcome: 'wolves_escaped',
        winningSide: 'evil',
      });
    }
    return { ok: true };
  }

  _resolveRound({ outcome, winningSide }) {
    this.clearTimers();
    this.phase = 'round_reveal';
    this.phaseStartedAt = null;
    this.phaseEndsAt = null;

    const cast = this.roundParticipantIds.map((pid) => {
      const role = this.roles.get(pid) || 'villager';
      const ps = this.playersState.get(pid);
      const username = this._getLatestUsername(pid, ps ? ps.username : 'guest');

      let pointsAwarded = 0;
      let wonRound = false;
      if (winningSide === 'good' && ['mayor', 'merlin', 'villager'].includes(role)) {
        pointsAwarded = 2;
        wonRound = true;
      } else if (winningSide === 'evil' && role === 'werewolf') {
        pointsAwarded = 2;
        wonRound = true;
      }

      if (ps) {
        ps.username = username;
        ps.score += pointsAwarded;
      }

      return {
        id: pid,
        username,
        role,
        pointsAwarded,
        wonRound,
        totalScore: ps ? ps.score : pointsAwarded,
      };
    });

    const roleOrder = { mayor: 0, merlin: 1, werewolf: 2, villager: 3 };
    cast.sort(
      (a, b) =>
        (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9) ||
        a.username.localeCompare(b.username)
    );

    const copy = getOutcomeCopy(outcome);

    this.lastRoundResult = {
      roundNumber: this.roundNumber,
      totalRounds: this.totalRounds,
      mode: 'werewords',
      secretWord: this.secretWord,
      wordGuessed: this.wordGuessed,
      questionElapsedSec: this.questionElapsedSec,
      huntType: this.huntType,
      outcome,
      winningSide,
      titleFa: copy.titleFa,
      reasonFa: copy.reasonFa,
      bannerTone: copy.bannerTone,
      cast,
    };

    this.roundHistory.push({
      roundNumber: this.roundNumber,
      secretWord: this.secretWord ? this.secretWord.word : '',
      categoryEmoji: this.secretWord ? this.secretWord.categoryEmoji : '🎲',
      mayorUsername: this._getLatestUsername(this.mayorId, 'guest'),
      wordGuessed: this.wordGuessed,
      outcome,
      winningSide,
      titleFa: copy.titleFa,
    });

    this.broadcast();
  }

  nextRound(playerId) {
    if (this.phase !== 'round_reveal') return { error: 'الان در مرحله نمایش نتیجه نیست.' };
    if (playerId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند دور بعدی را شروع کند.' };
    }

    if (this.roundNumber < this.totalRounds) {
      this._startRound(this.roundNumber + 1);
      return { ok: true, nextPhase: 'mayor_pick' };
    }

    this._enterGameOver();
    return { ok: true, nextPhase: 'game_over' };
  }

  _enterGameOver() {
    this.clearTimers();
    this.phase = 'game_over';
    this.phaseStartedAt = null;
    this.phaseEndsAt = null;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    const ranked = this._getLeaderboard();
    const topScore = ranked.length > 0 ? ranked[0].score : 0;

    this.finalStandings = ranked.map((p) => ({
      ...p,
      won: topScore > 0 && p.score === topScore,
    }));

    this._emitGameComplete(topScore);
    this.broadcast();
  }

  _emitGameComplete(topScore) {
    if (this.gameCompletedEmitted) return;
    this.gameCompletedEmitted = true;
    if (!this.hooks || typeof this.hooks.onGameComplete !== 'function') return;

    const endedAt = Date.now();
    const startedAt = this.gameStartedAt || endedAt;
    const durationSeconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
    const winners = this.finalStandings.filter((p) => p.won);

    const participants = this.finalStandings.map((p) => {
      const rp = this.room.players.get(p.id);
      const playerStart = (rp && rp.joinedGameAt) || startedAt;
      const secondsPlayed = Math.max(0, Math.round((endedAt - playerStart) / 1000));
      return {
        playerId: p.id,
        username: p.username,
        displayName: p.username,
        team: null,
        score: p.score,
        won: Boolean(p.won),
        secondsPlayed,
        metrics: {
          mode: 'werewords',
          roundsPlayed: p.roundsPlayed,
          rolesPlayed: p.rolesPlayed,
        },
      };
    });

    try {
      this.hooks.onGameComplete({
        roomCode: this.room.code,
        gameType: 'werewords-insider',
        mode: 'werewords',
        startedAt,
        endedAt,
        durationSeconds,
        winnerSummary: {
          mode: 'werewords',
          winnerNames: winners.map((w) => w.username),
          roundsPlayed: this.roundNumber,
          topScore,
        },
        participants,
      });
    } catch (_) {}
  }

  onPlayerRemoved(removedId) {
    const ps = this.playersState.get(removedId);
    if (ps) ps.active = false;

    this.turnOrder = this.turnOrder.filter((id) => id !== removedId);
    this.roundParticipantIds = this.roundParticipantIds.filter((id) => id !== removedId);
    this.pastMayorIds.delete(removedId);
    this.readyPlayers.delete(removedId);
    this.roles.delete(removedId);

    if (this.phase === 'lobby' || this.phase === 'game_over') return;

    if (this.roundParticipantIds.length < 3) {
      this._enterGameOver();
      return;
    }

    if (this.phase === 'mayor_pick' && this.mayorId === removedId) {
      const nextConnected =
        this.roundParticipantIds.find((id) => this._isPlayerConnected(id) && !this.pastMayorIds.has(id)) ||
        this.roundParticipantIds.find((id) => this._isPlayerConnected(id)) ||
        this.roundParticipantIds[0];
      const prevSet = new Set(this.candidateWords.map((w) => w.word));
      this.mayorId = nextConnected;
      this.pastMayorIds.add(nextConnected);
      this.candidateWords = this._dealFiveCategoryWords(prevSet);
      this.rerollsRemaining = MAX_REROLLS_PER_ROUND;
      return;
    }

    // Prevent an empty hunt if the only Merlin or Werewolf was kicked mid-hunt
    if (
      (this.phase === 'hunt_merlin' || (this.phase === 'mayor_confirm_hunt' && this.huntType === 'merlin')) &&
      !Array.from(this.roles.values()).includes('merlin')
    ) {
      this._resolveRound({
        outcome: 'good_word_no_merlin',
        winningSide: 'good',
      });
      return;
    }

    if (
      (this.phase === 'hunt_werewolf' || (this.phase === 'mayor_confirm_hunt' && this.huntType === 'werewolf')) &&
      !Array.from(this.roles.values()).includes('werewolf')
    ) {
      this._resolveRound({
        outcome: 'villagers_caught_wolf',
        winningSide: 'good',
      });
    }
  }

  returnToLobby(requesterId) {
    if (requesterId !== this.room.hostId) return;
    this.clearTimers();
    this.phase = 'lobby';
    this.phaseStartedAt = null;
    this.phaseEndsAt = null;
    this.secretWord = null;
    this.candidateWords = [];
    this.roles.clear();
    this.pastMayorIds.clear();
    this.readyPlayers.clear();
    this.huntType = null;
    this.lastRoundResult = null;
    this.finalStandings = [];

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }
    for (const p of this.room.getActivePlayers()) {
      p.waitingForNextRound = false;
    }
    this.broadcast();
  }

  getStateForPlayer(viewerId) {
    const leaderboard = this._getLeaderboard();
    const isRevealOrEnd = this.phase === 'round_reveal' || this.phase === 'game_over';
    const isMayor = viewerId === this.mayorId;
    const viewerCanConfirm = this._canConfirmAsMayor(viewerId);
    const viewerIsParticipant = this.roundParticipantIds.includes(viewerId);

    // Strictly guard secret role & secret word!
    let viewerRole = null;
    if (this.phase === 'mayor_pick') {
      viewerRole = isMayor ? 'mayor' : null;
    } else if (this.phase !== 'lobby') {
      viewerRole = this.roles.get(viewerId) || null;
    }

    const canSeeSecretWord =
      isRevealOrEnd ||
      ['mayor', 'merlin', 'werewolf'].includes(viewerRole) ||
      (this.phase === 'mayor_confirm_word' && viewerCanConfirm);

    const secretWord = canSeeSecretWord ? this.secretWord : null;

    // Fellow allies (ONLY for werewolves seeing fellow werewolves, or merlins seeing fellow merlins)
    const viewerAllies = [];
    if (this.phase !== 'lobby' && this.phase !== 'mayor_pick') {
      if (viewerRole === 'werewolf' || viewerRole === 'merlin') {
        for (const pid of this.roundParticipantIds) {
          if (pid !== viewerId && this.roles.get(pid) === viewerRole) {
            const ps = this.playersState.get(pid);
            viewerAllies.push({
              id: pid,
              username: this._getLatestUsername(pid, ps ? ps.username : 'guest'),
            });
          }
        }
      }
    }

    // Mayor's candidate words ONLY sent to Mayor during mayor_pick
    const candidateWords =
      this.phase === 'mayor_pick' && isMayor ? this.candidateWords : null;

    // True hunt target(s) ONLY sent to Mayor (or disconnected-Mayor Host fallback) during mayor_confirm_hunt
    let mayorHuntTargets = null;
    if (this.phase === 'mayor_confirm_hunt' && viewerCanConfirm && this.huntType) {
      const targetRole = this.huntType === 'merlin' ? 'merlin' : 'werewolf';
      mayorHuntTargets = this.roundParticipantIds
        .filter((pid) => this.roles.get(pid) === targetRole)
        .map((pid) => {
          const ps = this.playersState.get(pid);
          return {
            id: pid,
            username: this._getLatestUsername(pid, ps ? ps.username : 'guest'),
          };
        });
    }

    const mayorPs = this.mayorId ? this.playersState.get(this.mayorId) : null;
    const mayorUsername = this.mayorId
      ? this._getLatestUsername(this.mayorId, mayorPs ? mayorPs.username : 'guest')
      : null;

    const participantList = this.roundParticipantIds.map((pid) => {
      const ps = this.playersState.get(pid);
      const rp = this.room.players.get(pid);
      return {
        id: pid,
        username: this._getLatestUsername(pid, ps ? ps.username : 'guest'),
        score: ps ? ps.score : 0,
        connected: Boolean(rp && rp.connected),
        isMayor: pid === this.mayorId,
        isHost: pid === this.room.hostId,
        ready: this.readyPlayers.has(pid),
      };
    });

    return {
      gameType: 'werewords-insider',
      phase: this.phase,
      mode: 'werewords',
      roundNumber: this.roundNumber,
      totalRounds: this.totalRounds,
      questionMinutes: this.questionMinutes,
      composition: this.composition,
      mayorId: this.mayorId,
      mayorUsername,
      mayorConnected: this._isPlayerConnected(this.mayorId),
      viewerIsMayor: isMayor,
      viewerCanConfirm,
      viewerIsParticipant,
      viewerRole,
      viewerAllies,
      viewerReady: this.readyPlayers.has(viewerId),
      secretWord,
      candidateWords,
      rerollsRemaining: this.phase === 'mayor_pick' && isMayor ? this.rerollsRemaining : 0,
      phaseStartedAt: this.phaseStartedAt,
      phaseEndsAt: this.phaseEndsAt,
      wordGuessed: this.wordGuessed,
      huntType: this.huntType,
      mayorHuntTargets,
      participants: participantList,
      readyCount: this.readyPlayers.size,
      totalParticipants: this.roundParticipantIds.length,
      lastRoundResult: this.phase === 'round_reveal' ? this.lastRoundResult : null,
      roundHistory: this.roundHistory,
      leaderboard,
      finalStandings: this.phase === 'game_over' ? this.finalStandings : [],
    };
  }
}

module.exports = {
  WerewordsGame,
  MIN_PLAYERS,
  MAX_PLAYERS,
  HUNT_MERLIN_DURATION_MS,
  HUNT_WEREWOLF_DURATION_MS,
  getAutoWerewolfCount,
  computeRoleComposition,
};
