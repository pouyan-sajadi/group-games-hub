'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');

const {
  getClientIp,
  isSameOrigin,
  getSecurityHeaders,
  safeParseUrl,
  SlidingWindowRateLimiter,
  CSP_POLICY,
} = require('../server/security');
const { WebSocketClient, attachWebSocketServer, MAX_PAYLOAD_BYTES } = require('../server/ws');
const rooms = require('../server/rooms');
const persistence = require('../server/platform/persistence');

function createMaskedFrame(opcode, payloadBuf, fin = true) {
  const maskKey = crypto.randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else {
    header = Buffer.alloc(4);
    header[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payloadBuf[i] ^ maskKey[i % 4];
  }
  return Buffer.concat([header, maskKey, masked]);
}

function makeFakeSocket() {
  const sock = new EventEmitter();
  sock.written = [];
  sock.destroyed = false;
  sock.write = (buf) => {
    sock.written.push(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf)));
    return true;
  };
  sock.setNoDelay = () => {};
  sock.destroy = () => {
    sock.destroyed = true;
  };
  return sock;
}

test('getClientIp prefers CF-Connecting-IP and rightmost X-Forwarded-For over spoofed leftmost', () => {
  assert.equal(
    getClientIp({
      headers: {
        'cf-connecting-ip': '203.0.113.9',
        'x-forwarded-for': '1.2.3.4, 203.0.113.9',
      },
      socket: { remoteAddress: '10.0.0.1' },
    }),
    '203.0.113.9'
  );

  // Attacker spoofs leftmost X-Forwarded-For; rightmost proxy-appended IP must be used
  assert.equal(
    getClientIp({
      headers: { 'x-forwarded-for': '8.8.8.8, 198.51.100.42' },
      socket: { remoteAddress: '10.0.0.1' },
    }),
    '198.51.100.42'
  );

  assert.equal(
    getClientIp({ headers: {}, socket: { remoteAddress: '127.0.0.1' } }),
    '127.0.0.1'
  );
});

test('isSameOrigin enforces host match and blocks cross-origin and non-http protocols', () => {
  assert.equal(
    isSameOrigin({ headers: { host: 'groupgame.live', origin: 'https://groupgame.live' } }),
    true
  );
  assert.equal(
    isSameOrigin({ headers: { host: 'groupgame.live', origin: 'https://evil.example' } }),
    false
  );
  assert.equal(
    isSameOrigin({ headers: { host: 'groupgame.live', origin: 'javascript://groupgame.live' } }),
    false
  );
  assert.equal(isSameOrigin({ headers: { host: 'groupgame.live' } }), true);
});

test('getSecurityHeaders emits CSP script-src self, HSTS on HTTPS, and preserves motion sensors', () => {
  const htmlHeaders = getSecurityHeaders(
    { headers: { 'x-forwarded-proto': 'https' }, socket: {} },
    { isHtml: true }
  );
  assert.equal(htmlHeaders['X-Content-Type-Options'], 'nosniff');
  assert.equal(htmlHeaders['X-Frame-Options'], 'DENY');
  assert.match(htmlHeaders['Strict-Transport-Security'], /max-age=31536000/);
  assert.equal(htmlHeaders['Content-Security-Policy'], CSP_POLICY);
  assert.match(htmlHeaders['Content-Security-Policy'], /script-src 'self'/);
  assert.doesNotMatch(htmlHeaders['Permissions-Policy'], /gyroscope|accelerometer/);

  const httpApiHeaders = getSecurityHeaders({ headers: {}, socket: {} }, { isHtml: false });
  assert.equal(httpApiHeaders['Content-Security-Policy'], undefined);
  assert.equal(httpApiHeaders['Strict-Transport-Security'], undefined);
});

test('safeParseUrl never throws on malformed URLs', () => {
  assert.equal(safeParseUrl('/api/health').pathname, '/api/health');
  assert.equal(safeParseUrl('http://[::1'), null);
});

test('HTTP server emits security headers, rejects dotfiles and unknown /api, and survives malformed Host', async () => {
  const { server } = require('../server/index');
  const invoke = (method, url, headers = {}) =>
    new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = method;
      req.url = url;
      req.headers = headers;
      req.socket = { remoteAddress: '127.0.0.1', encrypted: false };
      let status = 200;
      let resHeaders = {};
      const chunks = [];
      const res = {
        headersSent: false,
        writeHead(s, h = {}) {
          status = s;
          resHeaders = h;
          res.headersSent = true;
        },
        end(body) {
          if (body !== undefined) chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
          resolve({ status, headers: resHeaders, body: Buffer.concat(chunks).toString('utf8') });
        },
      };
      server.emit('request', req, res);
      process.nextTick(() => req.emit('end'));
    });

  // 1. Malformed Host header does NOT crash server
  const health = await invoke('GET', '/api/health', { host: 'invalid host:abc' });
  assert.equal(health.status, 200);
  assert.equal(health.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(health.headers['X-Frame-Options'], 'DENY');

  // 2. HTML root includes strict CSP script-src 'self'
  const home = await invoke('GET', '/', { host: 'groupgame.live', 'x-forwarded-proto': 'https' });
  assert.equal(home.status, 200);
  assert.match(home.headers['Content-Security-Policy'], /script-src 'self'/);
  assert.match(home.headers['Strict-Transport-Security'], /max-age=31536000/);

  // 3. Dotfiles blocked with 403
  const dot = await invoke('GET', '/.env', { host: 'groupgame.live' });
  assert.equal(dot.status, 403);

  // 4. Unknown /api/* returns 404 JSON (not SPA HTML)
  const api404 = await invoke('GET', '/api/does-not-exist', { host: 'groupgame.live' });
  assert.equal(api404.status, 404);
  assert.match(api404.headers['Content-Type'], /application\/json/);

  // 5. Unsupported HTTP method on static route returns 405
  const m405 = await invoke('PUT', '/', { host: 'groupgame.live' });
  assert.equal(m405.status, 405);
});

test('SlidingWindowRateLimiter enforces cap, resets after window, and bounds memory', () => {
  const limiter = new SlidingWindowRateLimiter({ windowMs: 1000, max: 2, maxKeys: 3 });
  assert.equal(limiter.check('ip1', 100).allowed, true);
  assert.equal(limiter.check('ip1', 200).allowed, true);
  assert.equal(limiter.check('ip1', 300).allowed, false);
  assert.equal(limiter.check('ip1', 1200).allowed, true);

  // Bounded eviction under flood
  for (let i = 0; i < 20; i++) {
    limiter.check(`flood_${i}`, 2000 + i);
  }
  assert.ok(limiter.hits.size <= 3);
});

test('WebSocketClient enforces RFC 6455 masking, payload cap, fragmentation, and control rules', () => {
  // 1. Valid masked text frame
  const s1 = makeFakeSocket();
  const received = [];
  const c1 = new WebSocketClient(s1, (txt) => received.push(txt), () => {});
  s1.emit('data', createMaskedFrame(0x1, Buffer.from('{"type":"ping_sync"}')));
  assert.deepEqual(received, ['{"type":"ping_sync"}']);
  c1.close();

  // 2. Fragmented text frame reassembly
  const s2 = makeFakeSocket();
  const fragMsgs = [];
  const c2 = new WebSocketClient(s2, (txt) => fragMsgs.push(txt), () => {});
  s2.emit('data', createMaskedFrame(0x1, Buffer.from('{"type":'), false));
  s2.emit('data', createMaskedFrame(0x0, Buffer.from('"ok"}'), true));
  assert.deepEqual(fragMsgs, ['{"type":"ok"}']);
  c2.close();

  // 3. Unmasked client frame must close with 1002
  const s3 = makeFakeSocket();
  new WebSocketClient(s3, () => {}, () => {});
  s3.emit('data', Buffer.from([0x81, 0x02, 0x68, 0x69]));
  assert.equal(s3.destroyed, true);
  assert.equal(s3.written[0].readUInt16BE(2), 1002);

  // 4. Oversized payload > 64KB must close with 1009
  const s4 = makeFakeSocket();
  new WebSocketClient(s4, () => {}, () => {});
  const hugeHeader = Buffer.alloc(14);
  hugeHeader[0] = 0x81;
  hugeHeader[1] = 0x80 | 127;
  hugeHeader.writeUInt32BE(0, 2);
  hugeHeader.writeUInt32BE(MAX_PAYLOAD_BYTES + 100, 6);
  s4.emit('data', hugeHeader);
  assert.equal(s4.destroyed, true);
  assert.equal(s4.written[0].readUInt16BE(2), 1009);

  // 5. Fragmented ping control frame must close with 1002 (RFC 6455 Sec 5.5)
  const s5 = makeFakeSocket();
  new WebSocketClient(s5, () => {}, () => {});
  s5.emit('data', createMaskedFrame(0x9, Buffer.from('hi'), false));
  assert.equal(s5.destroyed, true);
  assert.equal(s5.written[0].readUInt16BE(2), 1002);
});

test('attachWebSocketServer blocks CSWSH cross-origin upgrades and per-IP floods', () => {
  const fakeHttp = new EventEmitter();
  const wsSrv = attachWebSocketServer(fakeHttp, () => {}, { maxConnections: 10, maxPerIp: 2 });

  // Cross-origin upgrade rejected with 403
  const evilSock = makeFakeSocket();
  fakeHttp.emit(
    'upgrade',
    {
      headers: {
        upgrade: 'websocket',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        host: 'groupgame.live',
        origin: 'https://attacker.example',
      },
      socket: { remoteAddress: '198.51.100.1' },
    },
    evilSock
  );
  assert.equal(evilSock.destroyed, true);
  assert.match(evilSock.written[0].toString('utf8'), /^HTTP\/1\.1 403 Forbidden/);

  // Per-IP cap (2 allowed, 3rd rejected with 429)
  const okReq = {
    headers: {
      upgrade: 'websocket',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      host: 'groupgame.live',
      origin: 'https://groupgame.live',
    },
    socket: { remoteAddress: '198.51.100.2' },
  };
  const ok1 = makeFakeSocket();
  const ok2 = makeFakeSocket();
  const blocked3 = makeFakeSocket();
  fakeHttp.emit('upgrade', okReq, ok1);
  fakeHttp.emit('upgrade', okReq, ok2);
  fakeHttp.emit('upgrade', okReq, blocked3);
  assert.match(ok1.written[0].toString('utf8'), /^HTTP\/1\.1 101 Switching Protocols/);
  assert.match(ok2.written[0].toString('utf8'), /^HTTP\/1\.1 101 Switching Protocols/);
  assert.equal(blocked3.destroyed, true);
  assert.match(blocked3.written[0].toString('utf8'), /^HTTP\/1\.1 429 Too Many Requests/);

  wsSrv.closeAll();
});

test('RoomManager rejects XSS playerIds and enforces MAX_PLAYERS_PER_ROOM while allowing reconnects', () => {
  const mkWs = () => ({ readyState: 1, OPEN: 1, send() {}, sendJSON() {}, close() {} });
  const created = rooms.createRoom('host_sec', '"><img src=x>', mkWs(), 'headsup');
  assert.ok(!created.error);
  assert.match(created.player.id, /^[a-zA-Z0-9_-]{6,48}$/);

  for (let i = 1; i < rooms.MAX_PLAYERS_PER_ROOM; i++) {
    const joined = created.room.addOrReconnectPlayer(null, `user_${i}`, mkWs());
    assert.ok(joined && !joined.error);
  }

  // Brand-new player above cap must be rejected
  const overflow = created.room.addOrReconnectPlayer(null, 'user_overflow', mkWs());
  assert.ok(overflow && overflow.error);

  // Existing player reconnecting at cap MUST still succeed
  const reconnected = created.room.addOrReconnectPlayer(created.player.id, 'host_sec', mkWs());
  assert.equal(reconnected.id, created.player.id);

  created.room.game.clearTimers();
  rooms.rooms.delete(created.room.code);
});

test('Persistence HMAC token verification and local deleteMember prevent resurrection', async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  try {
    const handle = `sec_user_${Date.now()}`;
    const reg = await persistence.registerMember(handle);
    assert.equal(reg.ok, true);
    assert.ok(reg.token);
    assert.equal(persistence.verifyMemberToken(handle, reg.token), true);
    assert.equal(persistence.verifyMemberToken(handle, 'wrong_token'), false);

    const del = await persistence.deleteMember(handle);
    assert.equal(del.ok, true);

    const profileAfter = await persistence.getMemberProfile(handle);
    assert.equal(profileAfter.ok, false);
    assert.equal(profileAfter.status, 404);

    // Completing a game session must NOT resurrect deleted username
    await persistence.recordGameSession({
      roomCode: '9999',
      gameType: 'headsup',
      mode: 'ffa',
      durationSeconds: 30,
      participants: [{ username: handle, score: 5, won: true }],
    });
    const stillGone = await persistence.getMemberProfile(handle);
    assert.equal(stillGone.status, 404);
  } finally {
    if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
    if (prevKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
  }
});
