// -----------------------------------------------------------------------------
// Minimal WebSocket server side (RFC 6455), enough for OCPP-J.
//
// Why not a library: the SDK is the integration's only runtime dependency (see
// CLAUDE.md). A charge point only exchanges small JSON text frames, so the
// subset needed here is small: the opening handshake, text frames (fragmented
// or not), ping/pong and the closing handshake. Binary frames are refused, as
// OCPP-J never uses them.
// -----------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

const HANDSHAKE_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const OPCODES = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
};

// An OCPP message is a few kilobytes at most (a MeterValues with many samples
// stays far below): anything bigger is a broken or hostile client.
export const MAX_MESSAGE_BYTES = 1024 * 1024;

/**
 * Value of the `Sec-WebSocket-Accept` header for a client key.
 * @param {string} key - The `Sec-WebSocket-Key` header sent by the client.
 * @returns {string} The accept value.
 */
export function acceptKey(key) {
  return createHash('sha1')
    .update(key + HANDSHAKE_GUID)
    .digest('base64');
}

/**
 * Encode one unmasked frame (servers never mask, RFC 6455 §5.1).
 * @param {number} opcode - Frame opcode.
 * @param {Buffer} [payload] - Frame payload.
 * @returns {Buffer} The frame.
 */
export function encodeFrame(opcode, payload = Buffer.alloc(0)) {
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

/**
 * Decode the first complete frame of a buffer.
 * @param {Buffer} buffer - Received bytes.
 * @returns {{ fin: boolean, opcode: number, masked: boolean, payload: Buffer, size: number } | null}
 *   The frame and the number of bytes it used, or null when incomplete.
 * @throws {Error} When the frame announces a payload above MAX_MESSAGE_BYTES.
 */
export function decodeFrame(buffer) {
  if (buffer.length < 2) {
    return null;
  }
  const fin = (buffer[0] & 0x80) !== 0;
  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) {
      return null;
    }
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) {
      return null;
    }
    const big = buffer.readBigUInt64BE(2);
    if (big > BigInt(MAX_MESSAGE_BYTES)) {
      throw new Error('Frame too large');
    }
    length = Number(big);
    offset = 10;
  }
  if (length > MAX_MESSAGE_BYTES) {
    throw new Error('Frame too large');
  }
  const maskOffset = offset;
  if (masked) {
    offset += 4;
  }
  if (buffer.length < offset + length) {
    return null;
  }
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  if (masked) {
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] ^= buffer[maskOffset + (i % 4)];
    }
  }
  return { fin, opcode, masked, payload, size: offset + length };
}

/**
 * Pick the subprotocol to answer among the ones the client offers.
 * @param {string | undefined} header - The `Sec-WebSocket-Protocol` header.
 * @param {string[]} supported - Subprotocols the server speaks, preferred first.
 * @returns {string | null | undefined} The chosen one, `undefined` when the
 *   client offered none (accepted: some charge points omit the header), `null`
 *   when it offered only unsupported ones (refused).
 */
export function chooseProtocol(header, supported) {
  if (!header) {
    return undefined;
  }
  const offered = header
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return supported.find((protocol) => offered.includes(protocol)) ?? null;
}

/**
 * One accepted WebSocket connection.
 * Events: `message` (text), `close` (code, reason).
 */
export class WebSocketConnection extends EventEmitter {
  constructor(socket, { protocol, maxMessageBytes = MAX_MESSAGE_BYTES } = {}) {
    super();
    this.socket = socket;
    this.protocol = protocol;
    this.maxMessageBytes = maxMessageBytes;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentsSize = 0;
    this.closed = false;
    this.closeSent = false;

    socket.setNoDelay?.(true);
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('close', () => this.onSocketClose(1006, ''));
    socket.on('error', () => this.onSocketClose(1006, ''));
  }

  get open() {
    return !this.closed;
  }

  send(text) {
    if (this.closed || this.closeSent) {
      return false;
    }
    this.socket.write(encodeFrame(OPCODES.TEXT, Buffer.from(text, 'utf8')));
    return true;
  }

  close(code = 1000, reason = '') {
    if (this.closed) {
      return;
    }
    if (!this.closeSent) {
      this.closeSent = true;
      const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
      payload.writeUInt16BE(code, 0);
      payload.write(reason, 2);
      this.socket.write(encodeFrame(OPCODES.CLOSE, payload));
    }
    // Do not wait forever for the peer's close frame.
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 1000).unref();
  }

  onData(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    try {
      let frame = decodeFrame(this.buffer);
      while (frame && !this.closed) {
        this.buffer = this.buffer.subarray(frame.size);
        this.onFrame(frame);
        frame = decodeFrame(this.buffer);
      }
    } catch {
      this.fail(1009, 'Message too big');
    }
  }

  onFrame({ fin, opcode, masked, payload }) {
    // RFC 6455 §5.1: a client frame that is not masked fails the connection.
    if (!masked) {
      this.fail(1002, 'Unmasked frame');
      return;
    }
    switch (opcode) {
      case OPCODES.TEXT:
      case OPCODES.CONTINUATION: {
        if (opcode === OPCODES.TEXT && this.fragments.length > 0) {
          this.fail(1002, 'Unexpected text frame');
          return;
        }
        if (opcode === OPCODES.CONTINUATION && this.fragments.length === 0) {
          this.fail(1002, 'Unexpected continuation frame');
          return;
        }
        this.fragments.push(payload);
        this.fragmentsSize += payload.length;
        if (this.fragmentsSize > this.maxMessageBytes) {
          this.fail(1009, 'Message too big');
          return;
        }
        if (fin) {
          const text = Buffer.concat(this.fragments).toString('utf8');
          this.fragments = [];
          this.fragmentsSize = 0;
          this.emit('message', text);
        }
        break;
      }
      case OPCODES.BINARY:
        this.fail(1003, 'Binary frames are not supported');
        break;
      case OPCODES.PING:
        if (!this.closeSent) {
          this.socket.write(encodeFrame(OPCODES.PONG, payload));
        }
        break;
      case OPCODES.PONG:
        break;
      case OPCODES.CLOSE: {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        if (!this.closeSent) {
          this.closeSent = true;
          this.socket.write(encodeFrame(OPCODES.CLOSE, payload.subarray(0, 2)));
        }
        this.socket.end();
        this.onSocketClose(code, reason);
        break;
      }
      default:
        this.fail(1002, 'Unknown opcode');
    }
  }

  fail(code, reason) {
    this.close(code, reason);
    this.onSocketClose(code, reason);
  }

  onSocketClose(code, reason) {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.emit('close', code, reason);
  }
}

/**
 * Complete the opening handshake of an HTTP `upgrade` request.
 * @param {import('node:http').IncomingMessage} req - The upgrade request.
 * @param {import('node:net').Socket} socket - Its socket.
 * @param {Buffer} head - First bytes already read after the headers.
 * @param {{ protocols?: string[] }} [options] - Supported subprotocols.
 * @returns {WebSocketConnection | null} The connection, or null when refused
 *   (an HTTP error was answered and the socket closed).
 */
export function acceptUpgrade(req, socket, head, { protocols = [] } = {}) {
  const key = req.headers['sec-websocket-key'];
  const upgrade = String(req.headers.upgrade ?? '').toLowerCase();
  if (req.method !== 'GET' || upgrade !== 'websocket' || !key) {
    rejectUpgrade(socket, 400, 'Bad Request');
    return null;
  }
  const protocol = chooseProtocol(req.headers['sec-websocket-protocol'], protocols);
  if (protocol === null) {
    rejectUpgrade(socket, 400, 'Unsupported subprotocol');
    return null;
  }
  const lines = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
  ];
  if (protocol) {
    lines.push(`Sec-WebSocket-Protocol: ${protocol}`);
  }
  socket.write(`${lines.join('\r\n')}\r\n\r\n`);
  const connection = new WebSocketConnection(socket, { protocol });
  if (head?.length) {
    connection.onData(head);
  }
  return connection;
}

/**
 * Answer an HTTP error on an upgrade socket, then close it.
 * @param {import('node:net').Socket} socket - The socket.
 * @param {number} status - HTTP status.
 * @param {string} message - Status text.
 */
export function rejectUpgrade(socket, status, message) {
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
