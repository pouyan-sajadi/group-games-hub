const crypto = require('crypto');
const { createGameInstance, isPlayableGame, supportsMidGameJoin } = require('./games/registry');
const persistence = require('./platform/persistence');

const rooms = new Map();
const MAX_ACTIVE_ROOMS = Number(process.env.MAX_ACTIVE_ROOMS) || 250;
const MAX_PLAYERS_PER_ROOM = 20; // 16 active players + safe buffer for spectators

function generateRoomCode() {
  for (let attempt = 0; attempt < 50; attempt++) {
    const code = String(crypto.randomInt(1000, 10000));
    if (!rooms.has(code)) return code;
  }
  return String(crypto.randomInt(10000, 100000));
}

function generatePlayerId() {
  return crypto.randomBytes(6).toString('hex');
}

class Room {
  constructor(code, hostPlayer, initialGameType = 'headsup') {
    this.code = code;
    this.hostId = hostPlayer.id;
    this.createdAt = Date.now();
    this.lastActivityAt = Date.now();
    this.players = new Map();
    this.sockets = new Map(); // playerId -> wsClient

    // Cross-game late-joiner approval state
    this.lateJoinTimeoutMs = 20000;
    this.pendingJoinRequest = null; // { targetPlayerId, username, approverId, expiresAt, escalated }
    this.lateJoinQueue = []; // targetPlayerId[]
    this.lateJoinTimer = null;

    const resolvedGameType = isPlayableGame(initialGameType) ? initialGameType : 'headsup';

    this.settings = {
      gameType: resolvedGameType,
      mode: 'teams', // 'teams' | 'ffa'
      turnDuration: 60,
      roundsPerPlayer: 1,
      category: 'choice', // 'choice' | 'mix' | categoryId
      showWordToOthers: true,
      // Stop Clock (ساعت مخفی) settings
      scEliminateOvertime: true,
      // Public Goods & Golden Balls settings
      pgRounds: 5, // 3 | 5 | 7
      pgRoundDuration: 60, // 60 | 120 | 0 (no limit)
      pgRevealMode: 'anonymous', // 'anonymous' | 'stingiest' | 'full'
      pgGoldenBalls: true,
      pgTwists: true,
      // Werewords (گرگینه کلمات) settings
      wwWerewolves: 'auto', // 'auto' | 1 | 2 | 3 | 4
      wwMerlins: 1, // 0 | 1 | 2
      wwQuestionMinutes: 2, // 1.5 | 2 | 3 | 4
      wwRounds: 3, // 1 | 2 | 3 | 5
      // Fakin' It (تابلو نکن!) settings
      fiRounds: 3, // 2 | 3 | 5
      fiSpies: 'auto', // 'auto' | 1 | 2
      fiSpyKnowsGesture: true, // boolean
      // Avalon (آوالون) settings
      avPercivalMorgana: true, // boolean
      avMordred: false, // boolean
      avOberon: false, // boolean
      // Fishbowl (تنگ ماهی) settings
      fbWordsPerPlayer: 3, // 2 | 3 | 4 | 5
      fbTurnDuration: 60, // 45 | 60 | 90
      fbAllowPass: true, // boolean
      // Dowr (دُور) settings
      dwTeamSeconds: 150, // 120 | 150 | 180
      dwCategory: 'mix', // 'mix' | categoryId from data/farsi-words.js
      // Reverse Charades (عروسک‌گردان) settings
      rcTurnDuration: 90, // 60 | 90 | 120
      rcRounds: 1, // 1 | 2
      rcMaxPasses: 3, // 2 | 3 | -1 (unlimited)
      rcShowWordToSpectators: true, // boolean
    };

    this.players.set(hostPlayer.id, hostPlayer);
    this.game = this._initGame(this.settings.gameType);
  }

  _initGame(gameType) {
    return createGameInstance(
      gameType,
      this,
      (extra) => this.broadcastState(extra),
      {
        onGameComplete: (summary) => {
          Promise.resolve(persistence.recordGameSession(summary)).catch(() => {});
        },
      }
    );
  }

  _clearLateJoinTimer() {
    if (this.lateJoinTimer) {
      clearTimeout(this.lateJoinTimer);
      this.lateJoinTimer = null;
    }
  }

  clearPendingLateJoins() {
    this._clearLateJoinTimer();
    this.pendingJoinRequest = null;
    this.lateJoinQueue = [];
  }

  _getCurrentActivePlayerId() {
    if (this.game && typeof this.game.getCurrentPlayerId === 'function') {
      return this.game.getCurrentPlayerId();
    }
    return null;
  }

  _pickRandomFallbackApprover(excludeIds = new Set()) {
    const activePlayerId = this._getCurrentActivePlayerId();
    const connected = this.getActivePlayers().filter(
      (p) => p.connected && !excludeIds.has(p.id) && !p.waitingForNextRound
    );
    if (connected.length === 0) return null;

    // Prefer a connected player who is NOT currently holding the phone on their forehead
    const nonActive = connected.filter((p) => p.id !== activePlayerId);
    const pool = nonActive.length > 0 ? nonActive : connected;
    const idx = Math.floor(Math.random() * pool.length);
    return pool[idx];
  }

  _enqueueLateJoin(targetPlayerId) {
    if (
      this.pendingJoinRequest &&
      this.pendingJoinRequest.targetPlayerId === targetPlayerId
    ) {
      return;
    }
    if (!this.lateJoinQueue.includes(targetPlayerId)) {
      this.lateJoinQueue.push(targetPlayerId);
    }
    if (!this.pendingJoinRequest) {
      this._activateNextLateJoin();
    }
  }

  _activateNextLateJoin() {
    this._clearLateJoinTimer();
    this.pendingJoinRequest = null;

    if (!this.game || this.game.phase === 'lobby' || this.game.phase === 'game_over') {
      this.lateJoinQueue = [];
      return;
    }

    while (this.lateJoinQueue.length > 0) {
      const targetPlayerId = this.lateJoinQueue.shift();
      const target = this.players.get(targetPlayerId);
      if (!target || !target.waitingForNextRound) continue;

      const host = this.players.get(this.hostId);
      let approverId = null;
      let escalated = false;

      if (host && host.connected && host.id !== targetPlayerId) {
        approverId = host.id;
        escalated = false;
      } else {
        const fallback = this._pickRandomFallbackApprover(new Set([targetPlayerId, this.hostId]));
        if (fallback) {
          approverId = fallback.id;
          escalated = true;
        }
      }

      if (!approverId) {
        // Nobody connected to approve; safely keep waiting for next round
        continue;
      }

      this.pendingJoinRequest = {
        targetPlayerId,
        username: target.username,
        approverId,
        expiresAt: Date.now() + this.lateJoinTimeoutMs,
        escalated,
      };
      this._scheduleLateJoinTimeout();
      return;
    }
  }

  _scheduleLateJoinTimeout() {
    this._clearLateJoinTimer();
    if (!this.pendingJoinRequest) return;

    this.lateJoinTimer = setTimeout(() => {
      this._handleLateJoinTimeout();
    }, this.lateJoinTimeoutMs);
  }

  _handleLateJoinTimeout() {
    this._clearLateJoinTimer();
    const req = this.pendingJoinRequest;
    if (!req) return;

    if (!this.game || this.game.phase === 'lobby' || this.game.phase === 'game_over') {
      this.clearPendingLateJoins();
      this.broadcastState();
      return;
    }

    if (!req.escalated) {
      const exclude = new Set([req.targetPlayerId, req.approverId, this.hostId]);
      const nextApprover = this._pickRandomFallbackApprover(exclude);
      if (nextApprover) {
        req.approverId = nextApprover.id;
        req.escalated = true;
        req.expiresAt = Date.now() + this.lateJoinTimeoutMs;
        this._scheduleLateJoinTimeout();
        this.broadcastState();
        return;
      }
    }

    // No other eligible approver OR escalated approver also timed out -> safely wait for next round
    this.pendingJoinRequest = null;
    this._activateNextLateJoin();
    this.broadcastState();
  }

  respondToLateJoin(requesterId, targetPlayerId, decision) {
    const req = this.pendingJoinRequest;
    if (!req) return;
    if (req.targetPlayerId !== targetPlayerId) return;
    if (requesterId !== req.approverId) return;
    if (decision !== 'current' && decision !== 'next') return;

    this._clearLateJoinTimer();
    this.pendingJoinRequest = null;

    const target = this.players.get(targetPlayerId);
    const inActiveGame = this.game && this.game.phase !== 'lobby' && this.game.phase !== 'game_over';

    if (decision === 'current' && target && inActiveGame) {
      target.waitingForNextRound = false;
      target.joinedGameAt = Date.now();
      this._activateNextLateJoin();
      if (typeof this.game.addLateJoiner === 'function') {
        this.game.addLateJoiner(targetPlayerId);
        return; // addLateJoiner broadcasts
      }
    } else {
      // 'next' -> stays waitingForNextRound = true
      this._activateNextLateJoin();
    }

    this.touch();
    this.broadcastState();
  }

  switchGame(requesterId, gameType) {
    if (requesterId !== this.hostId) return { error: 'فقط میزبان می‌تواند بازی را تغییر دهد.' };
    if (this.game && this.game.phase !== 'lobby') {
      return { error: 'تغییر بازی فقط در صفحه لابی ممکن است.' };
    }
    if (!isPlayableGame(gameType)) {
      return { error: 'این بازی هنوز فعال نشده و به‌زودی اضافه می‌شود!' };
    }
    if (this.settings.gameType === gameType) return { ok: true };

    this.clearPendingLateJoins();
    if (this.game && typeof this.game.clearTimers === 'function') {
      this.game.clearTimers();
    }
    this.settings.gameType = gameType;
    if (gameType === 'dowr' || gameType === 'reverse-charades') {
      this._ensureDowrTeamsAssigned();
    }
    this.game = this._initGame(gameType);
    this.touch();
    this.broadcastState();
    return { ok: true };
  }

  touch() {
    this.lastActivityAt = Date.now();
  }

  getActivePlayers() {
    return Array.from(this.players.values());
  }

  _ensureOnlineHost(candidateId) {
    const curHost = this.players.get(this.hostId);
    if (!curHost || !curHost.connected) {
      this.hostId = candidateId;
    }
  }

  _attachReclaimedPlayer(existing, wsClient) {
    const prevSocket = this.sockets.get(existing.id);
    // Replace socket BEFORE closing the old one so disconnectPlayer sees
    // `this.sockets.get(playerId) !== prevSocket` and never flickers offline.
    this.sockets.set(existing.id, wsClient);
    existing.connected = true;

    // C8: Never trap an online player under an offline Host
    this._ensureOnlineHost(existing.id);

    if (prevSocket && prevSocket !== wsClient) {
      // C1: Notify previous tab so it stops auto-reconnecting (no ping-pong loop!)
      try {
        if (typeof prevSocket.sendJSON === 'function') {
          prevSocket.sendJSON({
            type: 'session_replaced',
            message: 'نشست شما در تب یا دستگاه دیگری باز شد.',
          });
        }
      } catch (_) {}
      try {
        if (typeof prevSocket.close === 'function') {
          prevSocket.close();
        }
      } catch (_) {}
    }

    Promise.resolve(
      persistence.touchMember({ username: existing.username, displayName: existing.username })
    ).catch(() => {});
    this.broadcastState();
    return existing;
  }

  addOrReconnectPlayer(playerId, rawUsername, wsClient) {
    this.touch();
    const cleanedInput = persistence.cleanUsernameInput(rawUsername);
    const cleanUsername = persistence.normalizeUsername(rawUsername);

    // 1. Reconnect existing player by playerId (when same user or no username supplied)
    if (playerId && this.players.has(playerId)) {
      const existing = this.players.get(playerId);
      if (!cleanedInput || existing.username === cleanUsername) {
        if (cleanedInput) {
          existing.username = cleanUsername;
          existing.name = cleanUsername;
        }
        return this._attachReclaimedPlayer(existing, wsClient);
      }
    }

    // 2. Reclaim existing seat by normalized @username (offline reconnect, browser switch,
    //    cache clear, soft-leave return, OR clean second-tab socket handoff with zero duplicates)
    if (cleanedInput) {
      const existingByUsername = this.getActivePlayers().find(
        (p) => p.username === cleanUsername
      );
      if (existingByUsername) {
        return this._attachReclaimedPlayer(existingByUsername, wsClient);
      }
    }

    // 3. Brand-new player entering the room
    const all = this.getActivePlayers();
    if (all.length >= MAX_PLAYERS_PER_ROOM) {
      return {
        error: `ظرفیت این اتاق پر شده است (حداکثر ${MAX_PLAYERS_PER_ROOM} نفر).`,
      };
    }
    const blueCount = all.filter((p) => p.team === 'blue').length;
    const redCount = all.filter((p) => p.team === 'red').length;
    const team = blueCount <= redCount ? 'blue' : 'red';
    const dwTeam = this._pickAutoDowrTeam(all);

    const isMidGame = Boolean(
      this.game && this.game.phase !== 'lobby' && this.game.phase !== 'game_over'
    );

    const resolvedId =
      isValidClientPlayerId(playerId) && !this.players.has(playerId)
        ? playerId
        : generatePlayerId();

    const newPlayer = {
      id: resolvedId,
      username: cleanUsername,
      name: cleanUsername,
      team,
      dwTeam,
      connected: true,
      joinedAt: Date.now(),
      joinedGameAt: isMidGame ? null : Date.now(),
      waitingForNextRound: isMidGame,
    };
    this.players.set(newPlayer.id, newPlayer);
    this.sockets.set(newPlayer.id, wsClient);

    // C8: Promote brand-new online player if current Host is missing or offline
    this._ensureOnlineHost(newPlayer.id);

    if (isMidGame && supportsMidGameJoin(this.settings.gameType)) {
      this._enqueueLateJoin(newPlayer.id);
    }

    Promise.resolve(
      persistence.touchMember({ username: newPlayer.username, displayName: newPlayer.username })
    ).catch(() => {});
    this.broadcastState();
    return newPlayer;
  }

  disconnectPlayer(playerId, wsClient) {
    if (this.sockets.get(playerId) !== wsClient) return;
    this.sockets.delete(playerId);
    const p = this.players.get(playerId);
    if (p) {
      p.connected = false;
    }

    // Reassign host if host disconnected
    if (this.hostId === playerId) {
      const nextConnected = this.getActivePlayers().find((pl) => pl.connected && pl.id !== playerId);
      if (nextConnected) {
        this.hostId = nextConnected.id;
      }
    }

    // C2/H1/H4: Let active games react to a player going offline (e.g. auto-resolve round)
    if (this.game && typeof this.game.onPlayerDisconnected === 'function') {
      this.game.onPlayerDisconnected(playerId);
    }

    // If the pending approver just disconnected, escalate immediately
    if (this.pendingJoinRequest && this.pendingJoinRequest.approverId === playerId) {
      this._handleLateJoinTimeout();
      return;
    }

    this.broadcastState();
  }

  removePlayer(requesterId, targetId) {
    if (requesterId !== this.hostId && requesterId !== targetId) return;
    if (!this.players.has(targetId)) return;

    const targetPlayer = this.players.get(targetId);
    const isSelfLeave = requesterId === targetId;
    const isMidGame = Boolean(
      this.game && this.game.phase !== 'lobby' && this.game.phase !== 'game_over'
    );

    // Mid-game soft-leave for active participants (H8: waitingForNextRound spectators hard-remove!)
    if (isSelfLeave && isMidGame && targetPlayer && !targetPlayer.waitingForNextRound) {
      this.sockets.delete(targetId);
      targetPlayer.connected = false;

      if (this.hostId === targetId) {
        const nextConnected = this.getActivePlayers().find(
          (pl) => pl.connected && pl.id !== targetId
        );
        if (nextConnected) {
          this.hostId = nextConnected.id;
        }
      }

      if (this.game && typeof this.game.onPlayerDisconnected === 'function') {
        this.game.onPlayerDisconnected(targetId);
      }

      if (this.pendingJoinRequest && this.pendingJoinRequest.approverId === targetId) {
        this._handleLateJoinTimeout();
        return;
      }

      this.touch();
      this.broadcastState();
      return;
    }

    // Hard remove (in lobby / game_over, OR when Host explicitly kicks someone)
    const ws = this.sockets.get(targetId);
    if (ws) {
      if (!isSelfLeave) {
        try {
          ws.sendJSON({ type: 'kicked' });
        } catch (_) {}
      }
      this.sockets.delete(targetId);
    }
    this.players.delete(targetId);

    // Clean up any late-join queue references for removed player
    this.lateJoinQueue = this.lateJoinQueue.filter((id) => id !== targetId);
    if (this.pendingJoinRequest && this.pendingJoinRequest.targetPlayerId === targetId) {
      this._activateNextLateJoin();
    } else if (this.pendingJoinRequest && this.pendingJoinRequest.approverId === targetId) {
      this._handleLateJoinTimeout();
    }

    if (this.players.size === 0) {
      this.clearPendingLateJoins();
      this.game.clearTimers();
      rooms.delete(this.code);
      return;
    }

    if (this.hostId === targetId) {
      const next =
        this.getActivePlayers().find((p) => p.connected) || this.getActivePlayers()[0];
      this.hostId = next.id;
    }

    if (this.game && typeof this.game.onPlayerRemoved === 'function') {
      this.game.onPlayerRemoved(targetId);
    }

    this.broadcastState();
  }

  /**
   * Unconditionally evict a player seat (e.g. after profile deletion) and close their socket.
   */
  evictPlayer(targetId) {
    if (!this.players.has(targetId)) return false;

    const ws = this.sockets.get(targetId);
    if (ws) {
      try {
        ws.sendJSON({ type: 'profile_deleted' });
      } catch (_) {}
      this.sockets.delete(targetId);
      try {
        ws.close();
      } catch (_) {}
    }

    this.players.delete(targetId);
    this.lateJoinQueue = this.lateJoinQueue.filter((id) => id !== targetId);

    if (this.pendingJoinRequest && this.pendingJoinRequest.targetPlayerId === targetId) {
      this._activateNextLateJoin();
    } else if (this.pendingJoinRequest && this.pendingJoinRequest.approverId === targetId) {
      this._handleLateJoinTimeout();
    }

    if (this.players.size === 0) {
      this.clearPendingLateJoins();
      this.game.clearTimers();
      rooms.delete(this.code);
      return true;
    }

    if (this.hostId === targetId) {
      const next =
        this.getActivePlayers().find((p) => p.connected) || this.getActivePlayers()[0];
      if (next) this.hostId = next.id;
    }

    if (this.game && typeof this.game.onPlayerRemoved === 'function') {
      this.game.onPlayerRemoved(targetId);
    } else if (this.game && typeof this.game.onPlayerDisconnected === 'function') {
      this.game.onPlayerDisconnected(targetId);
    }

    this.touch();
    this.broadcastState();
    return true;
  }

  setPlayerTeam(requesterId, targetId, team) {
    if (this.game && this.game.phase !== 'lobby') return; // H2
    if (team !== 'blue' && team !== 'red') return;
    if (requesterId !== targetId && requesterId !== this.hostId) return;
    const p = this.players.get(targetId);
    if (!p) return;
    p.team = team;
    this.touch();
    this.broadcastState();
  }

  balanceTeams() {
    if (this.game && this.game.phase !== 'lobby') return; // H2
    const list = this.getActivePlayers();
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    list.forEach((p, idx) => {
      p.team = idx % 2 === 0 ? 'blue' : 'red';
    });
    this.touch();
    this.broadcastState();
  }

  _pickAutoDowrTeam(existingPlayers) {
    const counts = new Array(8).fill(0);
    for (const p of existingPlayers || []) {
      if (Number.isInteger(p.dwTeam) && p.dwTeam >= 0 && p.dwTeam <= 7) {
        counts[p.dwTeam] += 1;
      }
    }
    for (let t = 0; t < 8; t++) {
      if (counts[t] < 2) return t;
    }
    return 0;
  }

  _ensureDowrTeamsAssigned() {
    const players = this.getActivePlayers();
    const counts = new Array(8).fill(0);
    for (const p of players) {
      if (Number.isInteger(p.dwTeam) && p.dwTeam >= 0 && p.dwTeam <= 7) {
        counts[p.dwTeam] += 1;
      }
    }
    for (const p of players) {
      if (!Number.isInteger(p.dwTeam) || p.dwTeam < 0 || p.dwTeam > 7) {
        let chosen = 0;
        for (let t = 0; t < 8; t++) {
          if (counts[t] < 2) {
            chosen = t;
            break;
          }
        }
        p.dwTeam = chosen;
        counts[chosen] += 1;
      }
    }
  }

  setDowrTeam(requesterId, targetId, teamIndex) {
    if (this.game && this.game.phase !== 'lobby') return;
    const idx = Number(teamIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx > 7) return;
    if (requesterId !== targetId && requesterId !== this.hostId) return;
    const p = this.players.get(targetId);
    if (!p) return;
    p.dwTeam = idx;
    this.touch();
    this.broadcastState();
  }

  dwRandomizeTeams(requesterId) {
    if (this.game && this.game.phase !== 'lobby') return;
    if (requesterId && requesterId !== this.hostId) return;
    const list = this.getActivePlayers();
    for (let i = list.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [list[i], list[j]] = [list[j], list[i]];
    }
    if (list.length === 1) {
      list[0].dwTeam = 0;
    } else if (list.length === 2) {
      list[0].dwTeam = 0;
      list[1].dwTeam = 1;
    } else if (list.length === 3) {
      list[0].dwTeam = 0;
      list[1].dwTeam = 0;
      list[2].dwTeam = 1;
    } else {
      const pairCount = Math.min(8, Math.floor(list.length / 2));
      for (let i = 0; i < list.length; i++) {
        if (i < pairCount * 2) {
          list[i].dwTeam = Math.floor(i / 2);
        } else {
          // Odd extra player joins Team 1 (index 0) cleanly so nobody sits out!
          list[i].dwTeam = 0;
        }
      }
    }
    this.touch();
    this.broadcastState();
  }

  updateSettings(requesterId, patch) {
    if (requesterId !== this.hostId) return;
    if (this.game.phase !== 'lobby') return;

    if (patch.mode === 'teams' || patch.mode === 'ffa') {
      this.settings.mode = patch.mode;
    }
    if (typeof patch.turnDuration === 'number' || typeof patch.turnDuration === 'string') {
      const d = Number(patch.turnDuration);
      if ([30, 45, 60, 90, 120].includes(d)) this.settings.turnDuration = d;
    }
    if (typeof patch.roundsPerPlayer === 'number' || typeof patch.roundsPerPlayer === 'string') {
      const r = Number(patch.roundsPerPlayer);
      if ([1, 2, 3].includes(r)) this.settings.roundsPerPlayer = r;
    }
    if (typeof patch.category === 'string' && patch.category.length <= 32) {
      this.settings.category = patch.category;
    }
    if (typeof patch.showWordToOthers === 'boolean') {
      this.settings.showWordToOthers = patch.showWordToOthers;
    }
    if (typeof patch.scEliminateOvertime === 'boolean') {
      this.settings.scEliminateOvertime = patch.scEliminateOvertime;
    }
    if (typeof patch.pgRounds === 'number' || typeof patch.pgRounds === 'string') {
      const r = Number(patch.pgRounds);
      if ([3, 5, 7].includes(r)) this.settings.pgRounds = r;
    }
    if (typeof patch.pgRoundDuration === 'number' || typeof patch.pgRoundDuration === 'string') {
      const d = Number(patch.pgRoundDuration);
      if ([0, 60, 120].includes(d)) this.settings.pgRoundDuration = d;
    }
    if (['anonymous', 'stingiest', 'full'].includes(patch.pgRevealMode)) {
      this.settings.pgRevealMode = patch.pgRevealMode;
    }
    if (typeof patch.pgGoldenBalls === 'boolean') {
      this.settings.pgGoldenBalls = patch.pgGoldenBalls;
    }
    if (typeof patch.pgTwists === 'boolean') {
      this.settings.pgTwists = patch.pgTwists;
    }
    // Werewords (گرگینه کلمات) settings
    if (patch.wwWerewolves === 'auto') {
      this.settings.wwWerewolves = 'auto';
    } else if (typeof patch.wwWerewolves === 'number' || typeof patch.wwWerewolves === 'string') {
      const w = Number(patch.wwWerewolves);
      if ([1, 2, 3, 4].includes(w)) this.settings.wwWerewolves = w;
    }
    if (typeof patch.wwMerlins === 'number' || typeof patch.wwMerlins === 'string') {
      const m = Number(patch.wwMerlins);
      if ([0, 1, 2].includes(m)) this.settings.wwMerlins = m;
    }
    if (typeof patch.wwQuestionMinutes === 'number' || typeof patch.wwQuestionMinutes === 'string') {
      const qm = Number(patch.wwQuestionMinutes);
      if ([1.5, 2, 3, 4].includes(qm)) this.settings.wwQuestionMinutes = qm;
    }
    if (typeof patch.wwRounds === 'number' || typeof patch.wwRounds === 'string') {
      const r = Number(patch.wwRounds);
      if ([1, 2, 3, 5].includes(r)) this.settings.wwRounds = r;
    }
    // Fakin' It (تابلو نکن!) settings
    if (typeof patch.fiRounds === 'number' || typeof patch.fiRounds === 'string') {
      const r = Number(patch.fiRounds);
      if ([2, 3, 5].includes(r)) this.settings.fiRounds = r;
    }
    if (patch.fiSpies === 'auto') {
      this.settings.fiSpies = 'auto';
    } else if (typeof patch.fiSpies === 'number' || typeof patch.fiSpies === 'string') {
      const sp = Number(patch.fiSpies);
      if ([1, 2].includes(sp)) this.settings.fiSpies = sp;
    }
    if (typeof patch.fiSpyKnowsGesture === 'boolean') {
      this.settings.fiSpyKnowsGesture = patch.fiSpyKnowsGesture;
    }
    // Avalon (آوالون) settings
    if (typeof patch.avPercivalMorgana === 'boolean') {
      this.settings.avPercivalMorgana = patch.avPercivalMorgana;
    }
    if (typeof patch.avMordred === 'boolean') {
      this.settings.avMordred = patch.avMordred;
    }
    if (typeof patch.avOberon === 'boolean') {
      this.settings.avOberon = patch.avOberon;
    }
    // Fishbowl (تنگ ماهی) settings
    if (typeof patch.fbWordsPerPlayer === 'number' || typeof patch.fbWordsPerPlayer === 'string') {
      const w = Number(patch.fbWordsPerPlayer);
      if ([2, 3, 4, 5].includes(w)) this.settings.fbWordsPerPlayer = w;
    }
    if (typeof patch.fbTurnDuration === 'number' || typeof patch.fbTurnDuration === 'string') {
      const d = Number(patch.fbTurnDuration);
      if ([45, 60, 90].includes(d)) this.settings.fbTurnDuration = d;
    }
    if (typeof patch.fbAllowPass === 'boolean') {
      this.settings.fbAllowPass = patch.fbAllowPass;
    }
    // Dowr (دُور) settings
    if (typeof patch.dwTeamSeconds === 'number' || typeof patch.dwTeamSeconds === 'string') {
      const s = Number(patch.dwTeamSeconds);
      if ([120, 150, 180].includes(s)) this.settings.dwTeamSeconds = s;
    }
    if (typeof patch.dwCategory === 'string' && patch.dwCategory.length <= 32) {
      this.settings.dwCategory = patch.dwCategory;
    }
    // Reverse Charades (عروسک‌گردان) settings
    if (typeof patch.rcTurnDuration === 'number' || typeof patch.rcTurnDuration === 'string') {
      const d = Number(patch.rcTurnDuration);
      if ([60, 90, 120].includes(d)) this.settings.rcTurnDuration = d;
    }
    if (typeof patch.rcRounds === 'number' || typeof patch.rcRounds === 'string') {
      const r = Number(patch.rcRounds);
      if ([1, 2].includes(r)) this.settings.rcRounds = r;
    }
    if (typeof patch.rcMaxPasses === 'number' || typeof patch.rcMaxPasses === 'string') {
      const p = Number(patch.rcMaxPasses);
      if ([2, 3, -1].includes(p)) this.settings.rcMaxPasses = p;
    }
    if (typeof patch.rcShowWordToSpectators === 'boolean') {
      this.settings.rcShowWordToSpectators = patch.rcShowWordToSpectators;
    }

    this.touch();
    this.broadcastState();
  }

  _buildRoomSnapshot() {
    const playersList = this.getActivePlayers().map((p) => ({
      id: p.id,
      username: p.username,
      name: p.username,
      team: p.team,
      dwTeam: Number.isInteger(p.dwTeam) ? p.dwTeam : null,
      connected: p.connected,
      isHost: p.id === this.hostId,
      waitingForNextRound: Boolean(p.waitingForNextRound),
    }));

    const pendingJoin = this.pendingJoinRequest
      ? {
          targetPlayerId: this.pendingJoinRequest.targetPlayerId,
          username: this.pendingJoinRequest.username,
          approverId: this.pendingJoinRequest.approverId,
          expiresAt: this.pendingJoinRequest.expiresAt,
          escalated: Boolean(this.pendingJoinRequest.escalated),
        }
      : null;

    return {
      code: this.code,
      hostId: this.hostId,
      settings: this.settings,
      supportsMidGameJoin: supportsMidGameJoin(this.settings.gameType),
      pendingJoinRequest: pendingJoin,
      players: playersList,
    };
  }

  sendStateToPlayer(playerId, extra = {}) {
    const wsClient = this.sockets.get(playerId);
    if (!wsClient) return false;
    const serverTime = Date.now();
    const roomSnapshot = this._buildRoomSnapshot();
    wsClient.sendJSON({
      type: 'state',
      serverTime,
      you: playerId,
      room: roomSnapshot,
      game: this.game.getStateForPlayer(playerId),
      ...extra,
    });
    return true;
  }

  broadcastState(extra = {}) {
    const serverTime = Date.now();
    const roomSnapshot = this._buildRoomSnapshot();

    for (const [playerId, wsClient] of this.sockets.entries()) {
      wsClient.sendJSON({
        type: 'state',
        serverTime,
        you: playerId,
        room: roomSnapshot,
        game: this.game.getStateForPlayer(playerId),
        ...extra,
      });
    }
  }
}

function isValidClientPlayerId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{6,48}$/.test(id);
}

function createRoom(rawUsername, playerId, wsClient, gameType = 'headsup') {
  if (rooms.size >= MAX_ACTIVE_ROOMS) {
    return {
      error: 'ظرفیت اتاق‌های فعال سرور فعلاً پر است. لطفاً چند دقیقه بعد دوباره امتحان کن.',
    };
  }
  const code = generateRoomCode();
  const cleanUsername = persistence.normalizeUsername(rawUsername);
  const hostPlayer = {
    id: isValidClientPlayerId(playerId) ? playerId : generatePlayerId(),
    username: cleanUsername,
    name: cleanUsername,
    team: 'blue',
    dwTeam: 0,
    connected: true,
    joinedAt: Date.now(),
    joinedGameAt: Date.now(),
    waitingForNextRound: false,
  };
  const room = new Room(code, hostPlayer, gameType);
  room.sockets.set(hostPlayer.id, wsClient);
  rooms.set(code, room);
  Promise.resolve(
    persistence.touchMember({ username: hostPlayer.username, displayName: hostPlayer.username })
  ).catch(() => {});
  room.broadcastState();
  return { room, player: hostPlayer };
}

function getRoom(code) {
  return rooms.get(String(code || '').trim());
}

/**
 * Eject all active seats & sockets belonging to a deleted username across every room
 * so deleted accounts cannot remain in active games or resurrect on game_over.
 */
function removeUsernameFromAllRooms(rawUsername) {
  const clean = persistence.cleanUsernameInput(rawUsername);
  if (!clean) return 0;
  let removed = 0;
  for (const room of Array.from(rooms.values())) {
    const matchingIds = [];
    for (const p of room.players.values()) {
      if (p && p.username === clean) matchingIds.push(p.id);
    }
    for (const pid of matchingIds) {
      if (room.evictPlayer(pid)) removed += 1;
    }
  }
  return removed;
}

// Clean up empty rooms after 30 minutes of inactivity, and any idle room older than 4 hours
const cleanupInterval = setInterval(() => {
  const now = Date.now();
  const emptyCutoff = now - 30 * 60 * 1000;
  const maxCutoff = now - 4 * 60 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    const expiredEmpty = room.sockets.size === 0 && room.lastActivityAt < emptyCutoff;
    const expiredMax = room.lastActivityAt < maxCutoff;
    if (expiredEmpty || expiredMax) {
      room.clearPendingLateJoins();
      room.game.clearTimers();
      for (const ws of room.sockets.values()) {
        try {
          ws.close();
        } catch (_) {}
      }
      room.sockets.clear();
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000);
if (cleanupInterval.unref) cleanupInterval.unref();

function shutdownAllRooms() {
  clearInterval(cleanupInterval);
  for (const room of rooms.values()) {
    room.clearPendingLateJoins();
    if (room.game && typeof room.game.clearTimers === 'function') {
      room.game.clearTimers();
    }
    for (const ws of room.sockets.values()) {
      try {
        ws.close(1001);
      } catch (_) {}
    }
    room.sockets.clear();
  }
  rooms.clear();
}

module.exports = {
  Room,
  createRoom,
  getRoom,
  removeUsernameFromAllRooms,
  shutdownAllRooms,
  rooms,
  MAX_ACTIVE_ROOMS,
  MAX_PLAYERS_PER_ROOM,
};
