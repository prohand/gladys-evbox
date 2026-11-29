// -----------------------------------------------------------------------------
// OCPP gateway: the program of the `ocpp` sub-container.
//
// Why a sub-container: the charge points open the connection (OCPP-J: the
// charge point is the WebSocket client), and only a sub-container can publish
// a port on the LAN (manifest `containers[].ports`). The main container, which
// holds the Gladys token, reaches its sub-containers by their DNS alias on the
// integration's private network — never the other way round. So this gateway
// stays dumb and the OCPP logic lives in the main container:
//
//   charge point --ws://<gladys>:<host port>/<identity>--> gateway :9000
//   main container --TCP ocpp:9100 (not published)-------> gateway
//
// The control link carries one JSON object per line:
//   gateway -> main : { type: 'connect', id, protocol }
//                     { type: 'message', id, data }
//                     { type: 'disconnect', id }
//   main -> gateway : { type: 'send', id, data }  { type: 'close', id }
//
// Run with `node src/ocpp/gateway.js` (manifest `containers[].command`).
// -----------------------------------------------------------------------------

import { createServer as createHttpServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { pathToFileURL } from 'node:url';
import { createLogger } from '@gladysassistant/integration-sdk';
import { acceptUpgrade, rejectUpgrade } from './websocket.js';
import { createLineReader } from './lines.js';
import { MESSAGE_TYPES, chargePointIdFromPath } from './protocol.js';

export const OCPP_PORT = 9000;
export const CONTROL_PORT = 9100;
export const SUPPORTED_PROTOCOLS = ['ocpp1.6'];

/**
 * Create the gateway (not started).
 * @param {{ ocppPort?: number, controlPort?: number, host?: string, logger?: object }} [options]
 */
export function createGateway({
  ocppPort = OCPP_PORT,
  controlPort = CONTROL_PORT,
  host = '0.0.0.0',
  logger = createLogger({ name: 'ocpp-gateway' }),
} = {}) {
  const chargePoints = new Map(); // identity -> WebSocketConnection
  let control = null; // the main container's socket

  function sendControl(message) {
    if (control && !control.destroyed) {
      control.write(`${JSON.stringify(message)}\n`);
      return true;
    }
    return false;
  }

  // --- Charge point side ------------------------------------------------------
  const ocppServer = createHttpServer((req, res) => {
    res.writeHead(426, { 'Content-Type': 'text/plain', Upgrade: 'websocket' });
    res.end('EVBox for Gladys: OCPP 1.6J endpoint, connect with WebSocket.\n');
  });

  ocppServer.on('upgrade', (req, socket, head) => {
    const id = chargePointIdFromPath(req.url);
    if (!id) {
      rejectUpgrade(socket, 404, 'Charge point identity missing from the URL');
      return;
    }
    const connection = acceptUpgrade(req, socket, head, { protocols: SUPPORTED_PROTOCOLS });
    if (!connection) {
      return;
    }
    // A charge point that reconnects replaces its previous session.
    const previous = chargePoints.get(id);
    chargePoints.set(id, connection);
    if (previous) {
      previous.removeAllListeners('close');
      previous.close(1000, 'Replaced by a new connection');
    }
    logger.info(`Charge point "${id}" connected`);
    sendControl({ type: 'connect', id, protocol: connection.protocol ?? null });

    connection.on('message', (data) => {
      if (sendControl({ type: 'message', id, data })) {
        return;
      }
      // Gladys is restarting: answer the requests rather than leaving the
      // charge point waiting; it retries them (BootNotification included).
      const uniqueId = callIdOf(data);
      if (uniqueId !== null) {
        connection.send(
          JSON.stringify([
            MESSAGE_TYPES.CALL_ERROR,
            uniqueId,
            'InternalError',
            'Gladys is not connected, retry later',
            {},
          ]),
        );
      }
    });
    connection.on('close', () => {
      if (chargePoints.get(id) === connection) {
        chargePoints.delete(id);
        logger.info(`Charge point "${id}" disconnected`);
        sendControl({ type: 'disconnect', id });
      }
    });
  });

  // --- Main container side ----------------------------------------------------
  const controlServer = createTcpServer((socket) => {
    if (control) {
      control.destroy();
    }
    control = socket;
    socket.setEncoding('utf8');
    logger.info('Gladys connected to the gateway');
    // Bring the main container up to date with the sessions already open.
    for (const [id, connection] of chargePoints) {
      sendControl({ type: 'connect', id, protocol: connection.protocol ?? null });
    }
    const reader = createLineReader((line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const connection = chargePoints.get(message?.id);
      if (!connection) {
        return;
      }
      if (message.type === 'send' && typeof message.data === 'string') {
        connection.send(message.data);
      } else if (message.type === 'close') {
        connection.close(1000, 'Closed by Gladys');
      }
    });
    socket.on('data', reader);
    const forget = () => {
      if (control === socket) {
        control = null;
        logger.warn('Gladys disconnected from the gateway');
      }
    };
    socket.on('close', forget);
    socket.on('error', forget);
  });

  return {
    chargePoints,
    get ocppPort() {
      return ocppServer.address()?.port;
    },
    get controlPort() {
      return controlServer.address()?.port;
    },
    async start() {
      await new Promise((resolve) => ocppServer.listen(ocppPort, host, resolve));
      await new Promise((resolve) => controlServer.listen(controlPort, host, resolve));
      logger.info(
        `OCPP endpoint on port ${ocppServer.address().port}, control on ${controlServer.address().port}`,
      );
    },
    async stop() {
      for (const connection of chargePoints.values()) {
        connection.removeAllListeners('close');
        connection.socket.destroy();
      }
      chargePoints.clear();
      control?.destroy();
      await Promise.all([
        new Promise((resolve) => ocppServer.close(() => resolve())),
        new Promise((resolve) => controlServer.close(() => resolve())),
      ]);
    },
  };
}

/** Unique id of an OCPP CALL, or null for anything else. */
function callIdOf(data) {
  try {
    const message = JSON.parse(data);
    return Array.isArray(message) && message[0] === MESSAGE_TYPES.CALL ? String(message[1]) : null;
  } catch {
    return null;
  }
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) {
  const gateway = createGateway();
  await gateway.start();
  const shutdown = async () => {
    await gateway.stop();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
