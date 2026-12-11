const crypto = require('crypto');
const { createGameInstance, isPlayableGame } = require('./games/registry');
const persistence = require('./platform/persistence');

const rooms = new Map();

function generateRoomCode() {
  for (let attempt = 0; attempt < 50; attempt++) {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    if (!rooms.has(code)) return code;
  }
  return String(Math.floor(10000 + Math.random() * 90000));
}

function generatePlayerId() {
  return crypto.randomBytes(6).toString('hex');
}

class Room {
  constructor(code, hostPlayer) {
    this.code = code;
    this.hostId = hostPlayer.id;
    this.createdAt = Date.now();
    this.lastActivityAt = Date.now();
    this.players = new Map();
    this.sockets = new Map(); // playerId -> wsClient

    this.settings = {
      gameType: 'headsup',
      mode: 'teams', // 'teams' | 'ffa'
      turnDuration: 60,
      roundsPerPlayer: 1,
      category: 'choice', // 'choice' | 'mix' | categoryId
      showWordToOthers: true,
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

  switchGame(requesterId, gameType) {
    if (requesterId !== this.hostId) return { error: 'فقط میزبان می‌تواند بازی را تغییر دهد.' };
    if (this.game && this.game.phase !== 'lobby') {
      return { error: 'تغییر بازی فقط در صفحه لابی ممکن است.' };
    }
    if (!isPlayableGame(gameType)) {
      return { error: 'این بازی هنوز فعال نشده و به‌زودی اضافه می‌شود!' };
    }
    if (this.settings.gameType === gameType) return { ok: true };

    if (this.game && typeof this.game.clearTimers === 'function') {
      this.game.clearTimers();
    }
    this.settings.gameType = gameType;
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

  addOrReconnectPlayer(playerId, name, wsClient) {
    this.touch();
    const cleanName = String(name || '').trim().slice(0, 20) || 'بازیکن';

    if (playerId && this.players.has(playerId)) {
      const existing = this.players.get(playerId);
      existing.connected = true;
      if (cleanName) existing.name = cleanName;
      this.sockets.set(playerId, wsClient);
      Promise.resolve(
        persistence.touchMember({ username: existing.name, displayName: existing.name })
      ).catch(() => {});
      this.broadcastState();
      return existing;
    }

    // Assign balanced team automatically
    const all = this.getActivePlayers();
    const blueCount = all.filter((p) => p.team === 'blue').length;
    const redCount = all.filter((p) => p.team === 'red').length;
    const team = blueCount <= redCount ? 'blue' : 'red';

    const newPlayer = {
      id: playerId || generatePlayerId(),
      name: cleanName,
      team,
      connected: true,
      joinedAt: Date.now(),
    };
    this.players.set(newPlayer.id, newPlayer);
    this.sockets.set(newPlayer.id, wsClient);

    if (!this.hostId || !this.players.has(this.hostId)) {
      this.hostId = newPlayer.id;
    }

    Promise.resolve(
      persistence.touchMember({ username: newPlayer.name, displayName: newPlayer.name })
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

    // If in lobby and host disconnected, reassign host to another connected player
    if (this.hostId === playerId) {
      const nextConnected = this.getActivePlayers().find((pl) => pl.connected && pl.id !== playerId);
      if (nextConnected) {
        this.hostId = nextConnected.id;
      }
    }

    this.broadcastState();
  }

  removePlayer(requesterId, targetId) {
    if (requesterId !== this.hostId && requesterId !== targetId) return;
    if (!this.players.has(targetId)) return;

    const ws = this.sockets.get(targetId);
    if (ws) {
      try {
        ws.sendJSON({ type: 'kicked' });
      } catch (_) {}
      this.sockets.delete(targetId);
    }
    this.players.delete(targetId);

    if (this.players.size === 0) {
      this.game.clearTimers();
      rooms.delete(this.code);
      return;
    }

    if (this.hostId === targetId) {
      const next =
        this.getActivePlayers().find((p) => p.connected) || this.getActivePlayers()[0];
      this.hostId = next.id;
    }

    this.broadcastState();
  }

  setPlayerTeam(requesterId, targetId, team) {
    if (team !== 'blue' && team !== 'red') return;
    if (requesterId !== targetId && requesterId !== this.hostId) return;
    const p = this.players.get(targetId);
    if (!p) return;
    p.team = team;
    this.touch();
    this.broadcastState();
  }

  balanceTeams() {
    const list = this.getActivePlayers();
    // Shuffle for fairness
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

    this.touch();
    this.broadcastState();
  }

  broadcastState(extra = {}) {
    const serverTime = Date.now();
    const playersList = this.getActivePlayers().map((p) => ({
      id: p.id,
      name: p.name,
      team: p.team,
      connected: p.connected,
      isHost: p.id === this.hostId,
    }));

    for (const [playerId, wsClient] of this.sockets.entries()) {
      wsClient.sendJSON({
        type: 'state',
        serverTime,
        you: playerId,
        room: {
          code: this.code,
          hostId: this.hostId,
          settings: this.settings,
          players: playersList,
        },
        game: this.game.getStateForPlayer(playerId),
        ...extra,
      });
    }
  }
}

function createRoom(hostName, playerId, wsClient) {
  const code = generateRoomCode();
  const cleanName = String(hostName || '').trim().slice(0, 20) || 'میزبان';
  const hostPlayer = {
    id: playerId || generatePlayerId(),
    name: cleanName,
    team: 'blue',
    connected: true,
    joinedAt: Date.now(),
  };
  const room = new Room(code, hostPlayer);
  room.sockets.set(hostPlayer.id, wsClient);
  rooms.set(code, room);
  Promise.resolve(
    persistence.touchMember({ username: hostPlayer.name, displayName: hostPlayer.name })
  ).catch(() => {});
  room.broadcastState();
  return { room, player: hostPlayer };
}

function getRoom(code) {
  return rooms.get(String(code || '').trim());
}

// Clean up idle rooms older than 4 hours
setInterval(() => {
  const cutoff = Date.now() - 4 * 60 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    if (room.lastActivityAt < cutoff && room.sockets.size === 0) {
      room.game.clearTimers();
      rooms.delete(code);
    }
  }
}, 15 * 60 * 1000);

module.exports = {
  createRoom,
  getRoom,
  rooms,
};
