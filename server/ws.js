const crypto = require('crypto');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD_BYTES = 64 * 1024; // 64 KB cap per message/frame (C9)
const MAX_BUFFER_BYTES = MAX_PAYLOAD_BYTES + 16 * 1024;

class WebSocketClient {
  constructor(socket, onMessage, onClose) {
    this.socket = socket;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.isAlive = true;

    // RFC 6455 fragmented text frame reassembly state
    this.fragmentOpcode = null;
    this.fragmentChunks = [];
    this.fragmentBytes = 0;

    socket.on('data', (chunk) => this._handleData(chunk));
    socket.on('close', () => this._cleanup());
    socket.on('error', () => this._cleanup());
  }

  _cleanup() {
    if (this.closed) return;
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragmentOpcode = null;
    this.fragmentChunks = [];
    this.fragmentBytes = 0;
    try {
      this.socket.destroy();
    } catch (_) {}
    if (this.onClose) this.onClose();
  }

  _closeWithCode(code) {
    if (typeof code === 'number') {
      const payload = Buffer.alloc(2);
      payload.writeUInt16BE(code, 0);
      this._sendFrame(0x8, payload);
    } else {
      this._sendFrame(0x8, Buffer.alloc(0));
    }
    this._cleanup();
  }

  _handleData(chunk) {
    if (this.closed) return;
    if (this.buffer.length + chunk.length > MAX_BUFFER_BYTES) {
      this._closeWithCode(1009);
      return;
    }

    this.buffer = Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2) {
      const firstByte = this.buffer[0];
      const secondByte = this.buffer[1];
      const fin = (firstByte & 0x80) !== 0;
      const opcode = firstByte & 0x0f;
      const isMasked = (secondByte & 0x80) !== 0;
      let payloadLength = secondByte & 0x7f;
      let offset = 2;

      // Client-to-server frames MUST be masked per RFC 6455 Section 5.1
      if (!isMasked) {
        this._closeWithCode(1002);
        return;
      }

      if (payloadLength === 126) {
        if (this.buffer.length < 4) return;
        payloadLength = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLength === 127) {
        if (this.buffer.length < 10) return;
        const high = this.buffer.readUInt32BE(2);
        const low = this.buffer.readUInt32BE(6);
        payloadLength = high * 0x100000000 + low;
        offset = 10;
      }

      if (payloadLength > MAX_PAYLOAD_BYTES) {
        this._closeWithCode(1009);
        return;
      }

      const maskLength = 4;
      const totalLength = offset + maskLength + payloadLength;
      if (this.buffer.length < totalLength) return;

      const maskKey = this.buffer.subarray(offset, offset + 4);
      const rawPayload = this.buffer.subarray(offset + 4, totalLength);
      const payload = Buffer.alloc(payloadLength);
      for (let i = 0; i < payloadLength; i++) {
        payload[i] = rawPayload[i] ^ maskKey[i % 4];
      }

      this.buffer = this.buffer.subarray(totalLength);

      if (opcode === 0x8) {
        // Close frame
        this._closeWithCode();
        return;
      } else if (opcode === 0x9) {
        // Ping -> Pong
        this.isAlive = true;
        this._sendFrame(0xa, payload);
      } else if (opcode === 0xa) {
        // Pong
        this.isAlive = true;
      } else if (opcode === 0x1) {
        // Text frame (single or start of fragmented message)
        this.isAlive = true;
        if (this.fragmentOpcode !== null) {
          this._closeWithCode(1002);
          return;
        }
        if (fin) {
          try {
            const text = payload.toString('utf8');
            if (this.onMessage) this.onMessage(text);
          } catch (_) {}
        } else {
          this.fragmentOpcode = 0x1;
          this.fragmentChunks = [payload];
          this.fragmentBytes = payload.length;
        }
      } else if (opcode === 0x0) {
        // Continuation frame
        this.isAlive = true;
        if (this.fragmentOpcode === null) {
          this._closeWithCode(1002);
          return;
        }
        if (this.fragmentBytes + payload.length > MAX_PAYLOAD_BYTES) {
          this._closeWithCode(1009);
          return;
        }
        this.fragmentChunks.push(payload);
        this.fragmentBytes += payload.length;
        if (fin) {
          const fullPayload = Buffer.concat(this.fragmentChunks);
          this.fragmentOpcode = null;
          this.fragmentChunks = [];
          this.fragmentBytes = 0;
          try {
            const text = fullPayload.toString('utf8');
            if (this.onMessage) this.onMessage(text);
          } catch (_) {}
        }
      }
    }
  }

  _sendFrame(opcode, payloadBuffer) {
    if (this.closed || this.socket.destroyed) return;
    const len = payloadBuffer.length;
    let header;

    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | opcode;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
      header.writeUInt32BE(len % 0x100000000, 6);
    }

    try {
      this.socket.write(Buffer.concat([header, payloadBuffer]));
    } catch (_) {
      this._cleanup();
    }
  }

  sendJSON(obj) {
    const data = Buffer.from(JSON.stringify(obj), 'utf8');
    this._sendFrame(0x1, data);
  }

  ping() {
    this._sendFrame(0x9, Buffer.alloc(0));
  }

  close(code) {
    this._closeWithCode(code);
  }
}

function attachWebSocketServer(httpServer, onConnection) {
  const clients = new Set();

  httpServer.on('upgrade', (req, socket) => {
    const upgradeHeader = (req.headers.upgrade || '').toLowerCase();
    const wsKey = req.headers['sec-websocket-key'];
    if (upgradeHeader !== 'websocket' || !wsKey) {
      socket.destroy();
      return;
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(wsKey + WS_GUID)
      .digest('base64');

    const responseHeaders = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '\r\n',
    ].join('\r\n');

    socket.write(responseHeaders);
    socket.setNoDelay(true);

    let wsClient;
    const handlers = { onMessage: null, onClose: null };
    wsClient = new WebSocketClient(
      socket,
      (msg) => handlers.onMessage && handlers.onMessage(msg),
      () => {
        clients.delete(wsClient);
        if (handlers.onClose) handlers.onClose();
      }
    );

    clients.add(wsClient);
    onConnection(wsClient, req, handlers);
  });

  // Heartbeat every 25s to keep mobile connections & proxies alive
  const interval = setInterval(() => {
    for (const client of clients) {
      if (!client.isAlive) {
        client.close();
        clients.delete(client);
      } else {
        client.isAlive = false;
        client.ping();
      }
    }
  }, 25000);
  if (interval.unref) interval.unref();

  httpServer.on('close', () => clearInterval(interval));
  return { clients };
}

module.exports = {
  attachWebSocketServer,
  WebSocketClient,
  MAX_PAYLOAD_BYTES,
};
