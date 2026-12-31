const crypto = require('crypto');

const MIN_PLAYERS = 5;
const MAX_PLAYERS = 12;
const MAX_REJECT_STREAK = 5;

const QUEST_CONFIGS = {
  // Official Avalon 5-12 player table
  5: { good: 3, evil: 2, quests: [2, 3, 2, 3, 3], twoFailsQuest4: false },
  6: { good: 4, evil: 2, quests: [2, 3, 4, 3, 4], twoFailsQuest4: false },
  7: { good: 4, evil: 3, quests: [2, 3, 3, 4, 4], twoFailsQuest4: true },
  8: { good: 5, evil: 3, quests: [3, 4, 4, 5, 5], twoFailsQuest4: true },
  9: { good: 6, evil: 3, quests: [3, 4, 4, 5, 5], twoFailsQuest4: true },
  10: { good: 6, evil: 4, quests: [3, 4, 4, 5, 5], twoFailsQuest4: true },
  11: { good: 7, evil: 4, quests: [3, 4, 5, 6, 5], twoFailsQuest4: true },
  12: { good: 8, evil: 4, quests: [4, 4, 5, 6, 6], twoFailsQuest4: true },
};

const ROLE_META = {
  merlin: {
    id: 'merlin',
    team: 'good',
    emoji: '🧙‍♂️',
    nameFa: 'مرلین',
    powerFa:
      'تمام اعضای تیم بد رو می‌شناسی (به جز موردرد اگه تو بازی باشه)! باید زیرپوستی به تیم خوب کمک کنی، اما مواظب باش خیلی تابلو راهنمایی نکنی چون آخر بازی قاتل دنبال شکار توئه!',
    winFa: '۳ ماموریت موفق بشه و آخر بازی قاتل نتونه تو رو تشخیص بده.',
    shortFa: 'همه اعضای تیم بد (جز موردرد) رو می‌شناسه ولی باید هویتش رو از قاتل مخفی نگه داره.',
    goalFa:
      'تیم بد رو می‌شناسی! زیرپوستی به تیم خوب کمک کن ولی طوری بازی نکن که قاتل هویتت رو بفهمه.',
  },
  percival: {
    id: 'percival',
    team: 'good',
    emoji: '🛡️',
    nameFa: 'پرسیوال',
    powerFa:
      'اگه مورگانا تو بازی باشه، ۲ اسم می‌بینی که یکی «مرلین واقعی» و اون یکی «مورگانا»ست (با ترتیب تصادفی)! از رفتار و رای‌هاشون بفهم کدوم مرلین واقعیه و ازش دفاع کن تا قاتل نشناستش.',
    winFa: '۳ ماموریت موفق بشه و مرلین واقعی آخر بازی از دست قاتل در امان بمونه.',
    shortFa: 'مرلین و مورگانا رو می‌بینه ولی نمی‌دونه کدوم واقعیه؛ از مرلین واقعی محافظت می‌کنه.',
    goalFa:
      'مرلین و مورگانا رو می‌بینی ولی نمی‌دونی کدوم واقعیه! مرلین واقعی رو تشخیص بده و ازش محافظت کن.',
  },
  loyal: {
    id: 'loyal',
    team: 'good',
    emoji: '⚔️',
    nameFa: 'شوالیه وفادار',
    powerFa:
      'اطلاعات مخفی شب نداری، اما قدرتت تو تحلیل رای‌ها، تیم‌های پیشنهادی و نتیجه ماموریت‌هاست! به تیم‌های مشکوک رای منفی بده و فقط وقتی مطمئنی خرابکار تو تیم نیست تایید کن.',
    winFa: '۳ ماموریت با موفقیت تموم بشه و مرلین آخر بازی شکار نشه.',
    shortFa: 'عضو وفادار تیم خوب بدون اطلاعات مخفی — با تحلیل رای‌ها و ماموریت‌ها خرابکارها رو پیدا می‌کنه.',
    goalFa:
      'با تحلیل رای‌ها و ماموریت‌ها خرابکارها رو پیدا کن و ۳ ماموریت رو با موفقیت تموم کن.',
  },
  assassin: {
    id: 'assassin',
    team: 'evil',
    emoji: '🗡️',
    nameFa: 'قاتل',
    powerFa:
      'هم‌تیمی‌های تیم بدت (جز اوبرون) رو می‌شناسی و می‌تونی تو ماموریت‌ها خرابکاری کنی. مهم‌تر از همه: اگه تیم خوب ۳ ماموریت برد، شلیک آخر دست توئه تا «مرلین» رو حدس بزنی و بازی رو بدزدی!',
    winFa: '۳ ماموریت شکست بخوره، یا ۵ رای رد متوالی بشه، یا آخر بازی مرلین رو درست شکار کنی!',
    shortFa: 'عضو تیم بد که اگه تیم خوب ۳ ماموریت ببره، آخرین شانس شکار مرلین دست اونه!',
    goalFa:
      'ماموریت‌ها رو خراب کن! اگه تیم خوب ۳ ماموریت ببره، آخرین شانس تیم بد شکار مرلین توسط توئه.',
  },
  morgana: {
    id: 'morgana',
    team: 'evil',
    emoji: '🔮',
    nameFa: 'مورگانا',
    powerFa:
      'هم‌تیمی‌های تیم بدت (جز اوبرون) رو می‌شناسی و برای «پرسیوال» دقیقاً شبیه مرلین دیده می‌شی! خودت رو جای مرلین واقعی جا بزن تا پرسیوال رو گول بزنی و اعتماد جمع رو به دست بیاری.',
    winFa: '۳ ماموریت شکست بخوره، یا ۵ رای رد متوالی بشه، یا قاتل آخر بازی مرلین رو شکار کنه!',
    shortFa: 'برای پرسیوال شبیه مرلین دیده می‌شه تا پرسیوال رو فریب بده و خودش رو جای مرلین جا بزنه.',
    goalFa:
      'برای پرسیوال شبیه مرلین به نظر می‌رسی! خودت رو جای مرلین جا بزن و تیم خوب رو گمراه کن.',
  },
  mordred: {
    id: 'mordred',
    team: 'evil',
    emoji: '🖤',
    nameFa: 'موردرد',
    powerFa:
      'هم‌تیمی‌های تیم بدت (جز اوبرون) رو می‌شناسی و برگ برنده بزرگی داری: «مرلین» اصلاً نمی‌دونه تو عضو تیم بدی! خیلی طبیعی نقش شوالیه خوب بازی کن و تو لحظه حساس ماموریت رو خراب کن.',
    winFa: '۳ ماموریت شکست بخوره، یا ۵ رای رد متوالی بشه، یا قاتل آخر بازی مرلین رو شکار کنه!',
    shortFa: 'رئیس تیم بد که از چشم مرلین کاملاً پنهانه و مرلین نمی‌شناستش!',
    goalFa:
      'از چشم مرلین پنهانی! مرلین نمی‌دونه عضو تیم بدی — از این برگ برنده برای خرابکاری استفاده کن.',
  },
  oberon: {
    id: 'oberon',
    team: 'evil',
    emoji: '👁️',
    nameFa: 'اوبرون',
    powerFa:
      'عضو تیم بدی ولی تنهایی بازی می‌کنی: نه هم‌تیمی‌های تیم بدت رو می‌بینی و نه اون‌ها می‌دونن تو عضو تیم بدی! فقط «مرلین» تو رو می‌شناسه — حواست باشه تو ماموریت‌ها زیرکانه خرابکاری کنی.',
    winFa: '۳ ماموریت شکست بخوره، یا ۵ رای رد متوالی بشه، یا قاتل آخر بازی مرلین رو شکار کنه!',
    shortFa: 'عضو تنهای تیم بد؛ هم‌تیمی‌هاش رو نمی‌بینه و اونا هم نمی‌شناسنش (ولی مرلین می‌بینتش!).',
    goalFa:
      'هم‌تیمی‌هات رو نمی‌بینی و اون‌ها هم تو رو نمی‌شناسن — ولی عضو تیم بدی و باید ماموریت‌ها رو خراب کنی!',
  },
  minion: {
    id: 'minion',
    team: 'evil',
    emoji: '😈',
    nameFa: 'خادم موردرد',
    powerFa:
      'هم‌تیمی‌های تیم بدت (جز اوبرون) رو می‌شناسی! باهاشون بی‌سروصدا هماهنگ باش، به تیم خوب شک بنداز، سرنخ بده تا مرلین لو بره و تو ماموریت‌ها خرابکاری کن.',
    winFa: '۳ ماموریت شکست بخوره، یا ۵ رای رد متوالی بشه، یا قاتل آخر بازی مرلین رو شکار کنه!',
    shortFa: 'عضو تیم بد که هم‌تیمی‌هاش رو می‌شناسه و برای شکست ماموریت‌ها و پیدا کردن مرلین تلاش می‌کنه.',
    goalFa:
      'با هم‌تیمی‌های تیم بدت هماهنگ شو، اعتماد جمع رو جلب کن و ۳ ماموریت رو به شکست بکشون.',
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

function getQuestConfig(playerCount) {
  const n = Number(playerCount);
  return QUEST_CONFIGS[n] || null;
}

function computeRoleComposition(playerCount, settings = {}) {
  const n = Number(playerCount) || 0;
  const cfg = getQuestConfig(n);
  if (!cfg) {
    return {
      valid: false,
      playerCount: n,
      goodCount: 0,
      evilCount: 0,
      quests: [],
      twoFailsQuest4: false,
      goodRoles: [],
      evilRoles: [],
      allRoles: [],
      skippedRoles: [],
    };
  }

  const usePercivalMorgana =
    typeof settings.avPercivalMorgana === 'boolean' ? settings.avPercivalMorgana : true;
  const useMordred = typeof settings.avMordred === 'boolean' ? settings.avMordred : false;
  const useOberon = typeof settings.avOberon === 'boolean' ? settings.avOberon : false;

  const goodRoles = cfg.good > 0 ? ['merlin'] : [];
  const evilRoles = cfg.evil > 0 ? ['assassin'] : [];
  const skippedRoles = [];

  if (usePercivalMorgana) {
    if (goodRoles.length < cfg.good && evilRoles.length < cfg.evil) {
      goodRoles.push('percival');
      evilRoles.push('morgana');
    } else {
      skippedRoles.push('percival', 'morgana');
    }
  }

  if (useMordred) {
    if (evilRoles.length < cfg.evil) {
      evilRoles.push('mordred');
    } else {
      skippedRoles.push('mordred');
    }
  }

  if (useOberon) {
    if (evilRoles.length < cfg.evil) {
      evilRoles.push('oberon');
    } else {
      skippedRoles.push('oberon');
    }
  }

  while (goodRoles.length < cfg.good) {
    goodRoles.push('loyal');
  }
  while (evilRoles.length < cfg.evil) {
    evilRoles.push('minion');
  }

  return {
    valid: true,
    playerCount: n,
    goodCount: cfg.good,
    evilCount: cfg.evil,
    quests: [...cfg.quests],
    twoFailsQuest4: Boolean(cfg.twoFailsQuest4),
    goodRoles,
    evilRoles,
    allRoles: [...goodRoles, ...evilRoles],
    skippedRoles,
  };
}

class AvalonGame {
  constructor(room, broadcastFn, hooks = {}) {
    this.room = room;
    this.broadcast = broadcastFn;
    this.hooks = hooks || {};

    // lobby | role_reveal | team_proposal | team_vote | vote_reveal | quest_action | quest_reveal | assassination | game_over
    this.phase = 'lobby';
    this.mode = 'teams';
    this.gameStartedAt = null;
    this.gameCompletedEmitted = false;

    // Match configuration snapshot
    this.config = null; // { good, evil, quests, twoFailsQuest4 }
    this.composition = null;
    this.activeRoleDeck = [];

    // Participants & secret assignments
    this.participantIds = [];
    this.seatOrder = []; // shuffled seating order for Leader rotation
    this.playersState = new Map(); // playerId -> { id, username, removed }
    this.roles = new Map(); // playerId -> ROLE_META[roleId]
    this.privateIntel = new Map(); // playerId -> { labelFa, noteFa, targetIds: string[] }
    this.merlinId = null;
    this.assassinId = null;

    // Phase state
    this.readyPlayers = new Set();
    this.questNumber = 0; // 1..5
    this.leaderIndex = 0;
    this.rejectStreak = 0;
    this.goodWins = 0;
    this.evilWins = 0;
    this.questOutcomes = [null, null, null, null, null]; // { passed, failCount, failsNeeded } | null

    // Proposal & voting state
    this.proposedSquadIds = [];
    this.teamVotes = new Map(); // playerId -> 'approve' | 'reject'
    this.lastVoteResult = null;
    this.currentQuestRejectedProposals = [];

    // Quest action state
    this.questCards = new Map(); // playerId -> 'success' | 'fail'
    this.lastQuestResult = null;
    this.questHistory = [];

    // Assassination & Game Over state
    this.assassinPreviewTargetId = null;
    this.assassinationResult = null;
    this.winnerTeam = null; // 'good' | 'evil'
    this.outcome = null; // 'evil_five_rejects' | 'evil_three_fails' | 'evil_assassinated_merlin' | 'good_protected_merlin'
    this.outcomeTitleFa = null;
    this.outcomeReasonFa = null;
  }

  clearTimers() {
    // Avalon is purely player-driven (no forced timers)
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

  _getCurrentLeaderId() {
    if (this.seatOrder.length === 0) return null;
    return this.seatOrder[this.leaderIndex % this.seatOrder.length];
  }

  _getRequiredSquadSize(questNum = this.questNumber) {
    if (!this.config || !Array.isArray(this.config.quests)) return 0;
    return this.config.quests[questNum - 1] || 0;
  }

  _getFailsNeeded(questNum = this.questNumber) {
    if (!this.config) return 1;
    return questNum === 4 && this.config.twoFailsQuest4 ? 2 : 1;
  }

  _advanceLeader() {
    const len = this.seatOrder.length;
    if (len === 0) return;
    for (let step = 1; step <= len; step++) {
      const candidateIdx = (this.leaderIndex + step) % len;
      const candidateId = this.seatOrder[candidateIdx];
      if (this._isPlayerConnected(candidateId)) {
        this.leaderIndex = candidateIdx;
        return;
      }
    }
    this.leaderIndex = (this.leaderIndex + 1) % len;
  }

  _buildPrivateIntel() {
    this.privateIntel.clear();
    const hasMordred = this.composition && this.composition.evilRoles.includes('mordred');
    const hasMorgana = this.composition && this.composition.evilRoles.includes('morgana');
    const hasOberon = this.composition && this.composition.evilRoles.includes('oberon');

    const allEvilExceptMordred = this.participantIds.filter((pid) => {
      const r = this.roles.get(pid);
      return r && r.team === 'evil' && r.id !== 'mordred';
    });

    const merlinAndMorgana = this.participantIds.filter((pid) => {
      const r = this.roles.get(pid);
      return r && (r.id === 'merlin' || r.id === 'morgana');
    });

    const knownEvilClub = this.participantIds.filter((pid) => {
      const r = this.roles.get(pid);
      return r && r.team === 'evil' && r.id !== 'oberon';
    });

    for (const pid of this.participantIds) {
      const role = this.roles.get(pid);
      if (!role) continue;

      if (role.id === 'merlin') {
        const hasVisibleEvil = allEvilExceptMordred.length > 0;
        this.privateIntel.set(pid, {
          labelFa: hasVisibleEvil ? '👁️ اعضای تیم بد که می‌شناسی:' : null,
          noteFa: !hasVisibleEvil
            ? 'بازیکن تیم بدی در این دست وجود ندارد.'
            : hasMordred
            ? '⚠️ یادت باشه موردرد از چشمت پنهانه و تو این لیست نیست!'
            : 'تمام اعضای تیم بد همین‌ها هستن — هویتت رو لو نده!',
          targetIds: cryptoShuffle(allEvilExceptMordred),
        });
      } else if (role.id === 'percival') {
        this.privateIntel.set(pid, {
          labelFa: hasMorgana
            ? '🔮 یکی از این دو نفر مرلین واقعیه و اون یکی مورگانا:'
            : '🧙‍♂️ مرلین واقعی اینجاست:',
          noteFa: hasMorgana
            ? 'ترتیب کاملاً تصادفیه! از رفتارشون بفهم کدوم مرلین واقعیه.'
            : 'از مرلین محافظت کن و نذار قاتل بشناستش!',
          targetIds: cryptoShuffle(merlinAndMorgana),
        });
      } else if (role.id === 'oberon') {
        this.privateIntel.set(pid, {
          labelFa: null,
          noteFa: 'هم‌تیمی‌هات رو نمی‌بینی و اون‌ها هم تو رو نمی‌شناسن — ولی عضو تیم بدی!',
          targetIds: [],
        });
      } else if (role.team === 'evil') {
        const allies = knownEvilClub.filter((otherId) => otherId !== pid);
        this.privateIntel.set(pid, {
          labelFa: allies.length > 0 ? '🤝 هم‌تیمی‌های تیم بدت:' : null,
          noteFa: hasOberon
            ? '⚠️ اوبرون هم عضو تیم بده ولی نه تو اون رو می‌شناسی نه اون تو رو!'
            : allies.length === 0
            ? 'هم‌تیمی شناخته‌شده‌ای نداری (احتمالاً هم‌تیمی تو اوبرونه!).'
            : 'با هم‌تیمی‌هات زیرپوستی هماهنگ باش!',
          targetIds: cryptoShuffle(allies),
        });
      } else {
        // Loyal Servant
        this.privateIntel.set(pid, {
          labelFa: null,
          noteFa: 'اطلاعات مخفی نداری — به رای‌ها، انتخاب تیم‌ها و نتیجه ماموریت‌ها دقت کن!',
          targetIds: [],
        });
      }
    }
  }

  startGame() {
    this.clearTimers();
    const players = this.room.getActivePlayers();
    if (players.length < MIN_PLAYERS) {
      return {
        error: `برای شروع بازی آوالون حداقل ${MIN_PLAYERS} بازیکن لازم است (الان ${players.length} نفر در اتاق هستند).`,
      };
    }
    if (players.length > MAX_PLAYERS) {
      return {
        error: `حداکثر ${MAX_PLAYERS} بازیکن می‌توانند در آوالون شرکت کنند.`,
      };
    }

    const comp = computeRoleComposition(players.length, this.room.settings || {});
    if (!comp.valid) {
      return { error: 'تعداد بازیکنان برای آوالون معتبر نیست.' };
    }

    this.gameStartedAt = Date.now();
    this.gameCompletedEmitted = false;
    this.config = getQuestConfig(players.length);
    this.composition = comp;
    this.activeRoleDeck = comp.allRoles.map((rid) => ({
      id: ROLE_META[rid].id,
      team: ROLE_META[rid].team,
      emoji: ROLE_META[rid].emoji,
      nameFa: ROLE_META[rid].nameFa,
      shortFa: ROLE_META[rid].shortFa,
    }));

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    this.participantIds = players.map((p) => p.id);
    this.playersState.clear();
    for (const p of players) {
      p.waitingForNextRound = false;
      p.joinedGameAt = this.gameStartedAt;
      this.playersState.set(p.id, {
        id: p.id,
        username: p.username || p.name,
        removed: false,
      });
    }

    // Unbiased Fisher-Yates shuffle using crypto.randomInt
    const shuffledRoles = cryptoShuffle(comp.allRoles);
    const shuffledSeats = cryptoShuffle(this.participantIds);
    this.seatOrder = shuffledSeats;
    this.leaderIndex = 0;

    // Prefer a connected player as first Leader if seat 0 happened to be offline
    if (this.seatOrder.length > 0 && !this._isPlayerConnected(this.seatOrder[0])) {
      const firstOnlineIdx = this.seatOrder.findIndex((id) => this._isPlayerConnected(id));
      if (firstOnlineIdx !== -1) this.leaderIndex = firstOnlineIdx;
    }

    this.roles.clear();
    this.merlinId = null;
    this.assassinId = null;
    this.participantIds.forEach((pid, idx) => {
      const roleId = shuffledRoles[idx];
      const meta = ROLE_META[roleId];
      this.roles.set(pid, meta);
      if (roleId === 'merlin') this.merlinId = pid;
      if (roleId === 'assassin') this.assassinId = pid;
    });

    this._buildPrivateIntel();

    // Reset match progress
    this.readyPlayers.clear();
    this.questNumber = 1;
    this.rejectStreak = 0;
    this.goodWins = 0;
    this.evilWins = 0;
    this.questOutcomes = [null, null, null, null, null];
    this.proposedSquadIds = [];
    this.teamVotes.clear();
    this.lastVoteResult = null;
    this.currentQuestRejectedProposals = [];
    this.questCards.clear();
    this.lastQuestResult = null;
    this.questHistory = [];
    this.assassinPreviewTargetId = null;
    this.assassinationResult = null;
    this.winnerTeam = null;
    this.outcome = null;
    this.outcomeTitleFa = null;
    this.outcomeReasonFa = null;

    this.phase = 'role_reveal';
    this.broadcast();
    return { ok: true };
  }

  // --- Phase 1: role_reveal ---
  _areAllConnectedReady() {
    const connected = this.participantIds.filter((id) => this._isPlayerConnected(id));
    if (connected.length === 0) return false;
    return connected.every((id) => this.readyPlayers.has(id));
  }

  markReady(playerId) {
    if (this.phase !== 'role_reveal') {
      return { error: 'الان مرحله دیدن نقش‌ها نیست.' };
    }
    if (!this.participantIds.includes(playerId)) {
      return { error: 'شما در این دست تماشاچی هستید.' };
    }

    this.readyPlayers.add(playerId);
    if (this._areAllConnectedReady()) {
      this._enterTeamProposal();
      return { ok: true, startedQuests: true };
    }

    this.broadcast();
    return { ok: true };
  }

  startQuests(requesterId) {
    if (this.phase !== 'role_reveal') {
      return { error: 'الان مرحله شروع ماموریت‌ها نیست.' };
    }
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند ماموریت اول را دستی شروع کند.' };
    }
    this._enterTeamProposal();
    return { ok: true };
  }

  // --- Phase 2: team_proposal ---
  _enterTeamProposal() {
    this.phase = 'team_proposal';
    this.proposedSquadIds = [];
    this.teamVotes.clear();
    this.lastVoteResult = null;
    this.questCards.clear();
    this.lastQuestResult = null;
    this.broadcast();
  }

  togglePick(playerId, targetId) {
    if (this.phase !== 'team_proposal') {
      return { error: 'الان مرحله انتخاب تیم ماموریت نیست.' };
    }
    if (playerId !== this._getCurrentLeaderId()) {
      return { error: 'فقط رهبر فعلی ماموریت می‌تواند اعضای تیم را انتخاب کند.' };
    }
    if (!this.participantIds.includes(targetId)) {
      return { error: 'بازیکن انتخاب‌شده معتبر نیست.' };
    }
    const targetPs = this.playersState.get(targetId);
    if (targetPs && targetPs.removed) {
      return { error: 'این بازیکن از اتاق حذف شده است.' };
    }

    const idx = this.proposedSquadIds.indexOf(targetId);
    if (idx !== -1) {
      this.proposedSquadIds.splice(idx, 1);
      this.broadcast();
      return { ok: true, selected: false };
    }

    const required = this._getRequiredSquadSize();
    if (this.proposedSquadIds.length >= required) {
      return {
        error: `تیم این ماموریت فقط ${required} نفره است! برای تغییر، اول یکی از انتخاب‌ها را بردار.`,
      };
    }

    this.proposedSquadIds.push(targetId);
    this.broadcast();
    return { ok: true, selected: true };
  }

  submitTeam(playerId) {
    if (this.phase !== 'team_proposal') {
      return { error: 'الان مرحله ارسال تیم نیست.' };
    }
    if (playerId !== this._getCurrentLeaderId()) {
      return { error: 'فقط رهبر فعلی ماموریت می‌تواند تیم را برای رای‌گیری بفرستد.' };
    }
    const required = this._getRequiredSquadSize();
    if (this.proposedSquadIds.length !== required) {
      return { error: `برای این ماموریت باید دقیقاً ${required} بازیکن انتخاب کنی.` };
    }

    this.teamVotes.clear();
    this.lastVoteResult = null;
    this.phase = 'team_vote';
    this.broadcast();
    return { ok: true };
  }

  skipLeader(requesterId, expectedLeaderId) {
    if (this.phase !== 'team_proposal') {
      return { ok: false, ignored: true };
    }
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند رهبری را منتقل کند.' };
    }
    const currentLeaderId = this._getCurrentLeaderId();
    if (expectedLeaderId && expectedLeaderId !== currentLeaderId) {
      return { ok: false, ignored: true, stale: true };
    }
    this.proposedSquadIds = [];
    this._advanceLeader();
    this.broadcast();
    return { ok: true, leaderId: this._getCurrentLeaderId() };
  }

  // --- Phase 3: team_vote ---
  _haveAllConnectedVoted() {
    const connected = this.participantIds.filter((id) => this._isPlayerConnected(id));
    if (connected.length === 0) return false;
    return connected.every((id) => this.teamVotes.has(id));
  }

  submitTeamVote(playerId, vote) {
    if (this.phase !== 'team_vote') {
      return { error: 'الان مرحله رای‌گیری تیم نیست.' };
    }
    if (!this.participantIds.includes(playerId)) {
      return { error: 'شما در این دست حق رای نداری.' };
    }
    if (vote !== 'approve' && vote !== 'reject') {
      return { error: 'رای نامعتبر است.' };
    }
    if (this.teamVotes.has(playerId)) {
      return { error: 'رایت قبلاً ثبت شده است.' };
    }

    this.teamVotes.set(playerId, vote);
    if (this._haveAllConnectedVoted()) {
      this._resolveTeamVote();
      return { ok: true, resolved: true };
    }

    this.broadcast();
    return { ok: true };
  }

  closeVote(requesterId) {
    if (this.phase !== 'team_vote') {
      return { error: 'الان مرحله رای‌گیری نیست.' };
    }
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند رای‌گیری را ببندد.' };
    }
    this._resolveTeamVote();
    return { ok: true };
  }

  _resolveTeamVote() {
    if (this.phase !== 'team_vote') return;

    let approves = 0;
    let rejects = 0;
    const votesList = this.seatOrder.map((pid) => {
      const v = this.teamVotes.get(pid) || null;
      if (v === 'approve') approves += 1;
      else if (v === 'reject') rejects += 1;
      return {
        id: pid,
        username: this._getLatestUsername(pid, 'guest'),
        vote: v, // 'approve' | 'reject' | null (offline/absent)
      };
    });

    const approved = approves > rejects;
    const leaderId = this._getCurrentLeaderId();
    const leaderUsername = this._getLatestUsername(leaderId, 'guest');
    const squadUsernames = this.proposedSquadIds.map((pid) => this._getLatestUsername(pid, 'guest'));

    if (approved) {
      this.rejectStreak = 0;
    } else {
      this.rejectStreak += 1;
      this.currentQuestRejectedProposals.push({
        attempt: this.rejectStreak,
        leaderId,
        leaderUsername,
        squadUsernames,
        approves,
        rejects,
        votes: votesList,
      });
    }

    const fiveRejectsLoss = !approved && this.rejectStreak >= MAX_REJECT_STREAK;

    this.lastVoteResult = {
      questNumber: this.questNumber,
      leaderId,
      leaderUsername,
      squadIds: [...this.proposedSquadIds],
      squadUsernames,
      approves,
      rejects,
      approved,
      rejectStreak: this.rejectStreak,
      fiveRejectsLoss,
      votes: votesList,
    };

    this.phase = 'vote_reveal';
    this.broadcast();
  }

  // --- Phase 4: vote_reveal ---
  continueAfterVote(requesterId) {
    if (this.phase !== 'vote_reveal') {
      return { ok: false, ignored: true };
    }
    const leaderId = this._getCurrentLeaderId();
    if (requesterId !== this.room.hostId && requesterId !== leaderId) {
      return { error: 'فقط میزبان یا رهبر فعلی می‌تواند بازی را ادامه دهد.' };
    }

    const res = this.lastVoteResult;
    if (!res) return { error: 'نتیجه رای‌گیری موجود نیست.' };

    if (res.approved) {
      this.questCards.clear();
      this.lastQuestResult = null;
      this.phase = 'quest_action';
      this.broadcast();
      return { ok: true, nextPhase: 'quest_action' };
    }

    if (this.rejectStreak >= MAX_REJECT_STREAK) {
      this._enterGameOver('evil', 'evil_five_rejects');
      return { ok: true, nextPhase: 'game_over' };
    }

    this._advanceLeader();
    this._enterTeamProposal();
    return { ok: true, nextPhase: 'team_proposal' };
  }

  // --- Phase 5: quest_action ---
  submitQuestCard(playerId, card) {
    if (this.phase !== 'quest_action') {
      return { error: 'الان مرحله انجام ماموریت نیست.' };
    }
    if (!this.proposedSquadIds.includes(playerId)) {
      return { error: 'شما عضو تیم این ماموریت نیستی.' };
    }
    if (card !== 'success' && card !== 'fail') {
      return { error: 'کارت ماموریت نامعتبر است.' };
    }
    if (this.questCards.has(playerId)) {
      return { error: 'کارتت قبلاً ثبت شده است.' };
    }

    const role = this.roles.get(playerId);
    // HARD SERVER GUARD: Good players can NEVER submit 'fail'
    if (role && role.team === 'good' && card === 'fail') {
      return { error: 'اعضای تیم خوب فقط می‌توانند کارت «موفقیت» ثبت کنند!' };
    }

    this.questCards.set(playerId, card);

    if (this.questCards.size >= this.proposedSquadIds.length) {
      this._resolveQuest();
      return { ok: true, resolved: true };
    }

    this.broadcast();
    return { ok: true };
  }

  forceCompleteQuest(requesterId) {
    if (this.phase !== 'quest_action') {
      return { error: 'الان مرحله انجام ماموریت نیست.' };
    }
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند ماموریت را دستی تکمیل کند.' };
    }

    // Default any missing (offline/AFK) squad members to 'success'
    for (const pid of this.proposedSquadIds) {
      if (!this.questCards.has(pid)) {
        this.questCards.set(pid, 'success');
      }
    }
    this._resolveQuest();
    return { ok: true };
  }

  _resolveQuest() {
    if (this.phase !== 'quest_action') return;

    const rawCards = [];
    let successCount = 0;
    let failCount = 0;

    for (const pid of this.proposedSquadIds) {
      const c = this.questCards.get(pid) === 'fail' ? 'fail' : 'success';
      rawCards.push(c);
      if (c === 'fail') failCount += 1;
      else successCount += 1;
    }

    // Anonymously shuffled cards — ZERO link to player IDs!
    const shuffledCards = cryptoShuffle(rawCards);
    const failsNeeded = this._getFailsNeeded(this.questNumber);
    const passed = failCount < failsNeeded;

    if (passed) this.goodWins += 1;
    else this.evilWins += 1;

    this.questOutcomes[this.questNumber - 1] = {
      passed,
      failCount,
      failsNeeded,
      successCount,
    };

    const leaderId = this._getCurrentLeaderId();
    const leaderUsername = this._getLatestUsername(leaderId, 'guest');
    const squadUsernames = this.proposedSquadIds.map((pid) => this._getLatestUsername(pid, 'guest'));
    const approvedVotes = this.lastVoteResult ? this.lastVoteResult.votes : [];

    const historyEntry = {
      questNumber: this.questNumber,
      leaderId,
      leaderUsername,
      squadIds: [...this.proposedSquadIds],
      squadUsernames,
      votes: approvedVotes.map((v) => ({
        id: v.id,
        username: v.username,
        vote: v.vote,
      })),
      successCount,
      failCount,
      failsNeeded,
      passed,
      rejectedProposals: [...this.currentQuestRejectedProposals],
    };
    this.questHistory.push(historyEntry);

    this.lastQuestResult = {
      questNumber: this.questNumber,
      leaderUsername,
      squadUsernames,
      cards: shuffledCards,
      successCount,
      failCount,
      failsNeeded,
      passed,
      goodWins: this.goodWins,
      evilWins: this.evilWins,
      nextAction:
        this.evilWins >= 3
          ? 'evil_wins'
          : this.goodWins >= 3
          ? this.assassinId
            ? 'assassination'
            : 'good_wins'
          : 'next_quest',
    };

    this.phase = 'quest_reveal';
    this.broadcast();
  }

  // --- Phase 6: quest_reveal ---
  nextQuest(requesterId) {
    if (this.phase !== 'quest_reveal') {
      return { ok: false, ignored: true };
    }
    const leaderId = this._getCurrentLeaderId();
    if (requesterId !== this.room.hostId && requesterId !== leaderId) {
      return { error: 'فقط میزبان یا رهبر فعلی می‌تواند ادامه دهد.' };
    }

    if (this.evilWins >= 3) {
      this._enterGameOver('evil', 'evil_three_fails');
      return { ok: true, nextPhase: 'game_over' };
    }

    if (this.goodWins >= 3) {
      if (this.assassinId) {
        this._enterAssassination();
        return { ok: true, nextPhase: 'assassination' };
      }
      this._enterGameOver('good', 'good_protected_merlin');
      return { ok: true, nextPhase: 'game_over' };
    }

    this.questNumber += 1;
    this.rejectStreak = 0;
    this.currentQuestRejectedProposals = [];
    this._advanceLeader();
    this._enterTeamProposal();
    return { ok: true, nextPhase: 'team_proposal' };
  }

  // --- Phase 7: assassination ---
  _enterAssassination() {
    this.phase = 'assassination';
    this.assassinPreviewTargetId = null;
    this.assassinationResult = null;
    this.broadcast();
  }

  _getAssassinationAuthorizedIds() {
    if (this.assassinId && this._isPlayerConnected(this.assassinId)) {
      return { actorIds: [this.assassinId], fallbackActive: false };
    }

    // Assassin offline: fallback to connected non-Oberon Evil teammates
    const connectedKnownEvil = this.participantIds.filter((pid) => {
      const r = this.roles.get(pid);
      return r && r.team === 'evil' && r.id !== 'oberon' && this._isPlayerConnected(pid);
    });
    if (connectedKnownEvil.length > 0) {
      return { actorIds: connectedKnownEvil, fallbackActive: true };
    }

    // Next fallback: connected Oberon
    const connectedAnyEvil = this.participantIds.filter((pid) => {
      const r = this.roles.get(pid);
      return r && r.team === 'evil' && this._isPlayerConnected(pid);
    });
    if (connectedAnyEvil.length > 0) {
      return { actorIds: connectedAnyEvil, fallbackActive: true };
    }

    // Final fallback: Host so the room can NEVER deadlock!
    return { actorIds: [this.room.hostId], fallbackActive: true };
  }

  _getEligibleAssassinationTargetIds(actorId) {
    // Cannot pick known Evil teammates (assassin, morgana, mordred, minion);
    // CAN pick Oberon or any Good player (exclude actorId only if actor is Evil,
    // so if all Evil players disconnect and Host happens to be Merlin, Merlin remains targetable).
    const actorRole = this.roles.get(actorId);
    const actorIsEvil = Boolean(actorRole && actorRole.team === 'evil');
    return this.participantIds.filter((pid) => {
      if (actorIsEvil && pid === actorId) return false;
      const r = this.roles.get(pid);
      if (!r) return false;
      return r.team === 'good' || r.id === 'oberon';
    });
  }

  previewAssassinate(playerId, targetId) {
    if (this.phase !== 'assassination') {
      return { error: 'الان مرحله ترور مرلین نیست.' };
    }
    const { actorIds } = this._getAssassinationAuthorizedIds();
    if (!actorIds.includes(playerId)) {
      return { error: 'الان فقط قاتل می‌تواند هدف را انتخاب کند.' };
    }
    const eligible = this._getEligibleAssassinationTargetIds(playerId);
    if (!eligible.includes(targetId)) {
      return { error: 'این بازیکن نمی‌تواند هدف ترور باشد.' };
    }

    this.assassinPreviewTargetId = targetId;
    this.broadcast();
    return { ok: true };
  }

  submitAssassinate(playerId, targetId) {
    if (this.phase !== 'assassination') {
      return { error: 'الان مرحله ترور مرلین نیست.' };
    }
    const { actorIds } = this._getAssassinationAuthorizedIds();
    if (!actorIds.includes(playerId)) {
      return { error: 'فقط قاتل می‌تواند حکم ترور را نهایی کند.' };
    }
    const eligible = this._getEligibleAssassinationTargetIds(playerId);
    if (!eligible.includes(targetId)) {
      return { error: 'این بازیکن نمی‌تواند هدف ترور باشد.' };
    }

    const targetRole = this.roles.get(targetId);
    const targetWasMerlin = Boolean(targetRole && targetRole.id === 'merlin');

    this.assassinPreviewTargetId = targetId;
    this.assassinationResult = {
      assassinId: this.assassinId,
      assassinUsername: this._getLatestUsername(this.assassinId, 'guest'),
      assassinatedById: playerId,
      assassinatedByUsername: this._getLatestUsername(playerId, 'guest'),
      targetId,
      targetUsername: this._getLatestUsername(targetId, 'guest'),
      targetRole: targetRole
        ? { id: targetRole.id, emoji: targetRole.emoji, nameFa: targetRole.nameFa }
        : null,
      targetWasMerlin,
    };

    if (targetWasMerlin) {
      this._enterGameOver('evil', 'evil_assassinated_merlin');
    } else {
      this._enterGameOver('good', 'good_protected_merlin');
    }

    return { ok: true, targetWasMerlin };
  }

  // --- Phase 8: game_over ---
  _enterGameOver(winnerTeam, outcome) {
    this.clearTimers();
    this.phase = 'game_over';
    this.winnerTeam = winnerTeam;
    this.outcome = outcome;

    const merlinName = this.merlinId ? `@${this._getLatestUsername(this.merlinId, 'guest')}` : 'مرلین';
    const targetName =
      this.assassinationResult && this.assassinationResult.targetUsername
        ? `@${this.assassinationResult.targetUsername}`
        : '';

    if (outcome === 'evil_five_rejects') {
      this.outcomeTitleFa = '🔴 پیروزی تیم بد!';
      this.outcomeReasonFa = '۵ تیم ماموریت پشت‌سرهم رد شد و قلمرو آوالون به آشوب کشیده شد!';
    } else if (outcome === 'evil_three_fails') {
      this.outcomeTitleFa = '🔴 پیروزی تیم بد!';
      this.outcomeReasonFa = 'خرابکارها ۳ ماموریت رو با شکست روبه‌رو کردن و برنده شدن!';
    } else if (outcome === 'evil_assassinated_merlin') {
      this.outcomeTitleFa = '🔴 پیروزی تیم بد! (شکار مرلین)';
      this.outcomeReasonFa = `تیم خوب ۳ ماموریت برد، ولی قاتل با هوشمندی مرلین (${merlinName}) رو شکار کرد!`;
    } else {
      this.outcomeTitleFa = '🔵 پیروزی تیم خوب!';
      this.outcomeReasonFa = targetName
        ? `تیم خوب ۳ ماموریت برد و قاتل به اشتباه ${targetName} رو انتخاب کرد — مرلین (${merlinName}) در امان ماند!`
        : `تیم خوب ۳ ماموریت برد و مرلین (${merlinName}) در امان ماند!`;
    }

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    this._emitGameComplete();
    this.broadcast();
  }

  _emitGameComplete() {
    if (this.gameCompletedEmitted) return;
    this.gameCompletedEmitted = true;
    if (!this.hooks || typeof this.hooks.onGameComplete !== 'function') return;

    const endedAt = Date.now();
    const startedAt = this.gameStartedAt || endedAt;
    const durationSeconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
    const allowWin = this.participantIds.length >= 2;

    const participants = this.participantIds.map((pid) => {
      const role = this.roles.get(pid);
      const rp = this.room.players.get(pid);
      const ps = this.playersState.get(pid);
      const username = this._getLatestUsername(pid, ps ? ps.username : 'guest');
      const playerStart = (rp && rp.joinedGameAt) || startedAt;
      const secondsPlayed = Math.max(0, Math.round((endedAt - playerStart) / 1000));
      const team = role ? role.team : 'good';
      const won = Boolean(allowWin && team === this.winnerTeam);

      return {
        playerId: pid,
        username,
        displayName: username,
        team,
        score: won ? 10 : 0,
        won,
        secondsPlayed,
        metrics: {
          role: role ? role.id : 'loyal',
          team,
          outcome: this.outcome,
          goodWins: this.goodWins,
          evilWins: this.evilWins,
        },
      };
    });

    try {
      this.hooks.onGameComplete({
        roomCode: this.room.code,
        gameType: 'avalon',
        mode: 'teams',
        startedAt,
        endedAt,
        durationSeconds,
        winnerSummary: {
          mode: 'teams',
          winnerTeam: this.winnerTeam,
          outcome: this.outcome,
          goodWins: this.goodWins,
          evilWins: this.evilWins,
          winnerNames: participants.filter((p) => p.won).map((p) => p.username),
        },
        participants,
      });
    } catch (_) {}
  }

  // --- Disconnect & Removal Resilience ---
  onPlayerDisconnected(_playerId) {
    if (this.phase === 'role_reveal') {
      if (this._areAllConnectedReady()) {
        this._enterTeamProposal();
      }
      return;
    }

    if (this.phase === 'team_vote') {
      if (this.teamVotes.size > 0 && this._haveAllConnectedVoted()) {
        this._resolveTeamVote();
      }
    }
  }

  onPlayerRemoved(removedId) {
    const ps = this.playersState.get(removedId);
    if (ps) ps.removed = true;
    this.readyPlayers.delete(removedId);

    if (this.phase === 'lobby' || this.phase === 'game_over') return;

    if (this.phase === 'role_reveal' && this._areAllConnectedReady()) {
      this._enterTeamProposal();
    } else if (this.phase === 'team_proposal') {
      this.proposedSquadIds = this.proposedSquadIds.filter((id) => id !== removedId);
      if (this._getCurrentLeaderId() === removedId) {
        this.proposedSquadIds = [];
        this._advanceLeader();
      }
      this.broadcast();
    } else if (
      this.phase === 'team_vote' &&
      this.teamVotes.size > 0 &&
      this._haveAllConnectedVoted()
    ) {
      this._resolveTeamVote();
    }
  }

  returnToLobby(requesterId) {
    if (requesterId !== this.room.hostId) return;
    this.clearTimers();
    this.phase = 'lobby';
    this.participantIds = [];
    this.seatOrder = [];
    this.playersState.clear();
    this.roles.clear();
    this.privateIntel.clear();
    this.merlinId = null;
    this.assassinId = null;
    this.readyPlayers.clear();
    this.questNumber = 0;
    this.leaderIndex = 0;
    this.rejectStreak = 0;
    this.goodWins = 0;
    this.evilWins = 0;
    this.questOutcomes = [null, null, null, null, null];
    this.proposedSquadIds = [];
    this.teamVotes.clear();
    this.lastVoteResult = null;
    this.currentQuestRejectedProposals = [];
    this.questCards.clear();
    this.lastQuestResult = null;
    this.questHistory = [];
    this.assassinPreviewTargetId = null;
    this.assassinationResult = null;
    this.winnerTeam = null;
    this.outcome = null;
    this.outcomeTitleFa = null;
    this.outcomeReasonFa = null;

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
    const leaderId = !isLobby ? this._getCurrentLeaderId() : null;
    const leaderUsername = leaderId ? this._getLatestUsername(leaderId, 'guest') : null;
    const leaderConnected = leaderId ? this._isPlayerConnected(leaderId) : false;

    // 1. STRICT PRIVACY: Viewer's own role & own private intel ONLY
    let viewerRole = null;
    let viewerIntel = null;
    if (viewerIsParticipant && this.roles.has(viewerId)) {
      const r = this.roles.get(viewerId);
      viewerRole = {
        id: r.id,
        team: r.team,
        emoji: r.emoji,
        nameFa: r.nameFa,
        powerFa: r.powerFa,
        winFa: r.winFa,
        shortFa: r.shortFa,
        goalFa: r.goalFa,
      };
      const rawIntel = this.privateIntel.get(viewerId);
      if (rawIntel) {
        viewerIntel = {
          labelFa: rawIntel.labelFa,
          noteFa: rawIntel.noteFa,
          players: rawIntel.targetIds.map((tid) => ({
            id: tid,
            username: this._getLatestUsername(tid, 'guest'),
          })),
        };
      }
    }

    // 2. Quest Track (5 quests)
    const questTrack =
      this.config && Array.isArray(this.config.quests)
        ? this.config.quests.map((size, idx) => {
            const qNum = idx + 1;
            const out = this.questOutcomes[idx];
            return {
              questNumber: qNum,
              squadSize: size,
              failsNeeded: this._getFailsNeeded(qNum),
              status: out
                ? out.passed
                  ? 'good'
                  : 'evil'
                : qNum === this.questNumber && !isLobby && !isGameOver
                ? 'current'
                : 'pending',
              failCount: out ? out.failCount : null,
            };
          })
        : [];

    // 3. Public participants list (NO secret roles, NO secret votes, NO quest cards!)
    const participants = this.seatOrder.map((pid) => {
      const connected = this._isPlayerConnected(pid);
      const inSquad = this.proposedSquadIds.includes(pid);
      return {
        id: pid,
        username: this._getLatestUsername(pid, 'guest'),
        connected,
        isHost: pid === this.room.hostId,
        isLeader: pid === leaderId,
        ready: this.readyPlayers.has(pid),
        inSquad,
        hasVoted: this.teamVotes.has(pid),
        hasSubmittedQuest: this.phase === 'quest_action' && inSquad && this.questCards.has(pid),
      };
    });

    const connectedParticipantsCount = participants.filter((p) => p.connected).length;
    const connectedReadyCount = participants.filter((p) => p.connected && p.ready).length;
    const connectedVotesCount = participants.filter((p) => p.connected && p.hasVoted).length;

    const viewerInSquad = viewerIsParticipant && this.proposedSquadIds.includes(viewerId);
    const viewerCanPlayFail = Boolean(viewerRole && viewerRole.team === 'evil');
    const squadHasOfflinePending =
      this.phase === 'quest_action' &&
      this.proposedSquadIds.some((pid) => !this.questCards.has(pid) && !this._isPlayerConnected(pid));

    // 4. Assassination state (never leak Evil teammates to Good players!)
    let assassination = null;
    if (this.phase === 'assassination') {
      const { actorIds, fallbackActive } = this._getAssassinationAuthorizedIds();
      const viewerCanAssassinate = actorIds.includes(viewerId);
      assassination = {
        assassinId: this.assassinId,
        assassinUsername: this._getLatestUsername(this.assassinId, 'guest'),
        assassinConnected: this._isPlayerConnected(this.assassinId),
        fallbackActive,
        viewerCanAssassinate,
        previewTargetId: this.assassinPreviewTargetId,
        previewTargetUsername: this.assassinPreviewTargetId
          ? this._getLatestUsername(this.assassinPreviewTargetId, 'guest')
          : null,
        eligibleTargetIds: viewerCanAssassinate
          ? this._getEligibleAssassinationTargetIds(viewerId)
          : [],
      };
    } else if (isGameOver && this.assassinationResult) {
      assassination = { ...this.assassinationResult };
    }

    // 5. Full Cast Reveal ONLY on game_over
    const fullCast = isGameOver
      ? this.seatOrder.map((pid) => {
          const r = this.roles.get(pid) || ROLE_META.loyal;
          return {
            id: pid,
            username: this._getLatestUsername(pid, 'guest'),
            roleId: r.id,
            roleEmoji: r.emoji,
            roleNameFa: r.nameFa,
            team: r.team,
            won: r.team === this.winnerTeam,
            connected: this._isPlayerConnected(pid),
          };
        })
      : [];

    return {
      gameType: 'avalon',
      phase: this.phase,
      mode: 'teams',
      questNumber: this.questNumber,
      requiredSquadSize: this._getRequiredSquadSize(),
      currentFailsNeeded: this._getFailsNeeded(),
      twoFailsQuest4: Boolean(this.config && this.config.twoFailsQuest4),
      rejectStreak: this.rejectStreak,
      maxRejectStreak: MAX_REJECT_STREAK,
      goodWins: this.goodWins,
      evilWins: this.evilWins,
      goodCount: this.config ? this.config.good : 0,
      evilCount: this.config ? this.config.evil : 0,
      activeRoleDeck: this.activeRoleDeck,
      questTrack,
      leaderId,
      leaderUsername,
      leaderConnected,
      proposedSquadIds: [...this.proposedSquadIds],
      proposedSquadUsernames: this.proposedSquadIds.map((pid) =>
        this._getLatestUsername(pid, 'guest')
      ),
      participants,
      connectedParticipantsCount,
      readyCount: this.readyPlayers.size,
      connectedReadyCount,
      votesCount: this.teamVotes.size,
      connectedVotesCount,
      questSubmittedCount: this.phase === 'quest_action' ? this.questCards.size : 0,
      squadHasOfflinePending,
      viewerIsParticipant,
      viewerRole,
      viewerIntel,
      viewerReady: this.readyPlayers.has(viewerId),
      viewerIsLeader: viewerIsParticipant && viewerId === leaderId,
      viewerVote:
        this.phase === 'team_vote' && this.teamVotes.has(viewerId)
          ? this.teamVotes.get(viewerId)
          : null,
      viewerInSquad,
      viewerCanPlayFail,
      viewerQuestCard:
        this.phase === 'quest_action' && this.questCards.has(viewerId)
          ? this.questCards.get(viewerId)
          : null,
      lastVoteResult: this.phase === 'vote_reveal' ? this.lastVoteResult : null,
      lastQuestResult: this.phase === 'quest_reveal' ? this.lastQuestResult : null,
      questHistory: this.questHistory,
      currentQuestRejectedProposals: this.currentQuestRejectedProposals,
      assassination,
      winnerTeam: isGameOver ? this.winnerTeam : null,
      outcome: isGameOver ? this.outcome : null,
      outcomeTitleFa: isGameOver ? this.outcomeTitleFa : null,
      outcomeReasonFa: isGameOver ? this.outcomeReasonFa : null,
      fullCast,
    };
  }
}

module.exports = {
  AvalonGame,
  MIN_PLAYERS,
  MAX_PLAYERS,
  MAX_REJECT_STREAK,
  QUEST_CONFIGS,
  ROLE_META,
  computeRoleComposition,
  buildRoleDistribution: computeRoleComposition,
  getQuestConfig,
};
