const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { attachWebSocketServer } = require('./ws');
const { createRoom, getRoom, removeUsernameFromAllRooms } = require('./rooms');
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

const DELETE_RATE_WINDOW_MS = 10 * 60 * 1000;
const DELETE_RATE_MAX = 5;
const deleteRateByIp = new Map();

function getClientIp(req) {
  const xff = req.headers && req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function checkDeleteRateLimit(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  const windowStart = now - DELETE_RATE_WINDOW_MS;
  const stamps = (deleteRateByIp.get(ip) || []).filter((ts) => ts > windowStart);
  if (stamps.length >= DELETE_RATE_MAX) {
    deleteRateByIp.set(ip, stamps);
    return false;
  }
  stamps.push(now);
  deleteRateByIp.set(ip, stamps);
  if (deleteRateByIp.size > 2000) {
    for (const [k, list] of deleteRateByIp.entries()) {
      const kept = list.filter((ts) => ts > windowStart);
      if (kept.length === 0) deleteRateByIp.delete(k);
      else deleteRateByIp.set(k, kept);
    }
  }
  return true;
}

function isSameOrigin(req) {
  const origin = req.headers && req.headers.origin;
  if (!origin) return true;
  const host = String(
    (req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0]
  )
    .trim()
    .toLowerCase();
  if (!host) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    return originHost === host;
  } catch (_) {
    return false;
  }
}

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

  if (pathname === '/api/health' && (method === 'GET' || method === 'HEAD')) {
    persistence.keepAliveIfDue();
    if (method === 'HEAD') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      return res.end();
    }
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
    } catch (_) {
      return sendJSON(res, 400, { ok: false, error: 'نام کاربری نامعتبر است.' });
    }
    if (!decodedUsername || decodedUsername.includes('/') || decodedUsername.includes('\\')) {
      return sendJSON(res, 400, { ok: false, error: 'نام کاربری نامعتبر است.' });
    }
    const result = await persistence.getMemberProfile(decodedUsername);
    return sendJSON(res, result.status || (result.ok ? 200 : 404), result);
  }

  if (pathname.startsWith('/api/members/') && method === 'DELETE') {
    const rawSegment = pathname.slice('/api/members/'.length);
    let decodedUsername = rawSegment;
    try {
      decodedUsername = decodeURIComponent(rawSegment);
    } catch (_) {
      return sendJSON(res, 400, { ok: false, error: 'نام کاربری نامعتبر است.' });
    }
    if (!decodedUsername || decodedUsername.includes('/') || decodedUsername.includes('\\')) {
      return sendJSON(res, 400, { ok: false, error: 'نام کاربری نامعتبر است.' });
    }
    if (!isSameOrigin(req)) {
      return sendJSON(res, 403, { ok: false, error: 'درخواست غیرمجاز است.' });
    }
    const token = req.headers && req.headers['x-member-token'];
    if (!persistence.verifyMemberToken(decodedUsername, token)) {
      return sendJSON(res, 403, { ok: false, error: 'احراز هویت برای حذف پروفایل نامعتبر است.' });
    }
    if (!checkDeleteRateLimit(req)) {
      return sendJSON(res, 429, {
        ok: false,
        error: 'تعداد درخواست‌های حذف بیش از حد مجاز است. لطفاً چند دقیقه بعد دوباره امتحان کن.',
      });
    }
    const result = await persistence.deleteMember(decodedUsername);
    if (result.ok) {
      removeUsernameFromAllRooms(result.username || decodedUsername);
    }
    return sendJSON(res, result.status || (result.ok ? 200 : 400), result);
  }

  // Static files from /public
  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, filePath);

  if (fullPath !== PUBLIC_DIR && !fullPath.startsWith(PUBLIC_DIR + path.sep)) {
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
      case 'ping_sync':
        currentRoom.sendStateToPlayer(currentPlayerId);
        break;
      case 'respond_late_join':
        currentRoom.respondToLateJoin(currentPlayerId, msg.targetPlayerId, msg.decision);
        break;
      case 'start_game':
        if (currentPlayerId === currentRoom.hostId && typeof currentRoom.game.startGame === 'function') {
          const result = currentRoom.game.startGame();
          if (result && result.error) {
            wsClient.sendJSON({ type: 'error', message: result.error });
          }
        }
        break;
      case 'select_category':
        if (typeof currentRoom.game.selectTurnCategory === 'function') {
          currentRoom.game.selectTurnCategory(currentPlayerId, msg.category);
        }
        break;
      case 'start_turn':
        if (typeof currentRoom.game.startTurn === 'function') {
          currentRoom.game.startTurn(currentPlayerId);
        }
        break;
      case 'word_action':
        if (typeof currentRoom.game.handleWordAction === 'function') {
          currentRoom.game.handleWordAction(currentPlayerId, msg.action);
        }
        break;
      case 'toggle_word_status':
        if (typeof currentRoom.game.toggleWordStatus === 'function') {
          currentRoom.game.toggleWordStatus(currentPlayerId, msg.index);
        }
        break;
      case 'end_turn':
        if (typeof currentRoom.game.endTurnEarly === 'function') {
          currentRoom.game.endTurnEarly(currentPlayerId);
        }
        break;
      case 'next_turn':
        if (typeof currentRoom.game.nextTurn === 'function') {
          currentRoom.game.nextTurn(currentPlayerId, msg.expectedTurnIndex);
        }
        break;
      case 'skip_turn':
        if (typeof currentRoom.game.skipTurn === 'function') {
          currentRoom.game.skipTurn(currentPlayerId, msg.expectedTurnIndex);
        }
        break;
      case 'back_to_lobby':
        if (typeof currentRoom.game.returnToLobby === 'function') {
          currentRoom.game.returnToLobby(currentPlayerId);
        }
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
      case 'pg_force_finale':
        if (typeof currentRoom.game.forceResolveFinale === 'function') {
          const res = currentRoom.game.forceResolveFinale(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      // --- Werewords (گرگینه کلمات) actions ---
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
      case 'ww_rotate_mayor':
        if (typeof currentRoom.game.rotateMayor === 'function') {
          const res = currentRoom.game.rotateMayor(currentPlayerId);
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
        if (typeof currentRoom.game.startQuestioning === 'function') {
          const res = currentRoom.game.startQuestioning(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_end_questioning':
        if (typeof currentRoom.game.endQuestioning === 'function') {
          const res = currentRoom.game.endQuestioning(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_confirm_word':
        if (typeof currentRoom.game.confirmWord === 'function') {
          const res = currentRoom.game.confirmWord(currentPlayerId, msg.guessed);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_end_hunt':
        if (typeof currentRoom.game.endHunt === 'function') {
          const res = currentRoom.game.endHunt(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'ww_confirm_hunt':
        if (typeof currentRoom.game.confirmHunt === 'function') {
          const res = currentRoom.game.confirmHunt(currentPlayerId, msg.guessedRight);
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
      // --- Fakin' It (تابلو نکن!) actions ---
      case 'fi_ready':
        if (typeof currentRoom.game.markReady === 'function') {
          const res = currentRoom.game.markReady(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fi_start_countdown':
        if (typeof currentRoom.game.startCountdown === 'function') {
          const res = currentRoom.game.startCountdown(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fi_vote':
        if (typeof currentRoom.game.submitVote === 'function') {
          const res = currentRoom.game.submitVote(currentPlayerId, msg.targetId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fi_close_vote':
        if (typeof currentRoom.game.closeVote === 'function') {
          const res = currentRoom.game.closeVote(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fi_next_task':
        if (typeof currentRoom.game.nextTask === 'function') {
          const res = currentRoom.game.nextTask(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fi_next_round':
        if (typeof currentRoom.game.nextRound === 'function') {
          const res = currentRoom.game.nextRound(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      // --- Avalon (آوالون) actions ---
      case 'av_ready':
        if (typeof currentRoom.game.markReady === 'function') {
          const res = currentRoom.game.markReady(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_start_quests':
        if (typeof currentRoom.game.startQuests === 'function') {
          const res = currentRoom.game.startQuests(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_toggle_pick':
        if (typeof currentRoom.game.togglePick === 'function') {
          const res = currentRoom.game.togglePick(currentPlayerId, msg.targetId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_submit_team':
        if (typeof currentRoom.game.submitTeam === 'function') {
          const res = currentRoom.game.submitTeam(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_skip_leader':
        if (typeof currentRoom.game.skipLeader === 'function') {
          const res = currentRoom.game.skipLeader(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_team_vote':
        if (typeof currentRoom.game.submitTeamVote === 'function') {
          const res = currentRoom.game.submitTeamVote(currentPlayerId, msg.vote);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_close_vote':
        if (typeof currentRoom.game.closeVote === 'function') {
          const res = currentRoom.game.closeVote(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_after_vote':
        if (typeof currentRoom.game.continueAfterVote === 'function') {
          const res = currentRoom.game.continueAfterVote(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_quest_card':
        if (typeof currentRoom.game.submitQuestCard === 'function') {
          const res = currentRoom.game.submitQuestCard(currentPlayerId, msg.card);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_force_quest':
        if (typeof currentRoom.game.forceCompleteQuest === 'function') {
          const res = currentRoom.game.forceCompleteQuest(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_next_quest':
        if (typeof currentRoom.game.nextQuest === 'function') {
          const res = currentRoom.game.nextQuest(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_assassin_preview':
        if (typeof currentRoom.game.previewAssassinate === 'function') {
          const res = currentRoom.game.previewAssassinate(currentPlayerId, msg.targetId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'av_assassinate':
        if (typeof currentRoom.game.submitAssassinate === 'function') {
          const res = currentRoom.game.submitAssassinate(currentPlayerId, msg.targetId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      // --- Fishbowl (تنگ ماهی) actions ---
      case 'fb_submit_words':
        if (typeof currentRoom.game.submitWords === 'function') {
          const res = currentRoom.game.submitWords(currentPlayerId, msg.words);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fb_force_start_bowl':
        if (typeof currentRoom.game.forceStartBowl === 'function') {
          const res = currentRoom.game.forceStartBowl(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fb_start_turn':
        if (typeof currentRoom.game.startTurn === 'function') {
          const res = currentRoom.game.startTurn(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fb_skip_turn':
        if (typeof currentRoom.game.skipTurn === 'function') {
          const res = currentRoom.game.skipTurn(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fb_word_action':
        if (typeof currentRoom.game.handleWordAction === 'function') {
          const res = currentRoom.game.handleWordAction(currentPlayerId, msg.action);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fb_end_turn':
        if (typeof currentRoom.game.endTurnEarly === 'function') {
          const res = currentRoom.game.endTurnEarly(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fb_undo_word':
        if (typeof currentRoom.game.undoWord === 'function') {
          const res = currentRoom.game.undoWord(currentPlayerId, msg.wordId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'fb_next_turn':
        if (typeof currentRoom.game.nextTurn === 'function') {
          const res = currentRoom.game.nextTurn(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      // --- Dowr (دُور) Lobby & In-Game actions ---
      case 'dw_set_team':
        currentRoom.setDowrTeam(
          currentPlayerId,
          msg.targetId || currentPlayerId,
          msg.teamIndex
        );
        break;
      case 'dw_randomize_teams':
        if (currentPlayerId === currentRoom.hostId) {
          currentRoom.dwRandomizeTeams(currentPlayerId);
        }
        break;
      case 'dw_start_play':
        if (typeof currentRoom.game.startPlay === 'function') {
          const res = currentRoom.game.startPlay(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'dw_ready_now':
        if (typeof currentRoom.game.readyNow === 'function') {
          const res = currentRoom.game.readyNow(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'dw_word_guessed':
        if (typeof currentRoom.game.wordGuessed === 'function') {
          const res = currentRoom.game.wordGuessed(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'dw_skip_word':
        if (typeof currentRoom.game.skipWord === 'function') {
          const res = currentRoom.game.skipWord(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'dw_foul':
        if (typeof currentRoom.game.reportFoul === 'function') {
          const res = currentRoom.game.reportFoul(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'dw_undo_last_guess':
        if (typeof currentRoom.game.undoLastGuess === 'function') {
          const res = currentRoom.game.undoLastGuess(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'dw_pause':
        if (typeof currentRoom.game.pauseGame === 'function') {
          const res = currentRoom.game.pauseGame(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'dw_resume':
        if (typeof currentRoom.game.resumeGame === 'function') {
          const res = currentRoom.game.resumeGame(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'dw_host_replace_word':
        if (typeof currentRoom.game.hostReplaceWord === 'function') {
          const res = currentRoom.game.hostReplaceWord(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'dw_skip_player':
        if (typeof currentRoom.game.skipActivePlayer === 'function') {
          const res = currentRoom.game.skipActivePlayer(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'dw_continue_checkpoint':
        if (typeof currentRoom.game.continueCheckpoint === 'function') {
          const res = currentRoom.game.continueCheckpoint(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      // --- Reverse Charades (عروسک‌گردان) actions ---
      case 'rc_start_turn':
        if (typeof currentRoom.game.startTurn === 'function') {
          const res = currentRoom.game.startTurn(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'rc_word_action':
        if (typeof currentRoom.game.handleWordAction === 'function') {
          const res = currentRoom.game.handleWordAction(currentPlayerId, msg.action);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'rc_foul':
        if (typeof currentRoom.game.reportFoul === 'function') {
          const res = currentRoom.game.reportFoul(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'rc_end_turn':
        if (typeof currentRoom.game.endTurnEarly === 'function') {
          const res = currentRoom.game.endTurnEarly(currentPlayerId);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'rc_toggle_word':
        if (typeof currentRoom.game.toggleWordStatus === 'function') {
          const res = currentRoom.game.toggleWordStatus(currentPlayerId, msg.index);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'rc_next_turn':
        if (typeof currentRoom.game.nextTurn === 'function') {
          const res = currentRoom.game.nextTurn(currentPlayerId, msg.expectedTurnIndex);
          if (res && res.error) {
            wsClient.sendJSON({ type: 'error', message: res.error });
          }
        }
        break;
      case 'rc_skip_turn':
        if (typeof currentRoom.game.skipTurn === 'function') {
          const res = currentRoom.game.skipTurn(currentPlayerId, msg.expectedTurnIndex);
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
    console.log(`\n🎉 Group Games Server (بازی‌های دورهمی) running!`);
    console.log(`   Local:   http://localhost:${PORT}`);
    console.log(`   Network: http://${getLocalIP()}:${PORT}\n`);
  });
}

module.exports = { server };
