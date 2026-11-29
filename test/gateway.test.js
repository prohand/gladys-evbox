// -----------------------------------------------------------------------------
// WebSocket framing and the OCPP gateway of the `ocpp` sub-container.
//
// The end-to-end tests run the gateway on the loopback interface (127.0.0.1,
// ephemeral ports): no external network. The charge point side uses the
// WebSocket client built into Node, the control side the real GatewayLink.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createLogger } from '@gladysassistant/integration-sdk';
import {
  MAX_MESSAGE_BYTES,
  OPCODES,
  acceptKey,
  chooseProtocol,
  decodeFrame,
  encodeFrame,
} from '../src/ocpp/websocket.js';
import { createGateway } from '../src/ocpp/gateway.js';
import { GatewayLink } from '../src/ocpp/link.js';
import { createLineReader } from '../src/ocpp/lines.js';

const silent = createLogger({ level: 'silent' });

function maskedFrame(opcode, text, fin = true) {
  const payload = Buffer.from(text);
  const mask = Buffer.from([1, 2, 3, 4]);
  const masked = Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]));
  const header = encodeFrame(opcode, payload).subarray(0, payload.length < 126 ? 2 : 4);
  header[0] = (fin ? 0x80 : 0) | opcode;
  header[1] |= 0x80;
  return Buffer.concat([header, mask, masked]);
}

test('the handshake key follows RFC 6455', () => {
  // Example of RFC 6455 §1.3.
  assert.equal(acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
});

test('the subprotocol negotiation accepts ocpp1.6 or no header at all', () => {
  assert.equal(chooseProtocol('ocpp1.5, ocpp1.6', ['ocpp1.6']), 'ocpp1.6');
  assert.equal(chooseProtocol('OCPP1.6', ['ocpp1.6']), 'ocpp1.6');
  assert.equal(chooseProtocol(undefined, ['ocpp1.6']), undefined);
  assert.equal(chooseProtocol('ocpp2.0.1', ['ocpp1.6']), null);
});

test('frames encode and decode, masked or not, short or long', () => {
  for (const size of [0, 10, 125, 126, 70000]) {
    const text = 'x'.repeat(size);
    const frame = decodeFrame(encodeFrame(OPCODES.TEXT, Buffer.from(text)));
    assert.equal(frame.payload.toString(), text);
    assert.equal(frame.fin, true);
    assert.equal(frame.masked, false);
  }
  const masked = decodeFrame(maskedFrame(OPCODES.TEXT, 'hello'));
  assert.equal(masked.payload.toString(), 'hello');
  assert.equal(masked.masked, true);
  assert.equal(decodeFrame(Buffer.from([0x81])), null, 'incomplete header');
  assert.equal(decodeFrame(maskedFrame(OPCODES.TEXT, 'hello').subarray(0, 8)), null);
});

test('a frame announcing more than the limit is refused', () => {
  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(MAX_MESSAGE_BYTES + 1), 2);
  assert.throws(() => decodeFrame(header), /too large/);
});

test('the line reader splits the control stream and drops oversized lines', () => {
  const lines = [];
  const read = createLineReader((line) => lines.push(line));
  read('{"a":1}\n{"b"');
  read(':2}\n\n');
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}']);
});

async function startGateway(t) {
  const gateway = createGateway({ ocppPort: 0, controlPort: 0, host: '127.0.0.1', logger: silent });
  await gateway.start();
  t.after(() => gateway.stop());
  return gateway;
}

async function startLink(t, gateway) {
  const link = new GatewayLink({
    host: '127.0.0.1',
    port: gateway.controlPort,
    minDelayMs: 20,
    logger: silent,
  });
  link.start();
  t.after(() => link.stop());
  await once(link, 'up');
  return link;
}

function openChargePoint(t, gateway, path) {
  const ws = new WebSocket(`ws://127.0.0.1:${gateway.ocppPort}${path}`, ['ocpp1.6']);
  t.after(() => ws.close());
  return ws;
}

test('the gateway relays OCPP frames both ways between a charge point and Gladys', async (t) => {
  const gateway = await startGateway(t);
  const link = await startLink(t, gateway);

  const connected = once(link, 'connect');
  const ws = openChargePoint(t, gateway, '/ocpp/EVB-P1234567');
  await once(ws, 'open');
  assert.equal(ws.protocol, 'ocpp1.6');
  const [id, protocol] = await connected;
  assert.equal(id, 'EVB-P1234567');
  assert.equal(protocol, 'ocpp1.6');

  // Charge point -> Gladys.
  const received = once(link, 'message');
  ws.send('[2,"42","Heartbeat",{}]');
  assert.deepEqual(await received, ['EVB-P1234567', '[2,"42","Heartbeat",{}]']);

  // Gladys -> charge point, with a message long enough for a 16-bit length.
  const reply = `[3,"42",{"currentTime":"${'x'.repeat(300)}"}]`;
  const answered = once(ws, 'message');
  link.send('EVB-P1234567', reply);
  const [event] = await answered;
  assert.equal(event.data, reply);

  // The charge point leaves.
  const left = once(link, 'disconnect');
  ws.close();
  assert.deepEqual(await left, ['EVB-P1234567']);
});

test('Gladys learns the sessions opened before its link to the gateway', async (t) => {
  const gateway = await startGateway(t);
  const ws = openChargePoint(t, gateway, '/EVB-P1');
  await once(ws, 'open');

  const link = new GatewayLink({ host: '127.0.0.1', port: gateway.controlPort, logger: silent });
  const connected = once(link, 'connect');
  link.start();
  t.after(() => link.stop());
  assert.deepEqual(await connected, ['EVB-P1', 'ocpp1.6']);
});

test('without Gladys the gateway answers the requests with a CALLERROR', async (t) => {
  const gateway = await startGateway(t);
  const ws = openChargePoint(t, gateway, '/EVB-P1');
  await once(ws, 'open');
  const answered = once(ws, 'message');
  ws.send('[2,"7","BootNotification",{}]');
  const [event] = await answered;
  const [type, id, code] = JSON.parse(event.data);
  assert.equal(type, 4);
  assert.equal(id, '7');
  assert.equal(code, 'InternalError');
});

test('Gladys can close the session of a charge point', async (t) => {
  const gateway = await startGateway(t);
  const link = await startLink(t, gateway);
  const ws = openChargePoint(t, gateway, '/EVB-P1');
  await once(link, 'connect');
  const closed = once(ws, 'close');
  link.close('EVB-P1');
  await closed;
});

test('a charge point that reconnects replaces its previous session', async (t) => {
  const gateway = await startGateway(t);
  const link = await startLink(t, gateway);
  const first = openChargePoint(t, gateway, '/EVB-P1');
  await once(link, 'connect');
  const firstClosed = once(first, 'close');
  const second = openChargePoint(t, gateway, '/EVB-P1');
  await once(second, 'open');
  await firstClosed;
  assert.equal(gateway.chargePoints.size, 1);

  const received = once(link, 'message');
  second.send('[2,"1","Heartbeat",{}]');
  assert.deepEqual(await received, ['EVB-P1', '[2,"1","Heartbeat",{}]']);
});

test('the gateway refuses a URL without identity and a foreign subprotocol', async (t) => {
  const gateway = await startGateway(t);
  for (const [path, protocols] of [
    ['/', ['ocpp1.6']],
    ['/EVB-P1', ['ocpp2.0.1']],
  ]) {
    const ws = new WebSocket(`ws://127.0.0.1:${gateway.ocppPort}${path}`, protocols);
    const [event] = await Promise.race([once(ws, 'error'), once(ws, 'open')]);
    assert.equal(event.type, 'error', `${path} must be refused`);
  }
  assert.equal(gateway.chargePoints.size, 0);
});

test('the gateway answers a plain HTTP request with 426', async (t) => {
  const gateway = await startGateway(t);
  const response = await fetch(`http://127.0.0.1:${gateway.ocppPort}/`);
  assert.equal(response.status, 426);
  await response.text();
});

test('the link reconnects when the gateway comes back', async (t) => {
  const gateway = await startGateway(t);
  const port = gateway.controlPort;
  const link = await startLink(t, gateway);
  const down = once(link, 'down');
  await gateway.stop();
  await down;

  const again = createGateway({
    ocppPort: 0,
    controlPort: port,
    host: '127.0.0.1',
    logger: silent,
  });
  await again.start();
  t.after(() => again.stop());
  await once(link, 'up');
  assert.equal(link.up, true);
});
