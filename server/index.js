const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { attachWebSocketServer } = require('./ws');
const { createRoom, getRoom } = require('./rooms');
const { getGameCatalog } = require('./games/registry');
const persistence = require('./platform/persistence');
const { getCategoryList, getWordsForCategory } = require('../data/farsi-words');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJSON(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (_) {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;
  const method = (req.method || 'GET').toUpperCase();

  if (pathname === '/api/health' && method === 'GET') {
    const games = getGameCatalog();
    return sendJSON(res, 200, {
      ok: true,
      gamesLive: games.filter((g) => g.status === 'live').length,
      gamesTotal: games.length,
      persistence: persistence.isConfigured(),
    });
  }

  if (pathname === '/api/games' && method === 'GET') {
    return sendJSON(res, 200, { games: getGameCatalog() });
  }

  if (pathname === '/api/categories' && method === 'GET') {
    return sendJSON(res, 200, { categories: getCategoryList() });
  }

  if (pathname === '/api/words' && method === 'GET') {
    const category = parsedUrl.searchParams.get('category') || 'mix';
    const words = getWordsForCategory(category);
    return sendJSON(res, 200, { category, words });
  }

  // --- Member Username Auth & Profile APIs ---
  if (pathname === '/api/members/signin' && method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await persistence.signInMember(body.username);
      return sendJSON(res, result.status || (result.ok ? 200 : 400), result);
    } catch (err) {
      return sendJSON(res, 400, { ok: false, error: 'درخواست نامعتبر است.' });
    }
  }

  if (pathname === '/api/members/register' && method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = await persistence.registerMember(body.username);
      return sendJSON(res, result.status || (result.ok ? 201 : 400), result);
    } catch (err) {
      return sendJSON(res, 400, { ok: false, error: 'درخواست نامعتبر است.' });
    }
  }

  if (pathname.startsWith('/api/members/') && method === 'GET') {
    const rawSegment = pathname.slice('/api/members/'.length);
    let decodedUsername = rawSegment;
    try {
      decodedUsername = decodeURIComponent(rawSegment);
    } catch (_) {}
    const result = await persistence.getMemberProfile(decodedUsername);
    return sendJSON(res, result.status || (result.ok ? 200 : 404), result);
  }

  // Static files from /public
  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, filePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      // SPA fallback to index.html
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (err2, fallback) => {
        if (err2) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fallback);
      });
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  });
});

attachWebSocketServer(server, (wsClient, _req, handlers) => {
  let currentRoom = null;
  let currentPlayerId = null;

  handlers.onMessage = (rawText) => {
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch (_) {
      return;
    }

    const type = msg.type;

    if (type === 'create_room') {
      if (currentRoom && currentPlayerId) {
        currentRoom.disconnectPlayer(currentPlayerId, wsClient);
      }
      const { room, player } = createRoom(
        msg.username || msg.name,
        msg.playerId,
        wsClient,
        msg.gameType
      );
      currentRoom = room;
      currentPlayerId = player.id;
      return;
    }

    if (type === 'join_room') {
      const code = String(msg.code || '').trim();
      const room = getRoom(code);
      if (!room) {
        wsClient.sendJSON({
          type: 'error',
          code: 'ROOM_NOT_FOUND',
          message: 'اتاقی با این کد پیدا نشد!',
        });
        return;
      }
      if (currentRoom && currentPlayerId && currentRoom.code !== room.code) {
        currentRoom.disconnectPlayer(currentPlayerId, wsClient);
      }
      const player = room.addOrReconnectPlayer(msg.playerId, msg.username || msg.name, wsClient);
      currentRoom = room;
      currentPlayerId = player.id;
      return;
    }

    if (!currentRoom || !currentPlayerId) return;
    currentRoom.touch();

    switch (type) {
      case 'leave_room':
        currentRoom.removePlayer(currentPlayerId, currentPlayerId);
        currentRoom = null;
        currentPlayerId = null;
        break;
      case 'kick_player':
        currentRoom.removePlayer(currentPlayerId, msg.targetId);
        break;
      case 'set_team':
        currentRoom.setPlayerTeam(currentPlayerId, msg.targetId || currentPlayerId, msg.team);
        break;
      case 'balance_teams':
        if (currentPlayerId === currentRoom.hostId) {
          currentRoom.balanceTeams();
        }
        break;
      case 'update_settings':
        currentRoom.updateSettings(currentPlayerId, msg.settings || {});
        break;
      case 'select_game': {
        const resGame = currentRoom.switchGame(currentPlayerId, msg.gameType);
        if (resGame && resGame.error) {
          wsClient.sendJSON({ type: 'error', message: resGame.error });
        }
        break;
      }
      case 'respond_late_join':
        currentRoom.respondToLateJoin(currentPlayerId, msg.targetPlayerId, msg.decision);
        break;
      case 'start_game':
        if (currentPlayerId === currentRoom.hostId) {
          const result = currentRoom.game.startGame();
          if (result && result.error) {
            wsClient.sendJSON({ type: 'error', message: result.error });
          }
        }
        break;
      case 'select_category':
        currentRoom.game.selectTurnCategory(currentPlayerId, msg.category);
        break;
      case 'start_turn':
        currentRoom.game.startTurn(currentPlayerId);
        break;
      case 'word_action':
        currentRoom.game.handleWordAction(currentPlayerId, msg.action);
        break;
      case 'toggle_word_status':
        currentRoom.game.toggleWordStatus(currentPlayerId, msg.index);
        break;
      case 'end_turn':
        currentRoom.game.endTurnEarly(currentPlayerId);
        break;
      case 'next_turn':
        currentRoom.game.nextTurn(currentPlayerId);
        break;
      case 'back_to_lobby':
        currentRoom.game.returnToLobby(currentPlayerId);
        break;
      // --- Stop Clock (ساعت مخفی) actions ---
      case 'sc_set_target':
        if (typeof currentRoom.game.setTargetSeconds === 'function') {
          const res = currentRoom.game.setTargetSeconds(currentPlayerId, msg.seconds);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'sc_ready':
        if (typeof currentRoom.game.toggleReady === 'function') {
          currentRoom.game.toggleReady(currentPlayerId);
        }
        break;
      case 'sc_force_start':
        if (typeof currentRoom.game.forceStartRound === 'function') {
          const res = currentRoom.game.forceStartRound(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'sc_hit':
        if (typeof currentRoom.game.recordHit === 'function') {
          currentRoom.game.recordHit(currentPlayerId, msg.clientElapsedMs);
        }
        break;
      case 'sc_next_round':
        if (typeof currentRoom.game.nextRound === 'function') {
          currentRoom.game.nextRound(currentPlayerId);
        }
        break;
      case 'sc_finish_game':
        if (typeof currentRoom.game.finishGame === 'function') {
          currentRoom.game.finishGame(currentPlayerId);
        }
        break;
      // --- Public Goods & Golden Balls (صندوق مشترک و گلدن بالز) actions ---
      case 'pg_contribute':
        if (typeof currentRoom.game.submitContribution === 'function') {
          const res = currentRoom.game.submitContribution(currentPlayerId, msg.amount);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'pg_force_reveal':
        if (typeof currentRoom.game.forceReveal === 'function') {
          const res = currentRoom.game.forceReveal(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'pg_next':
        if (typeof currentRoom.game.nextStep === 'function') {
          const res = currentRoom.game.nextStep(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'pg_finale_choice':
        if (typeof currentRoom.game.submitFinaleChoice === 'function') {
          const res = currentRoom.game.submitFinaleChoice(currentPlayerId, msg.choice);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'pg_spectator_bet':
        if (typeof currentRoom.game.submitSpectatorBet === 'function') {
          const res = currentRoom.game.submitSpectatorBet(currentPlayerId, msg.bet);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      // --- Werewords x Insider (کلمه مخفی / گرگینه) actions ---
      case 'ww_pick_word':
        if (typeof currentRoom.game.pickWord === 'function') {
          const res = currentRoom.game.pickWord(currentPlayerId, msg.wordIndex);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_reroll_words':
        if (typeof currentRoom.game.rerollWords === 'function') {
          const res = currentRoom.game.rerollWords(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_ready':
        if (typeof currentRoom.game.markReady === 'function') {
          const res = currentRoom.game.markReady(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_start_questioning':
        if (typeof currentRoom.game.forceStartQuestioning === 'function') {
          const res = currentRoom.game.forceStartQuestioning(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_mayor_token':
        if (typeof currentRoom.game.mayorToken === 'function') {
          const res = currentRoom.game.mayorToken(currentPlayerId, msg.token);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_end_questioning':
        if (typeof currentRoom.game.endQuestioningTimeout === 'function') {
          const res = currentRoom.game.endQuestioningTimeout(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_vote_preview':
        if (typeof currentRoom.game.previewVote === 'function') {
          currentRoom.game.previewVote(currentPlayerId, msg.targetId);
        }
        break;
      case 'ww_vote':
        if (typeof currentRoom.game.submitVote === 'function') {
          const res = currentRoom.game.submitVote(currentPlayerId, msg.targetId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_close_vote':
        if (typeof currentRoom.game.forceCloseVote === 'function') {
          const res = currentRoom.game.forceCloseVote(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_next_round':
        if (typeof currentRoom.game.nextRound === 'function') {
          const res = currentRoom.game.nextRound(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      default:
        break;
    }
  };

  handlers.onClose = () => {
    if (currentRoom && currentPlayerId) {
      currentRoom.disconnectPlayer(currentPlayerId, wsClient);
    }
  };
});

function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const list of Object.values(interfaces)) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`\n🎉 Group Games Server (هدزآپ فارسی) running!`);
    console.log(`   Local:   http://localhost:${PORT}`);
    console.log(`   Network: http://${getLocalIP()}:${PORT}\n`);
  });
}

module.exports = { server };
