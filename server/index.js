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
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  if (pathname === '/api/health') {
    const games = getGameCatalog();
    return sendJSON(res, 200, {
      ok: true,
      gamesLive: games.filter((g) => g.status === 'live').length,
      gamesTotal: games.length,
      persistence: persistence.isConfigured(),
    });
  }

  if (pathname === '/api/games') {
    return sendJSON(res, 200, { games: getGameCatalog() });
  }

  if (pathname === '/api/categories') {
    return sendJSON(res, 200, { categories: getCategoryList() });
  }

  if (pathname === '/api/words') {
    const category = parsedUrl.searchParams.get('category') || 'mix';
    const words = getWordsForCategory(category);
    return sendJSON(res, 200, { category, words });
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
      const { room, player } = createRoom(msg.name, msg.playerId, wsClient);
      currentRoom = room;
      currentPlayerId = player.id;
      return;
    }

    if (type === 'join_room') {
      const code = String(msg.code || '').trim();
      const room = getRoom(code);
      if (!room) {
        wsClient.sendJSON({ type: 'error', message: 'اتاقی با این کد پیدا نشد!' });
        return;
      }
      if (currentRoom && currentPlayerId && currentRoom.code !== room.code) {
        currentRoom.disconnectPlayer(currentPlayerId, wsClient);
      }
      const player = room.addOrReconnectPlayer(msg.playerId, msg.name, wsClient);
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

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🎉 Group Games Server (هدزآپ فارسی) running!`);
  console.log(`   Local:   http://localhost:${PORT}`);
  console.log(`   Network: http://${getLocalIP()}:${PORT}\n`);
});
