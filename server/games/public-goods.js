const STARTING_COINS = 20;
const BAILOUT_FLOOR = 5;
const LATE_JOIN_MIN_COINS = 10;
const INITIAL_FLOOR_PERCENT = 0.35;
const INITIAL_CEILING_PERCENT = 0.70;

function roundPct(p) {
  return Math.round(Number(p) * 100) / 100;
}

function computeMedian(values) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Adaptive Bubble Pot window shift based on the previous round's outcome.
 */
function adaptWindowPercents(floorPercent, ceilingPercent, lastOutcome) {
  let f = roundPct(floorPercent);
  let c = roundPct(ceilingPercent);

  if (lastOutcome === 'under_floor') {
    f = Math.max(0.25, roundPct(f - 0.05));
    c = Math.max(roundPct(f + 0.25), roundPct(c - 0.05));
  } else if (lastOutcome === 'bubble_burst') {
    c = Math.max(roundPct(f + 0.22), roundPct(c - 0.05));
  } else if (lastOutcome === 'sweet_spot') {
    f = Math.min(0.48, roundPct(f + 0.03));
    c = Math.max(roundPct(f + 0.22), roundPct(c - 0.03));
  }

  return {
    floorPercent: roundPct(f),
    ceilingPercent: roundPct(c),
  };
}

function getRoundConfig(
  roundNumber,
  totalRounds,
  totalRoomCoins,
  activeCount,
  twistsEnabled,
  floorPercent = INITIAL_FLOOR_PERCENT,
  ceilingPercent = INITIAL_CEILING_PERCENT
) {
  const N = Math.max(1, Number(activeCount) || 1);
  const total = Math.max(1, Number(totalRounds) || 5);
  const round = Math.max(1, Number(roundNumber) || 1);
  const roomCoins = Math.max(0, Math.round(Number(totalRoomCoins) || 0));
  const twists = Boolean(twistsEnabled);

  const isAuditRound = Boolean(twists && round === Math.ceil(total / 2));
  const isGoldenPotRound = Boolean(twists && total >= 3 && round === total);
  const multiplier = isGoldenPotRound ? 2.5 : 2;

  const fPct = roundPct(floorPercent);
  const cPct = roundPct(ceilingPercent);
  const floorPercentInt = Math.round(fPct * 100);
  const ceilingPercentInt = Math.round(cPct * 100);

  const floorCoins = Math.max(1, Math.round(roomCoins * fPct));
  const ceilingCoins = Math.max(floorCoins + 1, Math.round(roomCoins * cPct));

  return {
    roundNumber: round,
    totalRounds: total,
    participantCount: N,
    totalRoomCoins: roomCoins,
    floorPercent: fPct,
    ceilingPercent: cPct,
    floorPercentInt,
    ceilingPercentInt,
    floorCoins,
    ceilingCoins,
    isAuditRound,
    isGoldenPotRound,
    multiplier,
  };
}

class PublicGoodsGame {
  constructor(room, broadcastFn, hooks = {}) {
    this.room = room;
    this.broadcast = broadcastFn;
    this.hooks = hooks || {};

    this.phase = 'lobby'; // lobby | pot_contribute | pot_reveal | finale_negotiate | game_over
    this.gameStartedAt = null;
    this.gameCompletedEmitted = false;

    // Snapshotted settings at game start
    this.totalRounds = 5;
    this.roundDuration = 60; // 60 | 120 | 0 (no limit)
    this.revealMode = 'anonymous'; // 'anonymous' | 'stingiest' | 'full'
    this.goldenBallsEnabled = true;
    this.twistsEnabled = true;

    this.roundNumber = 0;
    this.roundStartedAt = null;
    this.roundEndsAt = null;
    this.roundTimer = null;

    // Adaptive Bubble Pot window state
    this.floorPercent = INITIAL_FLOOR_PERCENT;
    this.ceilingPercent = INITIAL_CEILING_PERCENT;
    this.lastOutcome = null; // 'sweet_spot' | 'under_floor' | 'bubble_burst' | null

    // playerId -> { id, username, bankroll, totalDonated, roundsPlayed, joinedRound, active }
    this.playersState = new Map();

    // Active round state (locked at round start; late joiners wait for next pot round!)
    this.roundParticipantIds = [];
    this.roundStartBankrolls = new Map(); // playerId -> bankroll at start of this round
    this.roundTotalRoomCoins = 0;
    this.roundBailoutPlayers = []; // { playerId, username }[]
    this.contributions = new Map(); // playerId -> { amount, autoDefaulted, lockedAt }

    // Last revealed pot round
    this.lastPotResult = null;
    this._lastPotPrivateByPlayer = new Map();
    this.roundHistory = [];

    // Golden Balls finale state
    this.finale = null;
    this.finalStandings = [];
    this.awards = null;
  }

  clearTimers() {
    if (this.roundTimer) {
      clearTimeout(this.roundTimer);
      this.roundTimer = null;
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

  _getActivePlayersState() {
    const list = [];
    for (const ps of this.playersState.values()) {
      if (ps.active) list.push(ps);
    }
    return list;
  }

  _recomputeRoundRoomCoins() {
    let sum = 0;
    for (const pid of this.roundParticipantIds) {
      const startBankroll = this.roundStartBankrolls.get(pid);
      if (typeof startBankroll === 'number') {
        sum += startBankroll;
      } else {
        const ps = this.playersState.get(pid);
        if (ps) sum += ps.bankroll;
      }
    }
    this.roundTotalRoomCoins = sum;
    return sum;
  }

  _getLeaderboardInternal() {
    return Array.from(this.playersState.values())
      .map((ps) => {
        const rp = this.room.players.get(ps.id);
        const username = this._getLatestUsername(ps.id, ps.username);
        ps.username = username;
        return {
          id: ps.id,
          username,
          bankroll: ps.bankroll,
          totalDonated: ps.totalDonated,
          roundsPlayed: ps.roundsPlayed,
          active: ps.active,
          connected: Boolean(rp && rp.connected),
          isHost: ps.id === this.room.hostId,
        };
      })
      .sort(
        (a, b) =>
          b.bankroll - a.bankroll ||
          b.totalDonated - a.totalDonated ||
          a.username.localeCompare(b.username)
      );
  }

  _serializeLeaderboard(ranked, includePrivateStats) {
    return ranked.map((p) => {
      const entry = {
        id: p.id,
        username: p.username,
        bankroll: p.bankroll,
        roundsPlayed: p.roundsPlayed,
        active: p.active,
        connected: p.connected,
        isHost: p.isHost,
      };
      if (includePrivateStats) {
        entry.totalDonated = p.totalDonated;
      }
      return entry;
    });
  }

  startGame() {
    this.clearTimers();
    const players = this.room.getActivePlayers();
    if (players.length === 0) return { error: 'هیچ بازیکنی در اتاق نیست.' };

    const s = this.room.settings || {};
    this.totalRounds = [3, 5, 7].includes(Number(s.pgRounds)) ? Number(s.pgRounds) : 5;
    this.roundDuration = [0, 60, 120].includes(Number(s.pgRoundDuration))
      ? Number(s.pgRoundDuration)
      : 60;
    this.revealMode = ['anonymous', 'stingiest', 'full'].includes(s.pgRevealMode)
      ? s.pgRevealMode
      : 'anonymous';
    this.goldenBallsEnabled = typeof s.pgGoldenBalls === 'boolean' ? s.pgGoldenBalls : true;
    this.twistsEnabled = typeof s.pgTwists === 'boolean' ? s.pgTwists : true;

    this.gameStartedAt = Date.now();
    this.gameCompletedEmitted = false;
    this.roundNumber = 0;
    this.floorPercent = INITIAL_FLOOR_PERCENT;
    this.ceilingPercent = INITIAL_CEILING_PERCENT;
    this.lastOutcome = null;

    this.playersState.clear();
    this.roundParticipantIds = [];
    this.roundStartBankrolls.clear();
    this.roundTotalRoomCoins = 0;
    this.roundBailoutPlayers = [];
    this.contributions.clear();
    this.lastPotResult = null;
    this._lastPotPrivateByPlayer.clear();
    this.roundHistory = [];
    this.finale = null;
    this.finalStandings = [];
    this.awards = null;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    for (const p of players) {
      p.waitingForNextRound = false;
      p.joinedGameAt = this.gameStartedAt;
      this.playersState.set(p.id, {
        id: p.id,
        username: p.username || p.name,
        bankroll: STARTING_COINS,
        totalDonated: 0,
        roundsPlayed: 0,
        joinedRound: 1,
        active: true,
      });
    }

    this._startPotRound(1);
    return { ok: true };
  }

  _startPotRound(roundNum) {
    this.clearTimers();

    // Adapt Bubble Pot window for round >= 2 based on previous round outcome
    if (roundNum === 1) {
      this.floorPercent = INITIAL_FLOOR_PERCENT;
      this.ceilingPercent = INITIAL_CEILING_PERCENT;
    } else if (this.lastOutcome) {
      const adapted = adaptWindowPercents(
        this.floorPercent,
        this.ceilingPercent,
        this.lastOutcome
      );
      this.floorPercent = adapted.floorPercent;
      this.ceilingPercent = adapted.ceilingPercent;
    }

    this.phase = 'pot_contribute';
    this.roundNumber = roundNum;
    this.contributions.clear();
    this.lastPotResult = null;
    this._lastPotPrivateByPlayer.clear();
    this.roundStartBankrolls.clear();
    this.roundBailoutPlayers = [];

    // Include all active players currently in the room + apply anti-bankruptcy bailout (< 5 -> 5)
    const participants = [];
    for (const ps of this.playersState.values()) {
      if (ps.active && this.room.players.has(ps.id)) {
        ps.username = this._getLatestUsername(ps.id, ps.username);
        if (ps.bankroll < BAILOUT_FLOOR) {
          ps.bankroll = BAILOUT_FLOOR;
          this.roundBailoutPlayers.push({ playerId: ps.id, username: ps.username });
        }
        participants.push(ps.id);
        this.roundStartBankrolls.set(ps.id, ps.bankroll);
      }
    }
    this.roundParticipantIds = participants;
    this._recomputeRoundRoomCoins();

    this.roundStartedAt = Date.now();
    if (this.roundDuration > 0) {
      const durationMs = this.roundDuration * 1000;
      this.roundEndsAt = this.roundStartedAt + durationMs;
      this.roundTimer = setTimeout(() => {
        this._resolvePotRound();
      }, durationMs);
    } else {
      this.roundEndsAt = null;
    }

    this.broadcast();
  }

  _allConnectedParticipantsLocked() {
    if (this.roundParticipantIds.length === 0) return false;
    const connected = this.roundParticipantIds.filter((id) => this._isPlayerConnected(id));
    if (connected.length === 0) return false;
    return connected.every((id) => this.contributions.has(id));
  }

  submitContribution(playerId, rawAmount) {
    if (this.phase !== 'pot_contribute') {
      return { error: 'الان زمان ارسال سکه نیست.' };
    }
    if (!this.roundParticipantIds.includes(playerId)) {
      return { error: 'شما در این دور شرکت‌کننده نیستی.' };
    }
    if (this.contributions.has(playerId)) {
      return { ok: true, alreadyLocked: true };
    }

    const ps = this.playersState.get(playerId);
    const maxCoins =
      this.roundStartBankrolls.has(playerId)
        ? this.roundStartBankrolls.get(playerId)
        : ps
        ? ps.bankroll
        : 0;

    const amount = Number(rawAmount);
    if (!Number.isInteger(amount) || amount < 0 || amount > maxCoins) {
      return { error: `تعداد سکه باید عددی صحیح بین ۰ تا ${maxCoins} باشد.` };
    }

    this.contributions.set(playerId, {
      amount,
      autoDefaulted: false,
      lockedAt: Date.now(),
    });

    if (this._allConnectedParticipantsLocked()) {
      this._resolvePotRound();
    } else {
      this.broadcast();
    }

    return { ok: true, amount };
  }

  forceReveal(playerId) {
    if (this.phase !== 'pot_contribute') return { error: 'دور در حالت انتخاب سکه نیست.' };
    if (playerId !== this.room.hostId) return { error: 'فقط میزبان می‌تواند دور را ببندد.' };
    this._resolvePotRound();
    return { ok: true };
  }

  _resolvePotRound() {
    if (this.phase !== 'pot_contribute') return;
    this.clearTimers();

    const participantIds = [...this.roundParticipantIds];
    const N = participantIds.length;
    if (N === 0) {
      this._enterGameOver(null);
      return;
    }

    const totalRoomCoins = this._recomputeRoundRoomCoins();
    const cfg = getRoundConfig(
      this.roundNumber,
      this.totalRounds,
      totalRoomCoins,
      N,
      this.twistsEnabled,
      this.floorPercent,
      this.ceilingPercent
    );

    const rows = participantIds.map((pid) => {
      const ps = this.playersState.get(pid);
      const startingBankroll =
        this.roundStartBankrolls.has(pid)
          ? this.roundStartBankrolls.get(pid)
          : ps
          ? ps.bankroll
          : 0;
      const entry = this.contributions.get(pid);
      const donated = entry ? Math.max(0, Math.min(startingBankroll, entry.amount)) : 0;
      const autoDefaulted = !entry;
      const kept = startingBankroll - donated;
      const username = this._getLatestUsername(pid, ps ? ps.username : 'guest');
      return {
        playerId: pid,
        username,
        ps,
        startingBankroll,
        donated,
        kept,
        autoDefaulted,
      };
    });

    const totalPot = rows.reduce((sum, r) => sum + r.donated, 0);
    const potPercent = totalRoomCoins > 0 ? Math.round((totalPot / totalRoomCoins) * 100) : 0;

    let outcome = 'sweet_spot';
    if (totalPot < cfg.floorCoins) {
      outcome = 'under_floor';
    } else if (totalPot > cfg.ceilingCoins) {
      outcome = 'bubble_burst';
    }
    const potSucceeded = outcome === 'sweet_spot';

    this._lastPotPrivateByPlayer.clear();
    let totalPayout = 0;
    let totalStagnationTax = 0;
    let stagnationTaxedCount = 0;

    for (const r of rows) {
      let payout = 0;
      let stagnationTax = 0;
      let newBankroll = r.kept;

      if (outcome === 'sweet_spot') {
        payout = Math.round(r.donated * cfg.multiplier);
        newBankroll = r.kept + payout;
      } else if (outcome === 'under_floor') {
        if (r.donated === 0) {
          stagnationTax =
            r.startingBankroll > 0
              ? Math.min(r.startingBankroll, Math.max(2, Math.round(r.startingBankroll * 0.2)))
              : 0;
          newBankroll = r.startingBankroll - stagnationTax;
          if (stagnationTax > 0) {
            totalStagnationTax += stagnationTax;
            stagnationTaxedCount += 1;
          }
        } else {
          newBankroll = r.kept;
        }
      } else {
        // bubble_burst: donated coins burn, NO stagnation tax on 0-donors!
        newBankroll = r.kept;
      }

      const netDelta = newBankroll - r.startingBankroll;
      const donatedPct =
        r.startingBankroll > 0 ? Math.round((r.donated / r.startingBankroll) * 100) : 0;

      r.payout = payout;
      r.stagnationTax = stagnationTax;
      r.newBankroll = newBankroll;
      r.netDelta = netDelta;
      r.donatedPct = donatedPct;
      totalPayout += payout;

      if (r.ps) {
        r.ps.username = r.username;
        r.ps.bankroll = newBankroll;
        r.ps.totalDonated += r.donated;
        r.ps.roundsPlayed += 1;
      }

      this._lastPotPrivateByPlayer.set(r.playerId, {
        startingBankroll: r.startingBankroll,
        donated: r.donated,
        donatedPct: r.donatedPct,
        kept: r.kept,
        payout: r.payout,
        stagnationTax: r.stagnationTax,
        newBankroll: r.newBankroll,
        netDelta: r.netDelta,
        autoDefaulted: r.autoDefaulted,
      });
    }

    // Privacy-respecting reveals (NO anonymous distribution card!)
    let stingiest = null;
    if (this.revealMode === 'stingiest') {
      const minDonated = Math.min(...rows.map((r) => r.donated));
      stingiest = {
        minDonated,
        players: rows
          .filter((r) => r.donated === minDonated)
          .map((r) => ({
            playerId: r.playerId,
            username: r.username,
            donated: r.donated,
            startingBankroll: r.startingBankroll,
          })),
      };
    }

    let auditZeroDonors = null;
    if (cfg.isAuditRound) {
      auditZeroDonors = rows
        .filter((r) => r.donated === 0)
        .map((r) => ({ playerId: r.playerId, username: r.username }));
    }

    let fullBreakdown = null;
    if (this.revealMode === 'full') {
      fullBreakdown = [...rows]
        .sort((a, b) => b.donated - a.donated || a.username.localeCompare(b.username))
        .map((r) => ({
          playerId: r.playerId,
          username: r.username,
          startingBankroll: r.startingBankroll,
          donated: r.donated,
          donatedPct: r.donatedPct,
          kept: r.kept,
          payout: r.payout,
          stagnationTax: r.stagnationTax,
          newBankroll: r.newBankroll,
          netDelta: r.netDelta,
          autoDefaulted: r.autoDefaulted,
        }));
    }

    this.lastOutcome = outcome;

    this.lastPotResult = {
      roundNumber: cfg.roundNumber,
      totalRounds: cfg.totalRounds,
      participantCount: N,
      totalRoomCoins: cfg.totalRoomCoins,
      floorPercent: cfg.floorPercent,
      ceilingPercent: cfg.ceilingPercent,
      floorPercentInt: cfg.floorPercentInt,
      ceilingPercentInt: cfg.ceilingPercentInt,
      floorCoins: cfg.floorCoins,
      ceilingCoins: cfg.ceilingCoins,
      multiplier: cfg.multiplier,
      isAuditRound: cfg.isAuditRound,
      isGoldenPotRound: cfg.isGoldenPotRound,
      revealMode: this.revealMode,
      outcome,
      totalPot,
      potPercent,
      potSucceeded,
      totalPayout,
      totalStagnationTax,
      stagnationTaxedCount,
      stingiest,
      auditZeroDonors,
      fullBreakdown,
    };

    this.roundHistory.push({
      roundNumber: cfg.roundNumber,
      totalRoomCoins: cfg.totalRoomCoins,
      floorCoins: cfg.floorCoins,
      ceilingCoins: cfg.ceilingCoins,
      totalPot,
      outcome,
      multiplier: cfg.multiplier,
      potSucceeded,
    });

    this.phase = 'pot_reveal';
    this.roundStartedAt = null;
    this.roundEndsAt = null;
    this.broadcast();
  }

  nextStep(playerId) {
    if (this.phase !== 'pot_reveal') return { error: 'الان در مرحله نمایش نتیجه نیست.' };
    if (playerId !== this.room.hostId) return { error: 'فقط میزبان می‌تواند به مرحله بعد برود.' };

    if (this.roundNumber < this.totalRounds) {
      this._startPotRound(this.roundNumber + 1);
      return { ok: true, nextPhase: 'pot_contribute' };
    }

    // H3: Only active players who played at least 1 round qualify for Golden Balls Top 2!
    const eligibleRanked = this._getLeaderboardInternal().filter(
      (p) => p.active && p.roundsPlayed >= 1
    );
    if (this.goldenBallsEnabled && eligibleRanked.length >= 2) {
      this._startGoldenBallsFinale(eligibleRanked);
      return { ok: true, nextPhase: 'finale_negotiate' };
    }

    this._enterGameOver(null);
    return { ok: true, nextPhase: 'game_over' };
  }

  _startGoldenBallsFinale(ranked) {
    this.clearTimers();
    this.phase = 'finale_negotiate';
    this.roundStartedAt = null;
    this.roundEndsAt = null;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    const f1 = ranked[0];
    const f2 = ranked[1];
    const grandPrize = f1.bankroll + f2.bankroll;

    this.finale = {
      finalistIds: [f1.id, f2.id],
      finalists: [
        {
          id: f1.id,
          username: f1.username,
          preFinaleBankroll: f1.bankroll,
          totalDonated: f1.totalDonated,
        },
        {
          id: f2.id,
          username: f2.username,
          preFinaleBankroll: f2.bankroll,
          totalDonated: f2.totalDonated,
        },
      ],
      grandPrize,
      choices: new Map(),
      spectatorBets: new Map(),
      result: null,
    };

    this.broadcast();
  }

  submitFinaleChoice(playerId, choice) {
    if (this.phase !== 'finale_negotiate' || !this.finale) {
      return { error: 'الان مرحله فینال گلدن بالز نیست.' };
    }
    if (!this.finale.finalistIds.includes(playerId)) {
      return { error: 'فقط دو فینالیست می‌توانند انتخاب کنند.' };
    }
    if (choice !== 'split' && choice !== 'steal') {
      return { error: 'انتخاب نامعتبر است.' };
    }
    if (this.finale.choices.has(playerId)) {
      return { ok: true, alreadyLocked: true };
    }

    this.finale.choices.set(playerId, choice);

    const bothLocked = this.finale.finalistIds.every((id) => this.finale.choices.has(id));
    if (bothLocked) {
      this._resolveGoldenBallsFinale();
    } else {
      this.broadcast();
    }
    return { ok: true, choice };
  }

  /**
   * C3: Host override to unblock Golden Balls if at least one unlocked finalist is disconnected.
   * Auto-assigns 'split' to any unlocked offline finalist and resolves cleanly once both are locked.
   */
  forceResolveFinale(requesterId) {
    if (this.phase !== 'finale_negotiate' || !this.finale) {
      return { error: 'الان مرحله فینال گلدن بالز نیست.' };
    }
    if (requesterId !== this.room.hostId) {
      return { error: 'فقط میزبان می‌تواند فینال را ببندد.' };
    }

    const offlineUnlocked = this.finale.finalistIds.filter(
      (id) => !this.finale.choices.has(id) && !this._isPlayerConnected(id)
    );
    if (offlineUnlocked.length === 0) {
      return { error: 'هر دو فینالیست متصل هستند — منتظر انتخابشون باش!' };
    }

    for (const id of offlineUnlocked) {
      this.finale.choices.set(id, 'split');
    }

    const bothLocked = this.finale.finalistIds.every((id) => this.finale.choices.has(id));
    if (bothLocked) {
      this._resolveGoldenBallsFinale();
    } else {
      this.broadcast();
    }
    return { ok: true, assignedIds: offlineUnlocked };
  }

  submitSpectatorBet(playerId, bet) {
    if (this.phase !== 'finale_negotiate' || !this.finale) {
      return { error: 'الان زمان پیش‌بینی فینال نیست.' };
    }
    if (this.finale.finalistIds.includes(playerId)) {
      return { error: 'فینالیست‌ها نمی‌توانند شرط تماشاگر ثبت کنند.' };
    }
    if (!['both_split', 'one_steals', 'both_steal'].includes(bet)) {
      return { error: 'گزینه پیش‌بینی نامعتبر است.' };
    }

    this.finale.spectatorBets.set(playerId, bet);
    this.broadcast();
    return { ok: true, bet };
  }

  _resolveGoldenBallsFinale() {
    if (this.phase !== 'finale_negotiate' || !this.finale) return;

    const [id1, id2] = this.finale.finalistIds;
    const c1 = this.finale.choices.get(id1) || 'split';
    const c2 = this.finale.choices.get(id2) || 'split';
    const grandPrize = this.finale.grandPrize;

    const ps1 = this.playersState.get(id1);
    const ps2 = this.playersState.get(id2);
    const u1 = this._getLatestUsername(id1, this.finale.finalists[0].username);
    const u2 = this._getLatestUsername(id2, this.finale.finalists[1].username);

    let outcome = 'both_split';
    let winnerIds = [];
    let stealerId = null;
    let stealerUsername = null;
    let splitterId = null;
    let splitterUsername = null;

    if (c1 === 'split' && c2 === 'split') {
      outcome = 'both_split';
      const half = Math.round(grandPrize / 2);
      if (ps1) ps1.bankroll = half;
      if (ps2) ps2.bankroll = half;
      winnerIds = [id1, id2];
    } else if (c1 === 'steal' && c2 === 'steal') {
      outcome = 'both_steal';
      if (ps1) ps1.bankroll = 0;
      if (ps2) ps2.bankroll = 0;
      winnerIds = [];
    } else {
      outcome = 'one_steals';
      const firstStole = c1 === 'steal';
      stealerId = firstStole ? id1 : id2;
      stealerUsername = firstStole ? u1 : u2;
      splitterId = firstStole ? id2 : id1;
      splitterUsername = firstStole ? u2 : u1;
      if (this.playersState.has(stealerId)) {
        this.playersState.get(stealerId).bankroll = grandPrize;
      }
      if (this.playersState.has(splitterId)) {
        this.playersState.get(splitterId).bankroll = 0;
      }
      winnerIds = [stealerId];
    }

    const spectatorBetResults = [];
    for (const [pid, bet] of this.finale.spectatorBets.entries()) {
      const ps = this.playersState.get(pid);
      spectatorBetResults.push({
        playerId: pid,
        username: this._getLatestUsername(pid, ps ? ps.username : 'guest'),
        bet,
        correct: bet === outcome,
      });
    }

    const correctSpectators = spectatorBetResults.filter((b) => b.correct);

    const resolvedFinalists = [
      {
        id: id1,
        username: u1,
        preFinaleBankroll: this.finale.finalists[0].preFinaleBankroll,
        choice: c1,
        finalBankroll: ps1 ? ps1.bankroll : 0,
        won: winnerIds.includes(id1),
      },
      {
        id: id2,
        username: u2,
        preFinaleBankroll: this.finale.finalists[1].preFinaleBankroll,
        choice: c2,
        finalBankroll: ps2 ? ps2.bankroll : 0,
        won: winnerIds.includes(id2),
      },
    ];

    this.finale.result = {
      outcome,
      grandPrize,
      finalists: resolvedFinalists,
      winnerIds,
      stealerId,
      stealerUsername,
      splitterId,
      splitterUsername,
      spectatorBetResults,
      correctSpectators,
    };

    this._enterGameOver(this.finale.result);
  }

  _enterGameOver(finaleResult) {
    this.clearTimers();
    this.phase = 'game_over';
    this.roundStartedAt = null;
    this.roundEndsAt = null;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    const ranked = this._getLeaderboardInternal();
    const canAwardWin = ranked.length >= 2; // M3: solo 1-player test rooms never record won: true
    const topBankroll = ranked.length > 0 ? ranked[0].bankroll : 0;
    const topDonated = ranked.length > 0 ? ranked[0].totalDonated : 0;

    const finaleChoicesMap = new Map();
    if (finaleResult && Array.isArray(finaleResult.finalists)) {
      for (const f of finaleResult.finalists) {
        finaleChoicesMap.set(f.id, f.choice);
      }
    }

    this.finalStandings = ranked.map((p) => {
      let won = false;
      if (canAwardWin) {
        if (finaleResult) {
          won = finaleResult.winnerIds.includes(p.id);
        } else {
          won = p.bankroll === topBankroll && p.totalDonated === topDonated;
        }
      }
      return {
        ...p,
        won,
        finaleChoice: finaleChoicesMap.get(p.id) || null,
      };
    });

    // Fun awards
    const playersWithRounds = this.finalStandings.filter((p) => p.roundsPlayed > 0);
    const pool = playersWithRounds.length > 0 ? playersWithRounds : this.finalStandings;
    const byGenerous = [...pool].sort(
      (a, b) => b.totalDonated - a.totalDonated || b.bankroll - a.bankroll
    );
    const mostGenerous =
      byGenerous.length > 0 && byGenerous[0].totalDonated > 0
        ? {
            playerId: byGenerous[0].id,
            username: byGenerous[0].username,
            totalDonated: byGenerous[0].totalDonated,
          }
        : null;

    const byCautious = [...pool].sort(
      (a, b) => a.totalDonated - b.totalDonated || b.bankroll - a.bankroll
    );
    const mostCautious =
      byCautious.length > 1 &&
      mostGenerous &&
      byCautious[0].id !== mostGenerous.playerId &&
      byCautious[0].totalDonated < mostGenerous.totalDonated
        ? {
            playerId: byCautious[0].id,
            username: byCautious[0].username,
            totalDonated: byCautious[0].totalDonated,
          }
        : null;

    this.awards = {
      mostGenerous,
      mostCautious,
    };

    this._emitGameComplete(finaleResult);
    this.broadcast();
  }

  _emitGameComplete(finaleResult) {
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
        score: p.bankroll,
        won: Boolean(p.won),
        secondsPlayed,
        metrics: {
          totalDonated: p.totalDonated,
          finaleChoice: p.finaleChoice || null,
        },
      };
    });

    try {
      this.hooks.onGameComplete({
        roomCode: this.room.code,
        gameType: 'public-goods',
        mode: 'ffa',
        startedAt,
        endedAt,
        durationSeconds,
        winnerSummary: {
          mode: 'ffa',
          goldenBallsOutcome: finaleResult ? finaleResult.outcome : null,
          grandPrize: finaleResult ? finaleResult.grandPrize : null,
          winnerNames: winners.map((w) => w.username),
          roundsPlayed: this.roundNumber,
        },
        participants,
      });
    } catch (_) {}
  }

  /**
   * H3: Fair mid-game joiner handling:
   * - Disallowed during final pot_reveal or finale_negotiate (player stays spectator until next game).
   * - Approved late joiners enter with median bankroll (min 10) queued for the NEXT pot round,
   *   never mutating locked floorCoins/ceilingCoins mid-pot_contribute!
   */
  addLateJoiner(playerId) {
    const rp = this.room.players.get(playerId);
    if (!rp) {
      this.broadcast();
      return;
    }

    const isFinalPotReveal =
      this.phase === 'pot_reveal' && this.roundNumber >= this.totalRounds;
    if (
      this.phase === 'lobby' ||
      this.phase === 'game_over' ||
      this.phase === 'finale_negotiate' ||
      isFinalPotReveal
    ) {
      rp.waitingForNextRound = true;
      this.broadcast();
      return;
    }

    const existingActiveBankrolls = this._getActivePlayersState()
      .filter((ps) => ps.id !== playerId)
      .map((ps) => ps.bankroll);
    const medianBankroll = computeMedian(existingActiveBankrolls);
    const entryCoins = Math.max(LATE_JOIN_MIN_COINS, medianBankroll);

    if (!this.playersState.has(playerId)) {
      this.playersState.set(playerId, {
        id: playerId,
        username: rp.username || rp.name,
        bankroll: entryCoins,
        totalDonated: 0,
        roundsPlayed: 0,
        joinedRound: this.roundNumber + 1,
        active: true,
      });
    } else {
      const ps = this.playersState.get(playerId);
      ps.active = true;
      ps.username = rp.username || rp.name;
    }

    // Do NOT add to roundParticipantIds during pot_contribute — joins cleanly at next pot round!
    this.broadcast();
  }

  onPlayerDisconnected(_playerId) {
    if (this.phase === 'pot_contribute' && this._allConnectedParticipantsLocked()) {
      this._resolvePotRound();
    }
  }

  onPlayerRemoved(playerId) {
    if (this.phase === 'lobby' || this.phase === 'game_over') return;
    const ps = this.playersState.get(playerId);
    if (ps) {
      ps.active = false;
    }

    if (this.phase === 'pot_contribute') {
      if (!this.contributions.has(playerId)) {
        this.roundParticipantIds = this.roundParticipantIds.filter((id) => id !== playerId);
        this.roundStartBankrolls.delete(playerId);
        this._recomputeRoundRoomCoins();
      }
      if (this.roundParticipantIds.length === 0) {
        this._enterGameOver(null);
        return;
      }
      if (this._allConnectedParticipantsLocked()) {
        this._resolvePotRound();
      }
    } else if (this.phase === 'finale_negotiate' && this.finale) {
      if (
        this.finale.finalistIds.includes(playerId) &&
        !this.finale.choices.has(playerId)
      ) {
        this.finale.choices.set(playerId, 'split');
        if (this.finale.finalistIds.every((id) => this.finale.choices.has(id))) {
          this._resolveGoldenBallsFinale();
        }
      }
    }
  }

  returnToLobby(playerId) {
    if (playerId !== this.room.hostId) return;
    this.clearTimers();
    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }
    for (const p of this.room.getActivePlayers()) {
      p.waitingForNextRound = false;
    }

    this.phase = 'lobby';
    this.roundNumber = 0;
    this.roundStartedAt = null;
    this.roundEndsAt = null;
    this.floorPercent = INITIAL_FLOOR_PERCENT;
    this.ceilingPercent = INITIAL_CEILING_PERCENT;
    this.lastOutcome = null;
    this.playersState.clear();
    this.roundParticipantIds = [];
    this.roundStartBankrolls.clear();
    this.roundTotalRoomCoins = 0;
    this.roundBailoutPlayers = [];
    this.contributions.clear();
    this.lastPotResult = null;
    this._lastPotPrivateByPlayer.clear();
    this.roundHistory = [];
    this.finale = null;
    this.finalStandings = [];
    this.awards = null;
    this.gameCompletedEmitted = false;
    this.broadcast();
  }

  getStateForPlayer(viewerId) {
    const internalRanked = this._getLeaderboardInternal();
    const isGameOver = this.phase === 'game_over';
    // C7: Omit totalDonated from leaderboard until game_over!
    const leaderboard = this._serializeLeaderboard(internalRanked, isGameOver);
    const viewerState = this.playersState.get(viewerId) || null;
    const activeCount =
      this.phase === 'pot_contribute'
        ? Math.max(1, this.roundParticipantIds.length)
        : Math.max(1, this._getActivePlayersState().length);

    const roomCoinsForConfig =
      this.phase === 'pot_contribute'
        ? this.roundTotalRoomCoins
        : this._getActivePlayersState().reduce((sum, ps) => sum + ps.bankroll, 0);

    const currentConfig =
      this.roundNumber > 0
        ? getRoundConfig(
            this.roundNumber,
            this.totalRounds,
            roomCoinsForConfig,
            activeCount,
            this.twistsEnabled,
            this.floorPercent,
            this.ceilingPercent
          )
        : null;

    const viewerIsParticipant = this.roundParticipantIds.includes(viewerId);
    const viewerQueuedNextRound = Boolean(
      this.phase === 'pot_contribute' && viewerState && viewerState.active && !viewerIsParticipant
    );
    const viewerContrib = this.contributions.get(viewerId) || null;
    const viewerMaxContribution =
      this.phase === 'pot_contribute' && this.roundStartBankrolls.has(viewerId)
        ? this.roundStartBankrolls.get(viewerId)
        : viewerState
        ? viewerState.bankroll
        : 0;

    // Safe participant status list for pot_contribute (NEVER exposes secret donations!)
    const participantStatus =
      this.phase === 'pot_contribute'
        ? this.roundParticipantIds.map((pid) => {
            const ps = this.playersState.get(pid);
            const rp = this.room.players.get(pid);
            const bankroll =
              this.roundStartBankrolls.has(pid)
                ? this.roundStartBankrolls.get(pid)
                : ps
                ? ps.bankroll
                : 0;
            return {
              id: pid,
              username: this._getLatestUsername(pid, ps ? ps.username : 'guest'),
              bankroll,
              locked: this.contributions.has(pid),
              connected: Boolean(rp && rp.connected),
              isHost: pid === this.room.hostId,
            };
          })
        : [];

    // Safe pot reveal payload with viewer's own private breakdown (NO anonymous distribution!)
    let lastPotResult = null;
    if (this.phase === 'pot_reveal' && this.lastPotResult) {
      lastPotResult = {
        ...this.lastPotResult,
        viewerBreakdown: this._lastPotPrivateByPlayer.get(viewerId) || null,
      };
    }

    // Safe Golden Balls finale payload (C7: NO totalDonated leaked, NO secret choices leaked; C3: connected flags!)
    let finaleState = null;
    if (this.phase === 'finale_negotiate' && this.finale) {
      const betCounts = { both_split: 0, one_steals: 0, both_steal: 0 };
      for (const bet of this.finale.spectatorBets.values()) {
        if (Object.prototype.hasOwnProperty.call(betCounts, bet)) {
          betCounts[bet] += 1;
        }
      }
      const finalistsView = this.finale.finalists.map((f) => ({
        id: f.id,
        username: this._getLatestUsername(f.id, f.username),
        preFinaleBankroll: f.preFinaleBankroll,
        locked: this.finale.choices.has(f.id),
        connected: this._isPlayerConnected(f.id),
      }));
      const hasOfflineUnlockedFinalist = finalistsView.some((f) => !f.locked && !f.connected);

      finaleState = {
        grandPrize: this.finale.grandPrize,
        finalists: finalistsView,
        hasOfflineUnlockedFinalist,
        viewerIsFinalist: this.finale.finalistIds.includes(viewerId),
        viewerFinaleChoice: this.finale.choices.get(viewerId) || null,
        viewerSpectatorBet: this.finale.spectatorBets.get(viewerId) || null,
        spectatorBetCounts: betCounts,
        spectatorBetTotal: this.finale.spectatorBets.size,
      };
    }

    const eligibleGoldenCount = internalRanked.filter(
      (p) => p.active && p.roundsPlayed >= 1
    ).length;

    return {
      gameType: 'public-goods',
      phase: this.phase,
      startingCoins: STARTING_COINS,
      bailoutFloor: BAILOUT_FLOOR,
      roundNumber: this.roundNumber,
      totalRounds: this.totalRounds,
      roundDuration: this.roundDuration,
      revealMode: this.revealMode,
      goldenBallsEnabled: this.goldenBallsEnabled,
      twistsEnabled: this.twistsEnabled,
      willHaveGoldenBalls: Boolean(this.goldenBallsEnabled && eligibleGoldenCount >= 2),
      roundStartedAt: this.roundStartedAt,
      roundEndsAt: this.roundEndsAt,
      lastOutcome: this.lastOutcome,
      currentConfig,
      bailoutPlayers: this.phase === 'pot_contribute' ? this.roundBailoutPlayers : [],
      lockedCount: this.contributions.size,
      totalParticipants: this.roundParticipantIds.length,
      participantStatus,
      viewerBankroll: viewerState ? viewerState.bankroll : 0,
      viewerMaxContribution,
      viewerActive: Boolean(viewerState && viewerState.active),
      viewerIsParticipant,
      viewerQueuedNextRound,
      viewerLocked: Boolean(viewerContrib),
      viewerContribution: viewerContrib ? viewerContrib.amount : null,
      leaderboard,
      lastPotResult,
      finale: finaleState,
      finaleResult: isGameOver && this.finale ? this.finale.result : null,
      finalStandings: isGameOver ? this.finalStandings : [],
      awards: isGameOver ? this.awards : null,
    };
  }
}

module.exports = {
  PublicGoodsGame,
  STARTING_COINS,
  BAILOUT_FLOOR,
  LATE_JOIN_MIN_COINS,
  INITIAL_FLOOR_PERCENT,
  INITIAL_CEILING_PERCENT,
  roundPct,
  computeMedian,
  adaptWindowPercents,
  getRoundConfig,
};
