function round2(n) {
  const num = Number(n) || 0;
  const v = Math.round((num + Math.sign(num) * 1e-9) * 100) / 100;
  return Object.is(v, -0) ? 0 : v;
}

/**
 * Pure helper describing what the Stop Clock countdown shows at a given elapsed time.
 * - If T >= 10: displays T, T-1, T-2, T-3 for seconds [0..1), [1..2), [2..3), [3..4), then blind (4.0s+).
 * - If T < 10: NEVER displays T-1, T-2, T-3! Only optional brief start flash of T for [0..0.8s), then blind.
 */
function getVisibleCountdownState(targetSeconds, elapsedMs) {
  const T = Math.round(Number(targetSeconds) || 0);
  const sec = Math.max(0, Number(elapsedMs) || 0) / 1000;

  if (T >= 10) {
    if (sec < 4) {
      const step = Math.floor(sec); // 0, 1, 2, 3
      return {
        visible: true,
        value: T - step,
        step,
        isStartFlash: false,
      };
    }
    return {
      visible: false,
      value: null,
      step: null,
      isStartFlash: false,
    };
  }

  if (sec < 0.8) {
    return {
      visible: true,
      value: T,
      step: 0,
      isStartFlash: true,
    };
  }

  return {
    visible: false,
    value: null,
    step: null,
    isStartFlash: false,
  };
}

class StopClockGame {
  constructor(room, broadcastFn, hooks = {}) {
    this.room = room;
    this.broadcast = broadcastFn;
    this.hooks = hooks || {};

    this.phase = 'lobby'; // lobby | round_setup | round_active | round_reveal | game_over
    this.gameStartedAt = null;
    this.initialPlayerCount = 0;
    this.roundNumber = 0;
    this.targetSeconds = null;
    this.previousTargetSeconds = null;
    this.eliminateOvertime = true;

    // playerId -> { id, username, alive, totalPenalty, roundsSurvived, eliminatedRound }
    this.playersState = new Map();
    this.readySet = new Set();

    // Active round timing
    this.roundStartedAt = null;
    this.roundEndsAt = null;
    this.maxDurationMs = 0;
    this.roundTimer = null;

    // playerId -> { elapsedMs, hitAt, didNotHit: false }
    this.roundHits = new Map();

    // Reveal / game over summaries
    this.lastRoundResult = null;
    this.winnerId = null;
    this.gameCompletedEmitted = false;
  }

  clearTimers() {
    if (this.roundTimer) {
      clearTimeout(this.roundTimer);
      this.roundTimer = null;
    }
  }

  _isValidTarget(seconds) {
    return Number.isInteger(seconds) && seconds >= 3 && seconds <= 300;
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

  _getAlivePlayers() {
    const list = [];
    for (const ps of this.playersState.values()) {
      if (ps.alive) list.push(ps);
    }
    return list;
  }

  _getAliveRanking() {
    return this._getAlivePlayers()
      .map((ps) => {
        const rp = this.room.players.get(ps.id);
        return {
          id: ps.id,
          username: this._getLatestUsername(ps.id, ps.username),
          connected: Boolean(rp && rp.connected),
          isHost: ps.id === this.room.hostId,
          ready: this.readySet.has(ps.id),
          totalPenalty: ps.totalPenalty,
          roundsSurvived: ps.roundsSurvived,
        };
      })
      .sort(
        (a, b) =>
          a.totalPenalty - b.totalPenalty ||
          b.roundsSurvived - a.roundsSurvived ||
          a.username.localeCompare(b.username)
      );
  }

  _getEliminatedList() {
    const list = [];
    for (const ps of this.playersState.values()) {
      if (!ps.alive) {
        const rp = this.room.players.get(ps.id);
        list.push({
          id: ps.id,
          username: this._getLatestUsername(ps.id, ps.username),
          connected: Boolean(rp && rp.connected),
          totalPenalty: ps.totalPenalty,
          roundsSurvived: ps.roundsSurvived,
          eliminatedRound: ps.eliminatedRound || 0,
        });
      }
    }
    return list.sort(
      (a, b) =>
        b.eliminatedRound - a.eliminatedRound ||
        a.totalPenalty - b.totalPenalty ||
        a.username.localeCompare(b.username)
    );
  }

  _getFinalRanking() {
    const alive = this._getAliveRanking().map((p) => ({
      ...p,
      alive: true,
      eliminatedRound: null,
    }));
    const eliminated = this._getEliminatedList().map((p) => ({
      ...p,
      alive: false,
    }));
    return [...alive, ...eliminated];
  }

  startGame() {
    this.clearTimers();
    const players = this.room.getActivePlayers();
    if (players.length === 0) return { error: 'هیچ بازیکنی در اتاق نیست.' };

    this.gameStartedAt = Date.now();
    this.gameCompletedEmitted = false;
    this.initialPlayerCount = players.length;
    this.roundNumber = 1;
    this.targetSeconds = null;
    this.previousTargetSeconds = null;
    const s = this.room.settings || {};
    this.eliminateOvertime = s.scEliminateOvertime !== false;

    this.playersState.clear();
    this.readySet.clear();
    this.roundHits.clear();
    this.roundStartedAt = null;
    this.roundEndsAt = null;
    this.maxDurationMs = 0;
    this.lastRoundResult = null;
    this.winnerId = null;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    for (const p of players) {
      p.waitingForNextRound = false;
      p.joinedGameAt = this.gameStartedAt;
      this.playersState.set(p.id, {
        id: p.id,
        username: p.username || p.name,
        alive: true,
        totalPenalty: 0,
        roundsSurvived: 0,
        eliminatedRound: null,
      });
    }

    this.phase = 'round_setup';
    this.broadcast();
    return { ok: true };
  }

  setTargetSeconds(playerId, rawSeconds) {
    if (this.phase !== 'round_setup') return { error: 'تغییر زمان فقط قبل از شروع دور ممکن است.' };
    if (playerId !== this.room.hostId) return { error: 'فقط میزبان می‌تواند زمان دور را تنظیم کند.' };

    const parsed = Number(rawSeconds);
    if (!this._isValidTarget(parsed)) {
      return { error: 'زمان انتخابی باید عددی صحیح بین ۳ تا ۳۰۰ ثانیه باشد.' };
    }
    if (this.previousTargetSeconds !== null && parsed === this.previousTargetSeconds) {
      return { error: 'برای دور جدید باید یک زمان متفاوت با دور قبل انتخاب کنی!' };
    }

    if (this.targetSeconds !== parsed) {
      this.targetSeconds = parsed;
      this.readySet.clear();
      this.broadcast();
    }
    return { ok: true, targetSeconds: this.targetSeconds };
  }

  toggleReady(playerId) {
    if (this.phase !== 'round_setup') return;
    if (!this._isValidTarget(this.targetSeconds)) return;
    const ps = this.playersState.get(playerId);
    if (!ps || !ps.alive) return;

    if (this.readySet.has(playerId)) {
      this.readySet.delete(playerId);
      this.broadcast();
      return;
    }

    this.readySet.add(playerId);
    if (this._shouldAutoStartRound()) {
      this._startActiveRound();
    } else {
      this.broadcast();
    }
  }

  _shouldAutoStartRound() {
    if (this.phase !== 'round_setup') return false;
    if (!this._isValidTarget(this.targetSeconds)) return false;

    const aliveConnected = this._getAlivePlayers().filter((ps) => this._isPlayerConnected(ps.id));
    if (aliveConnected.length === 0) return false;

    return aliveConnected.every((ps) => this.readySet.has(ps.id));
  }

  forceStartRound(playerId) {
    if (this.phase !== 'round_setup') return { error: 'دور در حالت آماده‌سازی نیست.' };
    if (playerId !== this.room.hostId) return { error: 'فقط میزبان می‌تواند دور را دستی شروع کند.' };
    if (!this._isValidTarget(this.targetSeconds)) {
      return { error: 'ابتدا باید یک زمان جدید برای این دور انتخاب کنی!' };
    }
    if (this._getAlivePlayers().length === 0) {
      return { error: 'بازیکن فعالی باقی نمانده است.' };
    }

    this._startActiveRound();
    return { ok: true };
  }

  _startActiveRound() {
    this.clearTimers();
    this.phase = 'round_active';
    this.roundHits.clear();
    this.lastRoundResult = null;
    this.roundStartedAt = Date.now();
    this.maxDurationMs = Math.round(this.targetSeconds * 1200); // Exact 120% cutoff
    this.roundEndsAt = this.roundStartedAt + this.maxDurationMs;

    this.roundTimer = setTimeout(() => {
      this._finishRound();
    }, this.maxDurationMs);

    this.broadcast();
  }

  recordHit(playerId, clientElapsedMs) {
    if (this.phase !== 'round_active') return;
    const ps = this.playersState.get(playerId);
    if (!ps || !ps.alive) return;
    if (this.roundHits.has(playerId)) return;

    const now = Date.now();
    const rawServerElapsed = Math.max(0, now - this.roundStartedAt);
    const serverElapsedMs = Math.min(this.maxDurationMs, rawServerElapsed);

    let finalElapsedMs = serverElapsedMs;
    if (typeof clientElapsedMs === 'number' && Number.isFinite(clientElapsedMs)) {
      const roundedClient = Math.round(clientElapsedMs);
      if (
        roundedClient >= 0 &&
        roundedClient <= serverElapsedMs &&
        serverElapsedMs - roundedClient <= 350
      ) {
        finalElapsedMs = Math.min(this.maxDurationMs, roundedClient);
      }
    }

    this.roundHits.set(playerId, {
      elapsedMs: finalElapsedMs,
      hitAt: now,
      didNotHit: false,
    });

    const alivePlayers = this._getAlivePlayers();
    if (this._allConnectedAlivePlayersHit()) {
      this._finishRound();
    } else {
      this.broadcast({
        scEvent: {
          type: 'player_hit',
          by: playerId,
          hitCount: this.roundHits.size,
          aliveCount: alivePlayers.length,
          at: now,
        },
      });
    }
  }

  _allConnectedAlivePlayersHit() {
    const aliveConnected = this._getAlivePlayers().filter((ps) => this._isPlayerConnected(ps.id));
    if (aliveConnected.length === 0) return false;
    return aliveConnected.every((ps) => this.roundHits.has(ps.id));
  }

  _finishRound() {
    if (this.phase !== 'round_active') return;
    this.clearTimers();

    const alivePlayers = this._getAlivePlayers();
    const targetMs = this.targetSeconds * 1000;
    const maxDurationSec = round2(this.targetSeconds * 1.2);

    const evaluated = alivePlayers.map((ps) => {
      const hit = this.roundHits.get(ps.id);
      const didNotHit = !hit;
      const elapsedMs = didNotHit ? this.maxDurationMs : hit.elapsedMs;
      const elapsedSec = didNotHit ? maxDurationSec : round2(elapsedMs / 1000);
      const signedDiffSec = round2(elapsedSec - this.targetSeconds);
      const absDiffSec = round2(Math.abs(this.targetSeconds - elapsedSec));
      const overTime = didNotHit || elapsedMs > targetMs;

      return {
        ps,
        playerId: ps.id,
        username: this._getLatestUsername(ps.id, ps.username),
        elapsedMs,
        elapsedSec,
        signedDiffSec,
        absDiffSec,
        overTime,
        didNotHit,
        tieRand: Math.random(),
        eliminatedThisRound: false,
        eliminationReason: null,
      };
    });

    // Update cumulative penalty for every participant in this round
    for (const e of evaluated) {
      e.ps.username = e.username;
      e.ps.totalPenalty = round2(e.ps.totalPenalty + e.absDiffSec);
    }

    const onTimeEntries = evaluated.filter((e) => !e.overTime);
    const overTimeEntries = evaluated.filter((e) => e.overTime);
    const allBusted = evaluated.length > 0 && onTimeEntries.length === 0;

    const eliminatedIds = [];
    const survivorIds = [];
    let eliminationMode = 'none'; // 'overtime' | 'worst_leaderboard' | 'all_bust_worst' | 'solo'
    let worstEliminatedUsername = null;

    const pickWorstOnLeaderboard = () => {
      const sortedWorstFirst = [...evaluated].sort(
        (a, b) =>
          b.ps.totalPenalty - a.ps.totalPenalty ||
          b.absDiffSec - a.absDiffSec ||
          Number(b.didNotHit) - Number(a.didNotHit) ||
          a.ps.roundsSurvived - b.ps.roundsSurvived ||
          b.tieRand - a.tieRand
      );
      return sortedWorstFirst[0] || null;
    };

    if (evaluated.length <= 1) {
      // 1-player solo testing mode: never auto-eliminate the solo tester
      eliminationMode = 'solo';
      for (const e of evaluated) {
        if (!e.overTime || !this.eliminateOvertime) e.ps.roundsSurvived += 1;
        survivorIds.push(e.playerId);
      }
    } else if (!this.eliminateOvertime) {
      // Fair Penalty-Only Mode: overtime is NOT an instant elimination;
      // only the single worst player at the bottom of the cumulative penalty leaderboard is eliminated.
      eliminationMode = 'worst_leaderboard';
      const worst = pickWorstOnLeaderboard();
      worstEliminatedUsername = worst ? worst.username : null;

      for (const e of evaluated) {
        if (worst && e.playerId === worst.playerId) {
          e.ps.alive = false;
          e.ps.eliminatedRound = this.roundNumber;
          e.eliminatedThisRound = true;
          e.eliminationReason = 'worst_leaderboard';
          eliminatedIds.push(e.playerId);
        } else {
          e.ps.roundsSurvived += 1;
          survivorIds.push(e.playerId);
        }
      }
    } else if (overTimeEntries.length > 0 && onTimeEntries.length > 0) {
      // Classic Hardcore: one or more players busted while at least one survived on time -> over-time players eliminate
      eliminationMode = 'overtime';
      for (const e of evaluated) {
        if (e.overTime) {
          e.ps.alive = false;
          e.ps.eliminatedRound = this.roundNumber;
          e.eliminatedThisRound = true;
          e.eliminationReason = 'overtime';
          eliminatedIds.push(e.playerId);
        } else {
          e.ps.roundsSurvived += 1;
          survivorIds.push(e.playerId);
        }
      }
    } else {
      // Classic Hardcore: either everyone stayed on time OR everyone busted ->
      // Eliminate the single player at the very end of the leaderboard (worst cumulative penalty / worst time)
      eliminationMode = allBusted ? 'all_bust_worst' : 'worst_leaderboard';
      const worst = pickWorstOnLeaderboard();
      worstEliminatedUsername = worst ? worst.username : null;

      for (const e of evaluated) {
        if (worst && e.playerId === worst.playerId) {
          e.ps.alive = false;
          e.ps.eliminatedRound = this.roundNumber;
          e.eliminatedThisRound = true;
          e.eliminationReason = eliminationMode;
          eliminatedIds.push(e.playerId);
        } else {
          e.ps.roundsSurvived += 1;
          survivorIds.push(e.playerId);
        }
      }
    }

    const results = evaluated
      .map((e) => ({
        playerId: e.playerId,
        username: e.username,
        elapsedMs: e.elapsedMs,
        elapsedSec: e.elapsedSec,
        signedDiffSec: e.signedDiffSec,
        absDiffSec: e.absDiffSec,
        overTime: e.overTime,
        didNotHit: e.didNotHit,
        eliminatedThisRound: e.eliminatedThisRound,
        eliminationReason: e.eliminationReason,
        totalPenaltyAfter: e.ps.totalPenalty,
      }))
      .sort((a, b) => {
        if (!this.eliminateOvertime) {
          return (
            a.absDiffSec - b.absDiffSec ||
            Number(a.didNotHit) - Number(b.didNotHit) ||
            a.elapsedMs - b.elapsedMs
          );
        }
        if (a.overTime !== b.overTime) return a.overTime ? 1 : -1;
        if (!a.overTime) {
          return a.absDiffSec - b.absDiffSec || a.elapsedMs - b.elapsedMs;
        }
        if (a.didNotHit !== b.didNotHit) return a.didNotHit ? 1 : -1;
        return a.absDiffSec - b.absDiffSec || a.elapsedMs - b.elapsedMs;
      });

    const remainingAlive = this._getAlivePlayers();
    const canFinishGame = this.initialPlayerCount >= 2 && remainingAlive.length <= 1;

    this.lastRoundResult = {
      roundNumber: this.roundNumber,
      targetSeconds: this.targetSeconds,
      maxDurationSec,
      eliminateOvertime: this.eliminateOvertime,
      allBusted,
      eliminationMode,
      worstEliminatedUsername,
      results,
      eliminatedIds,
      survivorIds,
      canFinishGame,
    };

    this.phase = 'round_reveal';
    this.roundStartedAt = null;
    this.roundEndsAt = null;
    this.broadcast();
  }

  nextRound(playerId) {
    if (this.phase !== 'round_reveal') return;

    const remainingAlive = this._getAlivePlayers();
    if (this.initialPlayerCount >= 2 && remainingAlive.length <= 1) {
      this._enterGameOver();
      return;
    }

    if (playerId !== this.room.hostId) return;

    this.previousTargetSeconds = this.targetSeconds;
    this.targetSeconds = null;
    this.roundNumber += 1;
    this.readySet.clear();
    this.roundHits.clear();
    this.roundStartedAt = null;
    this.roundEndsAt = null;
    this.phase = 'round_setup';
    this.broadcast();
  }

  finishGame(playerId) {
    if (this.phase === 'lobby' || this.phase === 'game_over') return;

    const remainingAlive = this._getAlivePlayers();
    const canAnyoneFinish =
      this.phase === 'round_reveal' &&
      this.initialPlayerCount >= 2 &&
      remainingAlive.length <= 1;

    if (!canAnyoneFinish && playerId !== this.room.hostId) return;

    this._enterGameOver();
  }

  _enterGameOver() {
    this.clearTimers();
    this.phase = 'game_over';
    this.roundStartedAt = null;
    this.roundEndsAt = null;

    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }

    const ranking = this._getFinalRanking();
    this.winnerId = ranking.length > 0 ? ranking[0].id : null;

    this._emitGameComplete(ranking);
    this.broadcast();
  }

  _emitGameComplete(finalRanking) {
    if (this.gameCompletedEmitted) return;
    this.gameCompletedEmitted = true;
    if (!this.hooks || typeof this.hooks.onGameComplete !== 'function') return;

    const endedAt = Date.now();
    const startedAt = this.gameStartedAt || endedAt;
    const durationSeconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
    const ranking = Array.isArray(finalRanking) ? finalRanking : this._getFinalRanking();
    const winner = ranking[0] || null;

    const participants = ranking.map((p) => {
      const rp = this.room.players.get(p.id);
      const playerStart = (rp && rp.joinedGameAt) || startedAt;
      const secondsPlayed = Math.max(0, Math.round((endedAt - playerStart) / 1000));
      const isWinner = Boolean(ranking.length >= 2 && this.winnerId && p.id === this.winnerId);
      const score = Math.max(0, p.roundsSurvived * 100 - Math.round(p.totalPenalty * 10));
      return {
        playerId: p.id,
        username: p.username,
        displayName: p.username,
        team: null,
        score,
        won: isWinner,
        secondsPlayed,
        metrics: {
          totalPenalty: p.totalPenalty,
          roundsSurvived: p.roundsSurvived,
          eliminatedRound: p.eliminatedRound,
        },
      };
    });

    try {
      this.hooks.onGameComplete({
        roomCode: this.room.code,
        gameType: 'stop-clock',
        mode: 'ffa',
        startedAt,
        endedAt,
        durationSeconds,
        winnerSummary: {
          mode: 'ffa',
          winnerName: winner ? winner.username : null,
          winnerPenalty: winner ? winner.totalPenalty : null,
          roundsPlayed: this.roundNumber,
        },
        participants,
      });
    } catch (_) {}
  }

  onPlayerDisconnected(_playerId) {
    if (this.phase === 'round_setup') {
      if (this._shouldAutoStartRound()) {
        this._startActiveRound();
      }
    } else if (this.phase === 'round_active') {
      if (this._allConnectedAlivePlayersHit()) {
        this._finishRound();
      }
    }
  }

  onPlayerRemoved(playerId) {
    if (this.phase === 'lobby' || this.phase === 'game_over') return;
    const ps = this.playersState.get(playerId);
    if (!ps || !ps.alive) return;

    this.readySet.delete(playerId);
    ps.alive = false;
    ps.eliminatedRound = this.roundNumber || 1;

    if (this.phase === 'round_active') {
      const alivePlayers = this._getAlivePlayers();
      if (alivePlayers.length > 0 && alivePlayers.every((p) => this.roundHits.has(p.id))) {
        this._finishRound();
      } else if (alivePlayers.length === 0) {
        this._finishRound();
      }
    } else if (this.phase === 'round_setup') {
      if (this._shouldAutoStartRound()) {
        this._startActiveRound();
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
    this.targetSeconds = null;
    this.previousTargetSeconds = null;
    this.eliminateOvertime = (this.room.settings || {}).scEliminateOvertime !== false;
    this.playersState.clear();
    this.readySet.clear();
    this.roundHits.clear();
    this.roundStartedAt = null;
    this.roundEndsAt = null;
    this.maxDurationMs = 0;
    this.lastRoundResult = null;
    this.winnerId = null;
    this.gameCompletedEmitted = false;
    this.broadcast();
  }

  getStateForPlayer(viewerId) {
    const aliveRanking = this._getAliveRanking();
    const eliminatedList = this._getEliminatedList();
    const viewerState = this.playersState.get(viewerId) || null;
    const connectedAliveCount = aliveRanking.filter((p) => p.connected).length;
    const readyCount = aliveRanking.filter((p) => p.ready).length;

    return {
      gameType: 'stop-clock',
      phase: this.phase,
      roundNumber: this.roundNumber,
      targetSeconds: this.targetSeconds,
      previousTargetSeconds: this.previousTargetSeconds,
      eliminateOvertime: this.eliminateOvertime,
      initialPlayerCount: this.initialPlayerCount,
      roundStartedAt: this.roundStartedAt,
      roundEndsAt: this.roundEndsAt,
      maxDurationMs: this.maxDurationMs,
      aliveCount: aliveRanking.length,
      connectedAliveCount,
      readyCount,
      hitCount: this.roundHits.size,
      viewerAlive: Boolean(viewerState && viewerState.alive),
      viewerReady: this.readySet.has(viewerId),
      viewerHasHit: this.roundHits.has(viewerId),
      viewerEliminatedRound: viewerState ? viewerState.eliminatedRound : null,
      viewerIsSpectator: !viewerState || !viewerState.alive,
      aliveRanking,
      eliminatedList,
      finalRanking: this.phase === 'game_over' ? this._getFinalRanking() : [],
      winnerId: this.winnerId,
      lastRoundResult:
        this.phase === 'round_reveal' || this.phase === 'game_over'
          ? this.lastRoundResult
          : null,
    };
  }
}

module.exports = {
  StopClockGame,
  round2,
  getVisibleCountdownState,
};
