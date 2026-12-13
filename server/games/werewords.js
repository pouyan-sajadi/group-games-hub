const { getWordsForCategory, getCategoryMeta } = require('../../data/farsi-words');

const MIN_PLAYERS = 4;
const MAX_PLAYERS = 16;
const VOTE_MERLIN_DURATION_MS = 45 * 1000;
const VOTE_WEREWOLF_DURATION_MS = 90 * 1000;
const VOTE_INSIDER_DURATION_MS = 90 * 1000;
const MAX_REROLLS_PER_ROUND = 1;

const VALID_MODES = ['werewords', 'insider'];
const VALID_TOKENS = ['yes', 'no', 'maybe', 'close', 'guessed'];

function getAutoWerewolfCount(playerCount) {
  const n = Number(playerCount) || 0;
  if (n <= 6) return 1;
  if (n <= 10) return 2;
  if (n <= 14) return 3;
  return 4;
}

function computeRoleComposition(playerCount, settings = {}) {
  const n = Math.max(0, Number(playerCount) || 0);
  const mode = VALID_MODES.includes(settings.wwMode) ? settings.wwMode : 'werewords';
  const availableNonMayor = Math.max(0, n - 1);

  if (mode === 'insider') {
    const insiders = n >= 2 ? 1 : 0;
    const villagers = Math.max(0, availableNonMayor - insiders);
    return {
      mode,
      playerCount: n,
      mayor: n >= 1 ? 1 : 0,
      werewolves: 0,
      merlins: 0,
      insiders,
      villagers,
      requestedWerewolves: 0,
      requestedMerlins: 0,
      exceedsCapacity: false,
      enoughPlayers: n >= MIN_PLAYERS,
    };
  }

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
  const merlins = Math.max(0, Math.min(requestedMerlins, Math.max(0, availableNonMayor - werewolves)));
  const villagers = Math.max(0, availableNonMayor - werewolves - merlins);

  return {
    mode,
    playerCount: n,
    mayor: n >= 1 ? 1 : 0,
    werewolves,
    merlins,
    insiders: 0,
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
        reasonFa: 'کلمه مخفی پیدا شد و گرگینه‌ها نتونستن مرلین رو درست شکار کنن!',
        bannerTone: 'good',
      };
    case 'wolves_sniped_merlin':
      return {
        titleFa: '🐺 گرگینه‌ها پیروزی رو دزدیدن!',
        reasonFa: 'کلمه پیدا شده بود، اما گرگینه‌ها مرلین رو دقیق تشخیص دادن و بازی رو برگردوندن!',
        bannerTone: 'evil',
      };
    case 'villagers_caught_wolf':
      return {
        titleFa: '🎯 تیم خوب برنده شد!',
        reasonFa: 'کلمه پیدا نشد، ولی جمع با رای‌گیری دقیق گرگینه رو شکار کرد!',
        bannerTone: 'good',
      };
    case 'wolves_escaped':
      return {
        titleFa: '🐺 گرگینه‌ها برنده شدن!',
        reasonFa: 'کلمه پیدا نشد و گرگینه‌ها از رای‌گیری جون سالم به در بردن!',
        bannerTone: 'evil',
      };
    case 'good_caught_insider':
      return {
        titleFa: '🎉 شهروندها و شهردار برنده شدن!',
        reasonFa: 'هم کلمه پیدا شد و هم نفوذی با بیشترین رای لو رفت!',
        bannerTone: 'good',
      };
    case 'insider_escaped':
      return {
        titleFa: '🕵️ نفوذی برنده شد!',
        reasonFa: 'کلمه پیدا شد و نفوذی بدون اینکه به‌تنهایی بیشترین رای رو بیاره فرار کرد (+۳ امتیاز)!',
        bannerTone: 'insider',
      };
    case 'insider_timeout_all_lose':
      return {
        titleFa: '⏱️ وقت تموم شد — همه باختن!',
        reasonFa: 'در حالت نفوذی اگه کلمه قبل از پایان زمان پیدا نشه، هیچ‌کس امتیازی نمی‌گیره!',
        bannerTone: 'none',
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

    // lobby | mayor_pick | role_reveal | questioning | vote_merlin | vote_werewolf | vote_insider | round_reveal | game_over
    this.phase = 'lobby';
    this.gameStartedAt = null;
    this.gameCompletedEmitted = false;

    // Snapshotted settings at game start
    this.mode = 'werewords';
    this.werewolvesSetting = 'auto';
    this.merlinsSetting = 1;
    this.questionMinutes = 4;
    this.totalRounds = 3;
    this.category = 'mix';

    // Game-level tracking
    this.turnOrder = []; // playerId[]
    this.playersState = new Map(); // playerId -> { id, username, score, roundsPlayed, rolesPlayed, active }
    this.usedWords = new Set();
    this.roundNumber = 0;
    this.roundHistory = [];

    // Round-level tracking
    this.roundParticipantIds = [];
    this.mayorId = null;
    this.candidateWords = [];
    this.rerollsRemaining = MAX_REROLLS_PER_ROUND;
    this.secretWord = null; // { word, categoryName, categoryEmoji }
    this.roles = new Map(); // playerId -> role
    this.composition = null;
    this.readyPlayers = new Set();

    // Timers & interrogation stream
    this.phaseStartedAt = null;
    this.phaseEndsAt = null;
    this.phaseTimer = null;
    this.tokens = []; // { id, token, at }
    this.tokenCounts = { yes: 0, no: 0, maybe: 0, close: 0 };
    this.wordGuessed = false;
    this.questionElapsedSec = null;

    // Voting state
    this.votes = new Map(); // voterId -> targetId
    this.votePreviews = new Map(); // wolfId -> targetId (live coordination in vote_merlin)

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

  _dealThreeWords(excludeWords = new Set()) {
    const fullPool = getWordsForCategory(this.category);
    let available = fullPool.filter(
      (item) => !this.usedWords.has(item.word) && !excludeWords.has(item.word)
    );

    if (available.length < 3) {
      this.usedWords.clear();
      available = fullPool.filter((item) => !excludeWords.has(item.word));
      if (available.length < 3) {
        available = fullPool;
      }
    }

    const picked = shuffleArray(available).slice(0, 3);
    for (const item of picked) {
      this.usedWords.add(item.word);
    }
    return picked;
  }

  startGame() {
    this.clearTimers();
    const players = this.room.getActivePlayers();
    if (players.length < MIN_PLAYERS) {
      return { error: `برای شروع بازی کلمه مخفی حداقل ${MIN_PLAYERS} بازیکن در اتاق لازم است.` };
    }
    if (players.length > MAX_PLAYERS) {
      return { error: `حداکثر ${MAX_PLAYERS} بازیکن می‌توانند در این بازی شرکت کنند.` };
    }

    const s = this.room.settings || {};
    this.mode = VALID_MODES.includes(s.wwMode) ? s.wwMode : 'werewords';
    this.werewolvesSetting =
      s.wwWerewolves === 'auto'
        ? 'auto'
        : [1, 2, 3, 4].includes(Number(s.wwWerewolves))
        ? Number(s.wwWerewolves)
        : 'auto';
    this.merlinsSetting = [0, 1, 2].includes(Number(s.wwMerlins)) ? Number(s.wwMerlins) : 1;
    this.questionMinutes = [3, 4, 5, 6].includes(Number(s.wwQuestionMinutes))
      ? Number(s.wwQuestionMinutes)
      : 4;
    this.totalRounds = [1, 2, 3, 5].includes(Number(s.wwRounds)) ? Number(s.wwRounds) : 3;
    this.category = typeof s.wwCategory === 'string' && s.wwCategory ? s.wwCategory : 'mix';

    this.gameStartedAt = Date.now();
    this.gameCompletedEmitted = false;
    this.roundNumber = 0;
    this.roundHistory = [];
    this.usedWords.clear();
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

    // Include any active players still in room; also admit waiting players at the start of a new round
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

    const activeOrder = this.turnOrder.filter((id) => {
      const ps = this.playersState.get(id);
      return ps && ps.active && this.room.players.has(id);
    });

    if (activeOrder.length < 3) {
      this._enterGameOver();
      return;
    }

    this.roundNumber = roundNum;
    this.roundParticipantIds = [...activeOrder];
    this.mayorId = activeOrder[(roundNum - 1) % activeOrder.length];

    this.phase = 'mayor_pick';
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = null;
    this.candidateWords = this._dealThreeWords();
    this.rerollsRemaining = MAX_REROLLS_PER_ROUND;
    this.secretWord = null;
    this.roles.clear();
    this.composition = computeRoleComposition(this.roundParticipantIds.length, {
      wwMode: this.mode,
      wwWerewolves: this.werewolvesSetting,
      wwMerlins: this.merlinsSetting,
    });
    this.readyPlayers.clear();
    this.tokens = [];
    this.tokenCounts = { yes: 0, no: 0, maybe: 0, close: 0 };
    this.wordGuessed = false;
    this.questionElapsedSec = null;
    this.votes.clear();
    this.votePreviews.clear();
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
    this.candidateWords = this._dealThreeWords(prevSet);
    this.broadcast();
    return { ok: true };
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
      wwMode: this.mode,
      wwWerewolves: this.werewolvesSetting,
      wwMerlins: this.merlinsSetting,
    });

    this.roles.set(this.mayorId, 'mayor');

    const others = shuffleArray(participants.filter((id) => id !== this.mayorId));
    let cursor = 0;

    if (this.mode === 'insider') {
      if (others.length > 0) {
        this.roles.set(others[0], 'insider');
        cursor = 1;
      }
      for (let i = cursor; i < others.length; i++) {
        this.roles.set(others[i], 'villager');
      }
    } else {
      for (let i = 0; i < this.composition.werewolves && cursor < others.length; i++) {
        this.roles.set(others[cursor++], 'werewolf');
      }
      for (let i = 0; i < this.composition.merlins && cursor < others.length; i++) {
        this.roles.set(others[cursor++], 'merlin');
      }
      while (cursor < others.length) {
        this.roles.set(others[cursor++], 'villager');
      }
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

  _allConnectedParticipantsReady() {
    const connected = this.roundParticipantIds.filter((id) => this._isPlayerConnected(id));
    if (connected.length === 0) return false;
    return connected.every((id) => this.readyPlayers.has(id));
  }

  markReady(playerId) {
    if (this.phase !== 'role_reveal') return { error: 'الان مرحله دیدن نقش‌ها نیست.' };
    if (!this.roundParticipantIds.includes(playerId)) {
      return { error: 'شما در این دور شرکت‌کننده نیستی.' };
    }

    this.readyPlayers.add(playerId);
    if (this._allConnectedParticipantsReady()) {
      this._startQuestioning();
    } else {
      this.broadcast();
    }
    return { ok: true };
  }

  forceStartQuestioning(playerId) {
    if (this.phase !== 'role_reveal') return { error: 'الان مرحله دیدن نقش‌ها نیست.' };
    if (playerId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند پرسش و پاسخ را شروع کند.' };
    }
    this._startQuestioning();
    return { ok: true };
  }

  _startQuestioning() {
    this.clearTimers();
    this.phase = 'questioning';
    const durationMs = this.questionMinutes * 60 * 1000;
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = this.phaseStartedAt + durationMs;
    this.tokens = [];
    this.tokenCounts = { yes: 0, no: 0, maybe: 0, close: 0 };
    this.wordGuessed = false;

    this.phaseTimer = setTimeout(() => {
      this._handleQuestionTimeout();
    }, durationMs);

    this.broadcast();
  }

  mayorToken(playerId, token) {
    if (this.phase !== 'questioning') return { error: 'الان زمان پرسش و پاسخ نیست.' };
    if (playerId !== this.mayorId) return { error: 'فقط شهردار می‌تواند پاسخ ثبت کند.' };
    if (!VALID_TOKENS.includes(token)) return { error: 'پاسخ نامعتبر است.' };

    if (token === 'guessed') {
      this.clearTimers();
      this.wordGuessed = true;
      this.questionElapsedSec = Math.max(
        1,
        Math.round((Date.now() - (this.phaseStartedAt || Date.now())) / 1000)
      );

      if (this.mode === 'werewords') {
        const hasMerlin = Array.from(this.roles.values()).includes('merlin');
        if (hasMerlin) {
          this._startVotePhase('vote_merlin');
        } else {
          this._resolveRound({
            outcome: 'good_word_no_merlin',
            winningSide: 'good',
            votePhase: null,
            voteRecords: [],
            voteTally: [],
            topTargetIds: [],
          });
        }
      } else {
        this._startVotePhase('vote_insider');
      }
      return { ok: true, token: 'guessed' };
    }

    this.tokenCounts[token] = (this.tokenCounts[token] || 0) + 1;
    const entry = {
      id: this.tokens.length + 1,
      token,
      at: Date.now(),
    };
    this.tokens.push(entry);
    this.broadcast({ lastToken: entry });
    return { ok: true, token };
  }

  endQuestioningTimeout(playerId) {
    if (this.phase !== 'questioning') return { error: 'الان زمان پرسش و پاسخ نیست.' };
    if (playerId !== this.room.hostId && playerId !== this.mayorId) {
      return { error: 'فقط میزبان یا شهردار می‌تواند زمان را پایان دهد.' };
    }
    this._handleQuestionTimeout();
    return { ok: true };
  }

  _handleQuestionTimeout() {
    if (this.phase !== 'questioning') return;
    this.clearTimers();
    this.wordGuessed = false;
    this.questionElapsedSec = Math.max(
      1,
      Math.round((Date.now() - (this.phaseStartedAt || Date.now())) / 1000)
    );

    if (this.mode === 'werewords') {
      this._startVotePhase('vote_werewolf');
    } else {
      this._resolveRound({
        outcome: 'insider_timeout_all_lose',
        winningSide: 'none',
        votePhase: null,
        voteRecords: [],
        voteTally: [],
        topTargetIds: [],
      });
    }
  }

  _getEligibleVoterIds(phase = this.phase) {
    if (phase === 'vote_merlin') {
      return this.roundParticipantIds.filter((id) => this.roles.get(id) === 'werewolf');
    }
    if (phase === 'vote_werewolf' || phase === 'vote_insider') {
      return [...this.roundParticipantIds];
    }
    return [];
  }

  _getValidTargetIdsForVoter(voterId, phase = this.phase) {
    if (phase === 'vote_merlin') {
      return this.roundParticipantIds.filter(
        (id) => id !== this.mayorId && this.roles.get(id) !== 'werewolf'
      );
    }
    if (phase === 'vote_werewolf' || phase === 'vote_insider') {
      return this.roundParticipantIds.filter((id) => id !== this.mayorId && id !== voterId);
    }
    return [];
  }

  _startVotePhase(votePhase) {
    this.clearTimers();
    this.phase = votePhase;
    this.votes.clear();
    this.votePreviews.clear();

    const durationMs =
      votePhase === 'vote_merlin'
        ? VOTE_MERLIN_DURATION_MS
        : votePhase === 'vote_werewolf'
        ? VOTE_WEREWOLF_DURATION_MS
        : VOTE_INSIDER_DURATION_MS;

    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = this.phaseStartedAt + durationMs;
    this.phaseTimer = setTimeout(() => {
      this._resolveVotePhase();
    }, durationMs);

    this.broadcast();
  }

  previewVote(playerId, targetId) {
    if (this.phase !== 'vote_merlin') return { error: 'پیش‌نمایش رای فقط در مرحله شکار مرلین است.' };
    const eligibleVoters = this._getEligibleVoterIds('vote_merlin');
    if (!eligibleVoters.includes(playerId)) return { error: 'فقط گرگینه‌ها می‌توانند انتخاب کنند.' };
    const validTargets = this._getValidTargetIdsForVoter(playerId, 'vote_merlin');
    if (!validTargets.includes(targetId)) return { error: 'هدف نامعتبر است.' };

    this.votePreviews.set(playerId, targetId);
    this.broadcast();
    return { ok: true, targetId };
  }

  submitVote(playerId, targetId) {
    if (!['vote_merlin', 'vote_werewolf', 'vote_insider'].includes(this.phase)) {
      return { error: 'الان مرحله رای‌گیری نیست.' };
    }
    const eligibleVoters = this._getEligibleVoterIds(this.phase);
    if (!eligibleVoters.includes(playerId)) {
      return { error: 'شما در این مرحله حق رای ندارید.' };
    }
    const validTargets = this._getValidTargetIdsForVoter(playerId, this.phase);
    if (!validTargets.includes(targetId)) {
      return { error: 'نمی‌توانید به این بازیکن رای بدهید.' };
    }

    this.votes.set(playerId, targetId);
    this.votePreviews.delete(playerId);

    const connectedVoters = eligibleVoters.filter((id) => this._isPlayerConnected(id));
    const allVoted =
      connectedVoters.length > 0 && connectedVoters.every((id) => this.votes.has(id));

    if (allVoted) {
      this._resolveVotePhase();
    } else {
      this.broadcast();
    }
    return { ok: true, targetId };
  }

  forceCloseVote(playerId) {
    if (!['vote_merlin', 'vote_werewolf', 'vote_insider'].includes(this.phase)) {
      return { error: 'الان مرحله رای‌گیری نیست.' };
    }
    if (playerId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند رای‌گیری را ببندد.' };
    }
    this._resolveVotePhase();
    return { ok: true };
  }

  _resolveVotePhase() {
    if (!['vote_merlin', 'vote_werewolf', 'vote_insider'].includes(this.phase)) return;
    this.clearTimers();

    const votePhase = this.phase;
    const countMap = new Map();
    const voteRecords = [];

    for (const [voterId, targetId] of this.votes.entries()) {
      countMap.set(targetId, (countMap.get(targetId) || 0) + 1);
      const voterPs = this.playersState.get(voterId);
      const targetPs = this.playersState.get(targetId);
      voteRecords.push({
        voterId,
        voterUsername: this._getLatestUsername(voterId, voterPs ? voterPs.username : 'guest'),
        voterRole: this.roles.get(voterId) || 'villager',
        targetId,
        targetUsername: this._getLatestUsername(targetId, targetPs ? targetPs.username : 'guest'),
        targetRole: this.roles.get(targetId) || 'villager',
      });
    }

    let maxVotes = 0;
    for (const c of countMap.values()) {
      if (c > maxVotes) maxVotes = c;
    }

    const topTargetIds = [];
    if (maxVotes > 0) {
      for (const [tid, c] of countMap.entries()) {
        if (c === maxVotes) topTargetIds.push(tid);
      }
    }

    const voteTally = Array.from(countMap.entries())
      .map(([tid, count]) => {
        const ps = this.playersState.get(tid);
        return {
          targetId: tid,
          targetUsername: this._getLatestUsername(tid, ps ? ps.username : 'guest'),
          role: this.roles.get(tid) || 'villager',
          count,
          isTop: topTargetIds.includes(tid),
        };
      })
      .sort((a, b) => b.count - a.count || a.targetUsername.localeCompare(b.targetUsername));

    let outcome;
    let winningSide;

    if (votePhase === 'vote_merlin') {
      // Evil steals the win if the top-voted target is Merlin (or all tied top targets are Merlins when 2 Merlins exist)
      const snipedMerlin =
        topTargetIds.length > 0 && topTargetIds.every((id) => this.roles.get(id) === 'merlin');
      if (snipedMerlin) {
        outcome = 'wolves_sniped_merlin';
        winningSide = 'evil';
      } else {
        outcome = 'good_protected_merlin';
        winningSide = 'good';
      }
    } else if (votePhase === 'vote_werewolf') {
      // Good wins if ANY player tied for the most votes is a Werewolf
      const caughtWolf = topTargetIds.some((id) => this.roles.get(id) === 'werewolf');
      if (caughtWolf) {
        outcome = 'villagers_caught_wolf';
        winningSide = 'good';
      } else {
        outcome = 'wolves_escaped';
        winningSide = 'evil';
      }
    } else {
      // vote_insider: Good wins ONLY if Insider alone has the highest votes; tie -> Insider escapes
      const caughtInsider =
        topTargetIds.length === 1 && this.roles.get(topTargetIds[0]) === 'insider';
      if (caughtInsider) {
        outcome = 'good_caught_insider';
        winningSide = 'good';
      } else {
        outcome = 'insider_escaped';
        winningSide = 'insider';
      }
    }

    this._resolveRound({
      outcome,
      winningSide,
      votePhase,
      voteRecords,
      voteTally,
      topTargetIds,
    });
  }

  _resolveRound({ outcome, winningSide, votePhase, voteRecords, voteTally, topTargetIds }) {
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
      } else if (winningSide === 'insider' && role === 'insider') {
        pointsAwarded = 3;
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

    const roleOrder = { mayor: 0, merlin: 1, werewolf: 2, insider: 2, villager: 3 };
    cast.sort(
      (a, b) =>
        (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9) ||
        a.username.localeCompare(b.username)
    );

    const copy = getOutcomeCopy(outcome);

    this.lastRoundResult = {
      roundNumber: this.roundNumber,
      totalRounds: this.totalRounds,
      mode: this.mode,
      secretWord: this.secretWord,
      wordGuessed: this.wordGuessed,
      questionElapsedSec: this.questionElapsedSec,
      outcome,
      winningSide,
      titleFa: copy.titleFa,
      reasonFa: copy.reasonFa,
      bannerTone: copy.bannerTone,
      votePhase,
      voteRecords,
      voteTally,
      topTargetIds,
      cast,
      tokenCounts: { ...this.tokenCounts },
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
          mode: this.mode,
          roundsPlayed: p.roundsPlayed,
          rolesPlayed: p.rolesPlayed,
        },
      };
    });

    try {
      this.hooks.onGameComplete({
        roomCode: this.room.code,
        gameType: 'werewords-insider',
        mode: this.mode,
        startedAt,
        endedAt,
        durationSeconds,
        winnerSummary: {
          mode: this.mode,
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
    this.readyPlayers.delete(removedId);
    this.votes.delete(removedId);
    this.votePreviews.delete(removedId);

    if (this.phase === 'lobby' || this.phase === 'game_over') return;

    if (this.roundParticipantIds.length < 3) {
      this._enterGameOver();
      return;
    }

    if (this.phase === 'mayor_pick' && this.mayorId === removedId) {
      this.mayorId = this.roundParticipantIds[0];
      return;
    }

    if (this.phase === 'role_reveal' && this._allConnectedParticipantsReady()) {
      this._startQuestioning();
      return;
    }

    if (['vote_merlin', 'vote_werewolf', 'vote_insider'].includes(this.phase)) {
      const eligible = this._getEligibleVoterIds(this.phase);
      const connected = eligible.filter((id) => this._isPlayerConnected(id));
      if (connected.length === 0 || connected.every((id) => this.votes.has(id))) {
        this._resolveVotePhase();
      }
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
    this.readyPlayers.clear();
    this.votes.clear();
    this.votePreviews.clear();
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
      ['mayor', 'merlin', 'werewolf', 'insider'].includes(viewerRole);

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
        hasVoted: this.votes.has(pid),
      };
    });

    // Vote phase payload (strict privacy!)
    let voteState = null;
    if (['vote_merlin', 'vote_werewolf', 'vote_insider'].includes(this.phase)) {
      const eligibleVoterIds = this._getEligibleVoterIds(this.phase);
      const viewerCanVote = eligibleVoterIds.includes(viewerId);
      const validTargetIds = viewerCanVote
        ? this._getValidTargetIdsForVoter(viewerId, this.phase)
        : [];
      const candidates = validTargetIds.map((tid) => {
        const ps = this.playersState.get(tid);
        return {
          id: tid,
          username: this._getLatestUsername(tid, ps ? ps.username : 'guest'),
        };
      });

      // Live wolf coordination ONLY shown to Werewolves during vote_merlin
      let wolfSelections = null;
      if (this.phase === 'vote_merlin' && viewerRole === 'werewolf') {
        wolfSelections = eligibleVoterIds.map((wid) => {
          const wps = this.playersState.get(wid);
          const lockedTarget = this.votes.get(wid) || null;
          const previewTarget = this.votePreviews.get(wid) || null;
          const effectiveTargetId = lockedTarget || previewTarget;
          const tps = effectiveTargetId ? this.playersState.get(effectiveTargetId) : null;
          return {
            wolfId: wid,
            wolfUsername: this._getLatestUsername(wid, wps ? wps.username : 'guest'),
            targetId: effectiveTargetId,
            targetUsername: effectiveTargetId
              ? this._getLatestUsername(effectiveTargetId, tps ? tps.username : 'guest')
              : null,
            locked: Boolean(lockedTarget),
          };
        });
      }

      voteState = {
        votePhase: this.phase,
        viewerCanVote,
        viewerVotedTargetId: this.votes.get(viewerId) || null,
        viewerPreviewTargetId: this.votePreviews.get(viewerId) || null,
        candidates,
        votedCount: eligibleVoterIds.filter((id) => this.votes.has(id)).length,
        totalVoters: eligibleVoterIds.length,
        wolfSelections,
      };
    }

    const catMeta = getCategoryMeta(this.category);

    return {
      gameType: 'werewords-insider',
      phase: this.phase,
      mode: this.mode,
      roundNumber: this.roundNumber,
      totalRounds: this.totalRounds,
      questionMinutes: this.questionMinutes,
      category: catMeta,
      composition: this.composition,
      mayorId: this.mayorId,
      mayorUsername,
      viewerIsMayor: isMayor,
      viewerIsParticipant,
      viewerRole,
      viewerAllies,
      viewerReady: this.readyPlayers.has(viewerId),
      secretWord,
      candidateWords,
      rerollsRemaining: this.phase === 'mayor_pick' && isMayor ? this.rerollsRemaining : 0,
      phaseStartedAt: this.phaseStartedAt,
      phaseEndsAt: this.phaseEndsAt,
      tokens: this.tokens.slice(-16),
      totalTokenCount: this.tokens.length,
      tokenCounts: { ...this.tokenCounts },
      wordGuessed: this.wordGuessed,
      participants: participantList,
      readyCount: this.readyPlayers.size,
      totalParticipants: this.roundParticipantIds.length,
      voteState,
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
  VOTE_MERLIN_DURATION_MS,
  VOTE_WEREWOLF_DURATION_MS,
  VOTE_INSIDER_DURATION_MS,
  getAutoWerewolfCount,
  computeRoleComposition,
};
