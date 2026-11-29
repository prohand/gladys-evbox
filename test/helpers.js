// -----------------------------------------------------------------------------
// Test helpers: a stub of the gateway link (src/ocpp/link.js) and a simulated
// charge point speaking OCPP-J through it. No socket involved.
// -----------------------------------------------------------------------------

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

/** Stub of GatewayLink: records what the integration sends. */
export function createStubLink({ up = true } = {}) {
  const link = new EventEmitter();
  link.up = up;
  link.started = false;
  link.sent = []; // [{ id, message }]
  link.closed = [];
  link.start = () => {
    link.started = true;
  };
  link.stop = () => {
    link.started = false;
  };
  link.send = (id, data) => {
    if (!link.up) {
      return false;
    }
    const message = JSON.parse(data);
    link.sent.push({ id, message });
    link.emit('sent', id, message);
    return true;
  };
  link.close = (id) => {
    link.closed.push(id);
    return link.up;
  };
  return link;
}

/**
 * A charge point plugged on the stub link. `answers` maps the actions the
 * central system calls to the payload the charge point answers (a function
 * receives the request payload; `undefined` leaves the call unanswered).
 */
export function createChargePoint(link, id, answers = {}) {
  const received = []; // CALLs received from the central system
  link.on('sent', (target, message) => {
    if (target !== id || message[0] !== 2) {
      return;
    }
    const [, uniqueId, action, payload] = message;
    received.push({ action, payload });
    const answer = answers[action];
    const result = typeof answer === 'function' ? answer(payload) : answer;
    if (result !== undefined) {
      setImmediate(() => link.emit('message', id, JSON.stringify([3, uniqueId, result])));
    }
  });

  return {
    id,
    received,
    connect() {
      link.emit('connect', id, 'ocpp1.6');
    },
    disconnect() {
      link.emit('disconnect', id);
    },
    /** Send a CALL and resolve the answer frame. */
    call(action, payload) {
      const uniqueId = randomUUID();
      return new Promise((resolve) => {
        const onSent = (target, message) => {
          if (target === id && message[1] === uniqueId) {
            link.off('sent', onSent);
            resolve(message);
          }
        };
        link.on('sent', onSent);
        link.emit('message', id, JSON.stringify([2, uniqueId, action, payload]));
      });
    },
  };
}

/** Let pending setImmediate callbacks and promise chains run. */
export async function flush(rounds = 5) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}
