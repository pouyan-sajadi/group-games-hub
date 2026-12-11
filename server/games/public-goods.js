const COINS_PER_ROUND = 10;

function getRoundConfig(roundNumber, totalRounds, activeCount, twistsEnabled) {
  const N = Math.max(1, Number(activeCount) || 1);
  const total = Math.max(1, Number(totalRounds) || 5);
  const round = Math.max(1, Number(roundNumber) || 1);
  const twists = Boolean(twistsEnabled);

  const isAuditRound = Boolean(twists && round === Math.ceil(total / 2));
  const isGoldenPotRound = Boolean(twists && total >= 3 && round === total);

  const multiplier = isGoldenPotRound ? 2.5 : 2;
  const threshold = (isGoldenPotRound ? 6 : 5) * N;

  return {
    roundNumber: round,
    totalRounds: total,
    participantCount: N,
    isAuditRound,
    isGoldenPotRound,
    multiplier,
    threshold,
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

    // playerId -> { id, username, bankroll, totalDonated, roundsPlayed, joinedRound, active }
    this.playersState = new Map();

    // Active round state
    this.roundParticipantIds = [];
    this.contributions = new Map(); // playerId -> { amount, autoDefaulted, lockedAt }

    // Last revealed pot round (raw + sanitized views built in getStateForPlayer)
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

  _getLeaderboard() {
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
    this.playersState.clear();
    this.roundParticipantIds = [];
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
        bankroll: 0,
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
    this.phase = 'pot_contribute';
    this.roundNumber = roundNum;
    this.contributions.clear();
    this.lastPotResult = null;
    this._lastPotPrivateByPlayer.clear();

    // Include all active players currently in the room
    const participants = [];
    for (const ps of this.playersState.values()) {
      if (ps.active && this.room.players.has(ps.id)) {
        ps.username = this._getLatestUsername(ps.id, ps.username);
        participants.push(ps.id);
      }
    }
    this.roundParticipantIds = participants;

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

    const amount = Number(rawAmount);
    if (!Number.isInteger(amount) || amount < 0 || amount > COINS_PER_ROUND) {
      return { error: 'تعداد سکه باید عددی صحیح بین ۰ تا ۱۰ باشد.' };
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

    const cfg = getRoundConfig(this.roundNumber, this.totalRounds, N, this.twistsEnabled);

    const rows = participantIds.map((pid) => {
      const ps = this.playersState.get(pid);
      const entry = this.contributions.get(pid);
      const donated = entry ? entry.amount : 0;
      const autoDefaulted = !entry;
      const kept = COINS_PER_ROUND - donated;
      const username = this._getLatestUsername(pid, ps ? ps.username : 'guest');
      return {
        playerId: pid,
        username,
        ps,
        donated,
        kept,
        autoDefaulted,
      };
    });

    const totalPot = rows.reduce((sum, r) => sum + r.donated, 0);
    const potSucceeded = totalPot >= cfg.threshold;
    const multipliedPot = potSucceeded ? Math.round(totalPot * cfg.multiplier) : 0;
    const sharePerPlayer = potSucceeded ? Math.round((totalPot * cfg.multiplier) / N) : 0;

    const distribution = { zero: 0, low: 0, mid: 0, high: 0 };
    this._lastPotPrivateByPlayer.clear();

    for (const r of rows) {
      const roundGain = r.kept + sharePerPlayer;
      r.roundGain = roundGain;
      if (r.ps) {
        r.ps.username = r.username;
        r.ps.bankroll += roundGain;
        r.ps.totalDonated += r.donated;
        r.ps.roundsPlayed += 1;
      }

      if (r.donated === 0) distribution.zero += 1;
      else if (r.donated <= 4) distribution.low += 1;
      else if (r.donated <= 7) distribution.mid += 1;
      else distribution.high += 1;

      this._lastPotPrivateByPlayer.set(r.playerId, {
        donated: r.donated,
        kept: r.kept,
        sharePerPlayer,
        roundGain,
        autoDefaulted: r.autoDefaulted,
      });
    }

    // Privacy-respecting reveals
    let stingiest = null;
    if (this.revealMode === 'stingiest') {
      const minDonated = Math.min(...rows.map((r) => r.donated));
      stingiest = {
        minDonated,
        players: rows
          .filter((r) => r.donated === minDonated)
          .map((r) => ({ playerId: r.playerId, username: r.username, donated: r.donated })),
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
          donated: r.donated,
          kept: r.kept,
          sharePerPlayer,
          roundGain: r.roundGain,
          autoDefaulted: r.autoDefaulted,
        }));
    }

    this.lastPotResult = {
      roundNumber: cfg.roundNumber,
      totalRounds: cfg.totalRounds,
      participantCount: N,
      threshold: cfg.threshold,
      multiplier: cfg.multiplier,
      isAuditRound: cfg.isAuditRound,
      isGoldenPotRound: cfg.isGoldenPotRound,
      revealMode: this.revealMode,
      totalPot,
      potSucceeded,
      multipliedPot,
      sharePerPlayer,
      distribution,
      stingiest,
      auditZeroDonors,
      fullBreakdown,
    };

    this.roundHistory.push({
      roundNumber: cfg.roundNumber,
      totalPot,
      threshold: cfg.threshold,
      multiplier: cfg.multiplier,
      potSucceeded,
      sharePerPlayer,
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

    const activeRanked = this._getLeaderboard().filter((p) => p.active);
    if (this.goldenBallsEnabled && activeRanked.length >= 2) {
      this._startGoldenBallsFinale(activeRanked);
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

    const ranked = this._getLeaderboard();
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
      if (finaleResult) {
        won = finaleResult.winnerIds.includes(p.id);
      } else if (ranked.length > 0) {
        won = p.bankroll === topBankroll && p.totalDonated === topDonated;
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

  addLateJoiner(playerId) {
    if (this.phase === 'lobby' || this.phase === 'game_over') {
      this.broadcast();
      return;
    }
    const rp = this.room.players.get(playerId);
    if (!rp) {
      this.broadcast();
      return;
    }

    if (!this.playersState.has(playerId)) {
      this.playersState.set(playerId, {
        id: playerId,
        username: rp.username || rp.name,
        bankroll: 0,
        totalDonated: 0,
        roundsPlayed: 0,
        joinedRound: this.roundNumber || 1,
        active: true,
      });
    } else {
      const ps = this.playersState.get(playerId);
      ps.active = true;
      ps.username = rp.username || rp.name;
    }

    if (this.phase === 'pot_contribute') {
      if (!this.roundParticipantIds.includes(playerId)) {
        this.roundParticipantIds.push(playerId);
      }
    }

    this.broadcast();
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
    this.playersState.clear();
    this.roundParticipantIds = [];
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
    const leaderboard = this._getLeaderboard();
    const viewerState = this.playersState.get(viewerId) || null;
    const activeCount =
      this.phase === 'pot_contribute'
        ? Math.max(1, this.roundParticipantIds.length)
        : Math.max(1, this._getActivePlayersState().length);

    const currentConfig =
      this.roundNumber > 0
        ? getRoundConfig(this.roundNumber, this.totalRounds, activeCount, this.twistsEnabled)
        : null;

    const viewerIsParticipant = this.roundParticipantIds.includes(viewerId);
    const viewerContrib = this.contributions.get(viewerId) || null;

    // Build safe participant status list for pot_contribute (NEVER includes amounts!)
    const participantStatus =
      this.phase === 'pot_contribute'
        ? this.roundParticipantIds.map((pid) => {
            const ps = this.playersState.get(pid);
            const rp = this.room.players.get(pid);
            return {
              id: pid,
              username: this._getLatestUsername(pid, ps ? ps.username : 'guest'),
              locked: this.contributions.has(pid),
              connected: Boolean(rp && rp.connected),
              isHost: pid === this.room.hostId,
            };
          })
        : [];

    // Build safe pot reveal payload with viewer's own private breakdown
    let lastPotResult = null;
    if (this.phase === 'pot_reveal' && this.lastPotResult) {
      lastPotResult = {
        ...this.lastPotResult,
        viewerBreakdown: this._lastPotPrivateByPlayer.get(viewerId) || null,
      };
    }

    // Build safe Golden Balls finale payload (NEVER leaks finalist choices before game_over!)
    let finaleState = null;
    if (this.phase === 'finale_negotiate' && this.finale) {
      const betCounts = { both_split: 0, one_steals: 0, both_steal: 0 };
      for (const bet of this.finale.spectatorBets.values()) {
        if (Object.prototype.hasOwnProperty.call(betCounts, bet)) {
          betCounts[bet] += 1;
        }
      }
      finaleState = {
        grandPrize: this.finale.grandPrize,
        finalists: this.finale.finalists.map((f) => ({
          id: f.id,
          username: this._getLatestUsername(f.id, f.username),
          preFinaleBankroll: f.preFinaleBankroll,
          totalDonated: f.totalDonated,
          locked: this.finale.choices.has(f.id),
        })),
        viewerIsFinalist: this.finale.finalistIds.includes(viewerId),
        viewerFinaleChoice: this.finale.choices.get(viewerId) || null,
        viewerSpectatorBet: this.finale.spectatorBets.get(viewerId) || null,
        spectatorBetCounts: betCounts,
        spectatorBetTotal: this.finale.spectatorBets.size,
      };
    }

    const activeRankedCount = leaderboard.filter((p) => p.active).length;

    return {
      gameType: 'public-goods',
      phase: this.phase,
      coinsPerRound: COINS_PER_ROUND,
      roundNumber: this.roundNumber,
      totalRounds: this.totalRounds,
      roundDuration: this.roundDuration,
      revealMode: this.revealMode,
      goldenBallsEnabled: this.goldenBallsEnabled,
      twistsEnabled: this.twistsEnabled,
      willHaveGoldenBalls: Boolean(this.goldenBallsEnabled && activeRankedCount >= 2),
      roundStartedAt: this.roundStartedAt,
      roundEndsAt: this.roundEndsAt,
      currentConfig,
      lockedCount: this.contributions.size,
      totalParticipants: this.roundParticipantIds.length,
      participantStatus,
      viewerBankroll: viewerState ? viewerState.bankroll : 0,
      viewerTotalDonated: viewerState ? viewerState.totalDonated : 0,
      viewerActive: Boolean(viewerState && viewerState.active),
      viewerIsParticipant,
      viewerLocked: Boolean(viewerContrib),
      viewerContribution: viewerContrib ? viewerContrib.amount : null,
      leaderboard,
      lastPotResult,
      finale: finaleState,
      finaleResult: this.phase === 'game_over' && this.finale ? this.finale.result : null,
      finalStandings: this.phase === 'game_over' ? this.finalStandings : [],
      awards: this.phase === 'game_over' ? this.awards : null,
    };
  }
}

module.exports = {
  PublicGoodsGame,
  COINS_PER_ROUND,
  getRoundConfig,
};
