const { getWordsForCategory, getCategoryMeta } = require('../../data/farsi-words');

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

class HeadsUpGame {
  constructor(room, broadcastFn, hooks = {}) {
    this.room = room;
    this.broadcast = broadcastFn;
    this.hooks = hooks || {};
    this.phase = 'lobby'; // lobby | turn_ready | turn_countdown | turn_active | turn_summary | game_over
    this.gameStartedAt = null;
    this.turnQueue = [];
    this.turnIndex = 0;
    this.scores = {
      teams: { blue: 0, red: 0 },
      players: {},
    };
    this.usedWords = new Set();
    this.currentDeck = [];
    this.currentWord = null;
    this.selectedCategory = 'mix';
    this.turnHistory = []; // { word, status: 'correct' | 'pass', categoryName }
    this.allTurnsLog = []; // summary of each turn for game over stats
    this.countdownEndsAt = null;
    this.turnEndsAt = null;
    this.countdownTimer = null;
    this.turnTimer = null;
    this.lastActionAt = 0;
    this.phaseEnteredAt = Date.now();
  }

  clearTimers() {
    if (this.countdownTimer) {
      clearTimeout(this.countdownTimer);
      this.countdownTimer = null;
    }
    if (this.turnTimer) {
      clearTimeout(this.turnTimer);
      this.turnTimer = null;
    }
  }

  startGame() {
    this.clearTimers();
    const players = this.room.getActivePlayers();
    if (players.length === 0) return { error: 'هیچ بازیکنی در اتاق نیست.' };

    const settings = this.room.settings;
    this.scores = {
      teams: { blue: 0, red: 0 },
      players: {},
    };
    for (const p of players) {
      this.scores.players[p.id] = 0;
    }
    this.usedWords.clear();
    this.allTurnsLog = [];
    this.gameStartedAt = Date.now();
    if (typeof this.room.clearPendingLateJoins === 'function') {
      this.room.clearPendingLateJoins();
    }
    for (const p of players) {
      p.waitingForNextRound = false;
      p.joinedGameAt = this.gameStartedAt;
    }

    // Build turn queue
    const rounds = Math.max(1, Math.min(3, Number(settings.roundsPerPlayer) || 1));
    this.turnQueue = [];

    if (settings.mode === 'teams') {
      // Ensure everyone is on a team
      const blues = players.filter((p) => p.team === 'blue');
      const reds = players.filter((p) => p.team === 'red');
      // If one team is empty, auto-balance
      let teamBlue = blues;
      let teamRed = reds;
      if (players.length >= 2 && (blues.length === 0 || reds.length === 0)) {
        this.room.balanceTeams();
        teamBlue = players.filter((p) => p.team === 'blue');
        teamRed = players.filter((p) => p.team === 'red');
      }

      const maxLen = Math.max(teamBlue.length, teamRed.length);
      for (let r = 0; r < rounds; r++) {
        for (let i = 0; i < maxLen; i++) {
          if (teamBlue.length > 0) {
            this.turnQueue.push(teamBlue[i % teamBlue.length].id);
          }
          if (teamRed.length > 0) {
            this.turnQueue.push(teamRed[i % teamRed.length].id);
          }
        }
      }
      // Fallback if 1 player solo testing
      if (this.turnQueue.length === 0) {
        for (let r = 0; r < rounds; r++) {
          this.turnQueue.push(players[0].id);
        }
      }
    } else {
      const shuffledIds = players.map((p) => p.id);
      for (let r = 0; r < rounds; r++) {
        for (const id of shuffledIds) {
          this.turnQueue.push(id);
        }
      }
    }

    this.turnIndex = 0;
    this._prepareTurn();
    return { ok: true };
  }

  _prepareTurn() {
    this.clearTimers();
    if (this.turnIndex >= this.turnQueue.length) {
      this.phase = 'game_over';
      this.currentWord = null;
      this.turnHistory = [];
      if (typeof this.room.clearPendingLateJoins === 'function') {
        this.room.clearPendingLateJoins();
      }
      this._emitGameComplete();
      this.broadcast();
      return;
    }

    this.phase = 'turn_ready';
    this.phaseEnteredAt = Date.now();
    this.turnHistory = [];
    this.currentWord = null;
    this.countdownEndsAt = null;
    this.turnEndsAt = null;

    const configuredCat = this.room.settings.category;
    this.selectedCategory = configuredCat === 'choice' ? 'mix' : configuredCat || 'mix';
    this.broadcast();
  }

  _emitGameComplete() {
    if (!this.hooks || typeof this.hooks.onGameComplete !== 'function') return;

    const endedAt = Date.now();
    const startedAt = this.gameStartedAt || endedAt;
    const durationSeconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
    const mode = this.room.settings.mode || 'teams';
    const players = this.room.getActivePlayers().filter((p) => !p.waitingForNextRound);

    let winnerSummary = { mode };
    const winnerPlayerIds = new Set();

    const allowWin = players.length >= 2;
    if (mode === 'teams') {
      const blue = this.scores.teams.blue || 0;
      const red = this.scores.teams.red || 0;
      const winningTeam = blue > red ? 'blue' : red > blue ? 'red' : 'tie';
      winnerSummary = { mode, winningTeam, scores: { blue, red } };
      if (allowWin && winningTeam !== 'tie') {
        for (const p of players) {
          if (p.team === winningTeam) winnerPlayerIds.add(p.id);
        }
      }
    } else {
      const topScore = Math.max(0, ...players.map((p) => this.scores.players[p.id] || 0));
      const winners =
        allowWin && topScore > 0
          ? players.filter((p) => (this.scores.players[p.id] || 0) === topScore)
          : [];
      for (const w of winners) winnerPlayerIds.add(w.id);
      winnerSummary = {
        mode,
        topScore,
        winnerNames: winners.map((w) => w.username || w.name),
      };
    }

    const turnsByPlayer = new Map();
    for (const log of this.allTurnsLog) {
      const entry = turnsByPlayer.get(log.playerId) || { turns: 0, correct: 0, passed: 0 };
      entry.turns += 1;
      entry.correct += log.correct || 0;
      entry.passed += log.passed || 0;
      turnsByPlayer.set(log.playerId, entry);
    }

    const participants = players.map((p) => {
      const stats = turnsByPlayer.get(p.id) || { turns: 0, correct: 0, passed: 0 };
      const playerStart = p.joinedGameAt || startedAt;
      const playerSeconds = Math.max(0, Math.round((endedAt - playerStart) / 1000));
      const handle = p.username || p.name;
      return {
        playerId: p.id,
        username: handle,
        displayName: handle,
        team: mode === 'teams' ? p.team : null,
        score: this.scores.players[p.id] || 0,
        won: winnerPlayerIds.has(p.id),
        secondsPlayed: playerSeconds,
        metrics: {
          turnsPlayed: stats.turns,
          wordsCorrect: stats.correct,
          wordsPassed: stats.passed,
        },
      };
    });

    try {
      this.hooks.onGameComplete({
        roomCode: this.room.code,
        gameType: 'headsup',
        mode,
        startedAt,
        endedAt,
        durationSeconds,
        winnerSummary,
        participants,
      });
    } catch (_) {}
  }

  getCurrentPlayerId() {
    return this.turnQueue[this.turnIndex] || null;
  }

  selectTurnCategory(playerId, categoryId) {
    if (this.phase !== 'turn_ready') return;
    if (playerId !== this.getCurrentPlayerId() && playerId !== this.room.hostId) return;
    this.selectedCategory = categoryId || 'mix';
    this.broadcast();
  }

  startTurn(playerId) {
    if (this.phase !== 'turn_ready') return;
    if (playerId !== this.getCurrentPlayerId() && playerId !== this.room.hostId) return;

    this.clearTimers();
    const categoryId =
      this.room.settings.category === 'choice'
        ? this.selectedCategory
        : this.room.settings.category || 'mix';

    // Build deck excluding already used words
    const allItems = getWordsForCategory(categoryId);
    let unused = allItems.filter((item) => !this.usedWords.has(item.word));
    if (unused.length < 10) {
      // Reset used words for this category if running low
      unused = allItems;
    }
    this.currentDeck = shuffle(unused);
    this.turnHistory = [];
    this.currentWord = null;

    // 3-second synced countdown
    this.phase = 'turn_countdown';
    const countdownMs = 3000;
    this.countdownEndsAt = Date.now() + countdownMs;
    this.broadcast();

    this.countdownTimer = setTimeout(() => {
      this._beginActiveTurn();
    }, countdownMs);
  }

  _beginActiveTurn() {
    this.clearTimers();
    this.phase = 'turn_active';
    const durationSec = Math.max(20, Math.min(180, Number(this.room.settings.turnDuration) || 60));
    this.turnEndsAt = Date.now() + durationSec * 1000;
    this.lastActionAt = 0;
    this._drawNextWord();
    this.broadcast();

    this.turnTimer = setTimeout(() => {
      this._finishTurn();
    }, durationSec * 1000);
  }

  _drawNextWord() {
    if (this.currentDeck.length === 0) {
      const categoryId =
        this.room.settings.category === 'choice'
          ? this.selectedCategory
          : this.room.settings.category || 'mix';
      this.currentDeck = shuffle(getWordsForCategory(categoryId));
    }
    const next = this.currentDeck.pop();
    if (next) {
      this.usedWords.add(next.word);
      this.currentWord = next;
    }
  }

  handleWordAction(playerId, action) {
    if (this.phase !== 'turn_active') return;
    const actor = this.room.players.get(playerId);
    if (!actor || actor.waitingForNextRound) return;
    if (action !== 'correct' && action !== 'pass') return;

    const activePlayerId = this.getCurrentPlayerId();
    const activePlayer = this.room.players.get(activePlayerId);
    const isActive = playerId === activePlayerId;
    const isHost = playerId === this.room.hostId;
    const mode = this.room.settings.mode || 'teams';
    if (!isActive && !isHost) {
      if (mode === 'teams' && activePlayer && activePlayer.team && actor.team !== activePlayer.team) {
        return; // Opposing team cannot trigger remote pass/correct
      }
    }

    const now = Date.now();
    if (now - this.lastActionAt < 650) return; // Server-side debounce against simultaneous taps/sensor
    this.lastActionAt = now;

    if (!this.currentWord) return;

    this.turnHistory.push({
      word: this.currentWord.word,
      categoryName: this.currentWord.categoryName,
      status: action,
    });

    if (action === 'correct') {
      this.scores.players[activePlayerId] = (this.scores.players[activePlayerId] || 0) + 1;
      if (this.room.settings.mode === 'teams' && activePlayer && activePlayer.team) {
        this.scores.teams[activePlayer.team] = (this.scores.teams[activePlayer.team] || 0) + 1;
      }
    }

    this._drawNextWord();
    this.broadcast({ lastAction: { action, by: playerId, at: now } });
  }

  endTurnEarly(playerId) {
    if (this.phase !== 'turn_active' && this.phase !== 'turn_countdown') return;
    if (playerId !== this.getCurrentPlayerId() && playerId !== this.room.hostId) return;
    this._finishTurn();
  }

  _finishTurn() {
    this.clearTimers();
    this.phase = 'turn_summary';
    const activePlayerId = this.getCurrentPlayerId();
    const activePlayer = this.room.players.get(activePlayerId);
    const correctCount = this.turnHistory.filter((h) => h.status === 'correct').length;

    this.allTurnsLog.push({
      playerId: activePlayerId,
      playerName: activePlayer ? activePlayer.name : 'بازیکن',
      team: activePlayer ? activePlayer.team : null,
      correct: correctCount,
      passed: this.turnHistory.length - correctCount,
      category: getCategoryMeta(this.selectedCategory),
    });

    this.currentWord = null;
    this.turnEndsAt = null;
    this.countdownEndsAt = null;
    this.broadcast();
  }

  toggleWordStatus(playerId, index) {
    if (this.phase !== 'turn_summary') return;
    const activePlayerId = this.getCurrentPlayerId();
    if (playerId !== this.room.hostId && playerId !== activePlayerId) return;

    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.turnHistory.length) return;

    const item = this.turnHistory[idx];
    const wasCorrect = item.status === 'correct';
    item.status = wasCorrect ? 'pass' : 'correct';
    const delta = wasCorrect ? -1 : 1;

    if (activePlayerId) {
      this.scores.players[activePlayerId] = Math.max(
        0,
        (this.scores.players[activePlayerId] || 0) + delta
      );
    }

    const activePlayer = activePlayerId ? this.room.players.get(activePlayerId) : null;
    const latestLog =
      this.allTurnsLog.length > 0 ? this.allTurnsLog[this.allTurnsLog.length - 1] : null;
    const team = (activePlayer && activePlayer.team) || (latestLog && latestLog.team);
    if (this.room.settings.mode === 'teams' && team) {
      this.scores.teams[team] = Math.max(0, (this.scores.teams[team] || 0) + delta);
    }

    if (latestLog) {
      const correctCount = this.turnHistory.filter((h) => h.status === 'correct').length;
      latestLog.correct = correctCount;
      latestLog.passed = this.turnHistory.length - correctCount;
    }

    this.broadcast();
  }

  nextTurn(playerId, expectedTurnIndex) {
    // Strictly advance from turn_summary ONLY — prevents simultaneous Active+Host taps
    // or double-taps from accidentally skipping the next player's turn_ready!
    if (this.phase !== 'turn_summary') return;
    if (playerId !== this.room.hostId && playerId !== this.getCurrentPlayerId()) return;
    if (
      expectedTurnIndex !== undefined &&
      expectedTurnIndex !== null &&
      Number(expectedTurnIndex) !== this.turnIndex
    ) {
      return;
    }
    this.turnIndex += 1;
    this._prepareTurn();
  }

  skipTurn(playerId, expectedTurnIndex) {
    // Host-only explicit skip during turn_ready, with 1.2s transition guard + turnIndex match
    if (this.phase !== 'turn_ready') return;
    if (playerId !== this.room.hostId) return;
    if (Date.now() - (this.phaseEnteredAt || 0) < 1200) return;
    if (
      expectedTurnIndex !== undefined &&
      expectedTurnIndex !== null &&
      Number(expectedTurnIndex) !== this.turnIndex
    ) {
      return;
    }
    this.turnIndex += 1;
    this._prepareTurn();
  }

  addLateJoiner(playerId) {
    if (this.phase === 'lobby' || this.phase === 'game_over') return;
    if (!this.room.players.has(playerId)) return;

    if (this.scores.players[playerId] === undefined) {
      this.scores.players[playerId] = 0;
    }

    // Append cleanly to the end of the turn queue without disrupting the active turn
    const remainingQueue = this.turnQueue.slice(this.turnIndex);
    if (!remainingQueue.includes(playerId)) {
      this.turnQueue.push(playerId);
    }

    this.broadcast();
  }

  onPlayerRemoved(removedId) {
    if (this.phase === 'lobby' || this.phase === 'game_over') return;

    const currentActiveId = this.getCurrentPlayerId();
    const wasActive = removedId === currentActiveId;

    // Remove all remaining/upcoming occurrences of removedId from turnQueue
    const past = this.turnQueue.slice(0, this.turnIndex);
    const currentAndFuture = this.turnQueue
      .slice(this.turnIndex)
      .filter((id) => id !== removedId);
    this.turnQueue = [...past, ...currentAndFuture];

    if (wasActive) {
      this.clearTimers();
      this._prepareTurn();
    } else {
      this.broadcast();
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
    this.currentWord = null;
    this.turnHistory = [];
    this.turnEndsAt = null;
    this.countdownEndsAt = null;
    this.broadcast();
  }

  getStateForPlayer(viewerId) {
    const activePlayerId = this.getCurrentPlayerId();
    const activePlayer = activePlayerId ? this.room.players.get(activePlayerId) : null;
    const isActiveViewer = viewerId === activePlayerId;
    const canSeeWord =
      this.phase === 'turn_active' &&
      (isActiveViewer || Boolean(this.room.settings.showWordToOthers));

    const activeCategoryId =
      this.room.settings.category === 'choice'
        ? this.selectedCategory
        : this.room.settings.category || 'mix';

    return {
      phase: this.phase,
      turnIndex: this.turnIndex,
      totalTurns: this.turnQueue.length,
      activePlayerId,
      activePlayerName: activePlayer ? activePlayer.name : null,
      activePlayerTeam: activePlayer ? activePlayer.team : null,
      selectedCategory: getCategoryMeta(activeCategoryId),
      canChooseCategory: this.room.settings.category === 'choice',
      countdownEndsAt: this.countdownEndsAt,
      turnEndsAt: this.turnEndsAt,
      currentWord: canSeeWord ? this.currentWord : null,
      turnHistory: this.turnHistory,
      turnCorrectCount: this.turnHistory.filter((h) => h.status === 'correct').length,
      scores: this.scores,
      allTurnsLog: this.allTurnsLog,
    };
  }
}

module.exports = { HeadsUpGame };
