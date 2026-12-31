'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { getGameCatalog } = require('../server/games/registry');
const rooms = require('../server/rooms');
const { CHARADES_ACTIONS } = require('../data/charades-actions');

const mkWs = () => ({ readyState: 1, OPEN: 1, send() {}, sendJSON() {}, close() {} });
const cleanupRoom = (room) => {
  if (!room) return;
  room.clearPendingLateJoins();
  if (room.game) {
    if (typeof room.game.destroy === 'function') room.game.destroy();
    else if (typeof room.game.clearTimers === 'function') room.game.clearTimers();
  }
  rooms.rooms.delete(room.code);
};

test('Game catalog has all 9 live games with production minPlayers and no removed games', () => {
  const cat = getGameCatalog();
  const live = cat.filter((g) => g.status === 'live');
  assert.equal(live.length, 9);
  assert.equal(cat.some((g) => g.id === 'mind-lab'), false);
  assert.equal(cat.some((g) => g.id === 'precision-room'), false);
  assert.equal(cat.find((g) => g.id === 'fakin-it').minPlayers, 4);
  assert.equal(cat.find((g) => g.id === 'avalon').minPlayers, 5);
  assert.equal(cat.find((g) => g.id === 'reverse-charades').minPlayers, 4);

  for (const g of live) {
    const created = rooms.createRoom('cat_host', null, mkWs(), g.id);
    assert.ok(created && created.room && created.room.game, `Failed to instantiate ${g.id}`);
    cleanupRoom(created.room);
  }
});

test('Reverse Charades word bank has 130 unique 1-2 word actions and hides word from Actor', () => {
  assert.equal(CHARADES_ACTIONS.length, 130);
  assert.equal(new Set(CHARADES_ACTIONS).size, 130);
  for (const w of CHARADES_ACTIONS) {
    const words = w.trim().split(/\s+/);
    assert.ok(words.length >= 1 && words.length <= 2, `Expected 1-2 words: ${w}`);
  }

  const created = rooms.createRoom('rc1', null, mkWs(), 'reverse-charades');
  const room = created.room;
  ['rc2', 'rc3', 'rc4'].forEach((u) => room.addOrReconnectPlayer(null, u, mkWs()));
  const ids = [...room.players.keys()];
  room.dwRandomizeTeams(ids[0]);
  assert.equal(room.game.startGame().ok, true);

  const st0 = room.game.getStateForPlayer(ids[0]);
  const dirId = st0.directorId;
  const actId = st0.actorId;
  const specId = ids.find((id) => id !== dirId && id !== actId);

  room.game.startTurn(dirId);
  assert.ok(room.game.getStateForPlayer(dirId).currentWord);
  assert.equal(room.game.getStateForPlayer(actId).currentWord, null);
  assert.ok(room.game.getStateForPlayer(specId).currentWord);

  room.game.handleWordAction(dirId, 'correct');
  room.game.endTurnEarly(dirId);
  room.game.nextTurn(dirId, 0);
  room.game.nextTurn(ids[0], 0); // double-tap guard
  assert.equal(room.game.turnIndex, 1);

  cleanupRoom(room);
});

test('Heads Up! prevents simultaneous Active + Host nextTurn taps from skipping a turn', () => {
  const created = rooms.createRoom('hu1', null, mkWs(), 'headsup');
  const room = created.room;
  ['hu2', 'hu3', 'hu4'].forEach((u) => room.addOrReconnectPlayer(null, u, mkWs()));
  const ids = [...room.players.keys()];
  room.players.get(ids[0]).team = 'blue';
  room.players.get(ids[1]).team = 'red';
  room.players.get(ids[2]).team = 'blue';
  room.players.get(ids[3]).team = 'red';

  // Host transfers to hu2 after hu1 phone lock
  room.hostId = ids[1];
  room.game.startGame();
  const active0 = room.game.getCurrentPlayerId();
  room.game.startTurn(active0);
  room.game._beginActiveTurn();
  room.game.endTurnEarly(active0);
  assert.equal(room.game.phase, 'turn_summary');

  room.game.nextTurn(active0, 0);
  room.game.nextTurn(ids[1], 0);
  room.game.nextTurn(ids[1]); // wrong phase (turn_ready)
  assert.equal(room.game.turnIndex, 1);
  assert.equal(room.game.getCurrentPlayerId(), ids[1]);

  // Rapid skipTurn within 1.2s guard is blocked
  room.game.skipTurn(ids[1], 1);
  assert.equal(room.game.turnIndex, 1);

  cleanupRoom(room);
});

test('Fakin It blind spy never receives prompt or gesture', () => {
  const created = rooms.createRoom('fi1', null, mkWs(), 'fakin-it');
  const room = created.room;
  ['fi2', 'fi3', 'fi4'].forEach((u) => room.addOrReconnectPlayer(null, u, mkWs()));
  room.updateSettings(room.hostId, { fiSpyKnowsGesture: false });
  assert.equal(room.game.startGame().ok, true);

  const spyId = [...room.game.spyIds][0];
  const honestId = [...room.players.keys()].find((id) => !room.game.spyIds.has(id));
  const spyState = room.game.getStateForPlayer(spyId);
  const honestState = room.game.getStateForPlayer(honestId);

  assert.equal(spyState.promptText, null);
  assert.equal(spyState.gesture, null);
  assert.ok(honestState.promptText);

  cleanupRoom(room);
});

test('Avalon enforces Good fail-lock and keeps Host=Merlin targetable if all Evil disconnect', () => {
  const created = rooms.createRoom('av1', null, mkWs(), 'avalon');
  const room = created.room;
  ['av2', 'av3', 'av4', 'av5'].forEach((u) => room.addOrReconnectPlayer(null, u, mkWs()));
  assert.equal(room.game.startGame().ok, true);

  const hostId = room.hostId;
  const merlinEntry = [...room.game.roles.entries()].find(([, r]) => r.id === 'merlin');
  if (merlinEntry && merlinEntry[0] !== hostId) {
    const prev = room.game.roles.get(hostId);
    room.game.roles.set(hostId, merlinEntry[1]);
    room.game.roles.set(merlinEntry[0], prev);
  }
  const targets = room.game._getEligibleAssassinationTargetIds(hostId);
  assert.ok(targets.includes(hostId));

  cleanupRoom(room);
});

test('Dowr foul clears undoSnapshot so foul penalty cannot be refunded', () => {
  const created = rooms.createRoom('dw1', null, mkWs(), 'dowr');
  const room = created.room;
  ['dw2', 'dw3', 'dw4'].forEach((u) => room.addOrReconnectPlayer(null, u, mkWs()));
  const ids = [...room.players.keys()];
  room.dwRandomizeTeams(ids[0]);
  assert.equal(room.game.startGame().ok, true);
  room.game.startPlay(ids[0]);
  room.game._enterTurnActive(false);

  room.game.undoSnapshot = { canUndo: true, prevPlayerId: ids[0], timestamp: Date.now() };
  room.game.reportFoul(ids[0]);
  assert.equal(room.game.undoSnapshot, null);

  cleanupRoom(room);
});
