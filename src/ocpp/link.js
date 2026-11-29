// -----------------------------------------------------------------------------
// Main container side of the control link to the OCPP gateway (gateway.js).
//
// The gateway runs in the `ocpp` sub-container: its DNS alias on the private
// network of the integration is its manifest `name`, so the main container
// connects to `ocpp:9100`. The link reconnects for life (the sub-container may
// start after the main one, or be restarted by the supervisor).
//
// Events: 'up', 'down', 'connect' (id, protocol), 'message' (id, data),
// 'disconnect' (id).
// -----------------------------------------------------------------------------

import { EventEmitter } from 'node:events';
import { connect as netConnect } from 'node:net';
import { createLogger } from '@gladysassistant/integration-sdk';
import { createLineReader } from './lines.js';

export const GATEWAY_HOST = 'ocpp';
export const GATEWAY_CONTROL_PORT = 9100;

export class GatewayLink extends EventEmitter {
  constructor({
    host = GATEWAY_HOST,
    port = GATEWAY_CONTROL_PORT,
    minDelayMs = 1000,
    maxDelayMs = 30000,
    logger = createLogger({ name: 'ocpp-link' }),
    connect = netConnect,
  } = {}) {
    super();
    this.host = host;
    this.port = port;
    this.minDelayMs = minDelayMs;
    this.maxDelayMs = maxDelayMs;
    this.logger = logger;
    this.connectFn = connect;
    this.socket = null;
    this.up = false;
    this.stopped = true;
    this.attempt = 0;
    this.timer = null;
  }

  start() {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = null;
    this.socket?.destroy();
  }

  open() {
    const socket = this.connectFn({ host: this.host, port: this.port });
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      this.attempt = 0;
      this.up = true;
      this.logger.info(`Connected to the OCPP gateway (${this.host}:${this.port})`);
      this.emit('up');
    });
    socket.on(
      'data',
      createLineReader((line) => this.onLine(line)),
    );
    socket.on('error', (err) => {
      this.logger.debug(`OCPP gateway link error: ${err.message}`);
    });
    socket.on('close', () => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      if (this.up) {
        this.up = false;
        this.logger.warn('Lost the link to the OCPP gateway');
        this.emit('down');
      }
      if (!this.stopped) {
        const delay = Math.min(this.minDelayMs * 2 ** this.attempt, this.maxDelayMs);
        this.attempt += 1;
        this.timer = setTimeout(() => this.open(), delay);
        this.timer.unref?.();
      }
    });
  }

  onLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof message?.id !== 'string') {
      return;
    }
    if (message.type === 'connect') {
      this.emit('connect', message.id, message.protocol ?? null);
    } else if (message.type === 'message' && typeof message.data === 'string') {
      this.emit('message', message.id, message.data);
    } else if (message.type === 'disconnect') {
      this.emit('disconnect', message.id);
    }
  }

  write(message) {
    if (!this.up || !this.socket) {
      return false;
    }
    this.socket.write(`${JSON.stringify(message)}\n`);
    return true;
  }

  /** Send an OCPP frame to a charge point. Resolves false when the link is down. */
  send(id, data) {
    return this.write({ type: 'send', id, data });
  }

  /** Close the session of a charge point. */
  close(id) {
    return this.write({ type: 'close', id });
  }
}
