// -----------------------------------------------------------------------------
// End-to-end: the SDK's fake Gladys, the integration wiring (src/integration.js)
// and a simulated EVBox charge point behind a stub gateway link.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE_TRANSPORTS, createLogger } from '@gladysassistant/integration-sdk';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { createIntegration } from '../src/integration.js';
import { ChargePointStore } from '../src/store.js';
import { createChargePoint, createStubLink, flush } from './helpers.js';

const DEVICE = 'ext:test-integration:charger:EVB-P1-1';
const feature = (key) => ({ external_id: `${DEVICE}:${key}` });

async function setup({ config = {}, answers = {}, linkUp = true } = {}) {
  const gladys = createFakeGladys({ config });
  const link = createStubLink({ up: linkUp });
  const store = new ChargePointStore(null);
  const integration = createIntegration(gladys, {
    link,
    store,
    logger: createLogger({ level: 'silent' }),
    refreshDelayMs: null,
  });
  const cp = createChargePoint(link, 'EVB-P1', {
    ChangeConfiguration: { status: 'Accepted' },
    TriggerMessage: { status: 'Accepted' },
    ...answers,
  });
  await gladys.connect();
  return { gladys, link, store, integration, cp };
}

async function boot(cp) {
  cp.connect();
  await cp.call('BootNotification', {
    chargePointVendor: 'EVBox',
    chargePointModel: 'Elvi',
    chargePointSerialNumber: 'EVB-P1',
  });
  await flush(10);
}

test('on connection the integration starts the gateway link and reports its status', async () => {
  const { gladys, link } = await setup();
  assert.equal(link.started, true);
  assert.deepEqual(gladys.fake.connectionStatus, { connected: true });
  assert.deepEqual(gladys.fake.discoveredDevices, []);
});

test('without the gateway the connection status explains why', async () => {
  const { gladys, link } = await setup({ linkUp: false });
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(gladys.fake.connectionStatus.message.en, /OCPP gateway/);
  link.up = true;
  link.emit('up');
  await flush();
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('a booting charge point shows up in the Discovery tab with a local badge', async () => {
  const { gladys, cp } = await setup();
  await boot(cp);
  assert.deepEqual(
    gladys.fake.discoveredDevices.map((d) => [d.external_id, d.name]),
    [[DEVICE, 'EVBox Elvi (EVB-P1)']],
  );
  assert.equal(gladys.fake.transports.at(-1).transport, DEVICE_TRANSPORTS.LOCAL);

  cp.disconnect();
  await flush();
  assert.equal(gladys.fake.transports.at(-1).transport, DEVICE_TRANSPORTS.UNREACHABLE);
});

test('the charge point values reach Gladys as states', async () => {
  const { gladys, cp } = await setup();
  await boot(cp);
  await cp.call('StatusNotification', { connectorId: 1, status: 'Charging', errorCode: 'NoError' });
  await cp.call('MeterValues', {
    connectorId: 1,
    meterValue: [
      {
        timestamp: '2026-11-29T10:00:00Z',
        sampledValue: [
          { value: '1500', measurand: 'Energy.Active.Import.Register', unit: 'Wh' },
          { value: '3.7', measurand: 'Power.Active.Import', unit: 'kW' },
        ],
      },
    ],
  });
  await flush();
  assert.equal(gladys.fake.lastState(`${DEVICE}:connector-status`), 1);
  assert.equal(gladys.fake.lastState(`${DEVICE}:charging-state`), 0);
  assert.equal(gladys.fake.lastState(`${DEVICE}:plugged`), 1);
  assert.equal(gladys.fake.lastState(`${DEVICE}:error`), 'NoError');
  assert.equal(gladys.fake.lastState(`${DEVICE}:energy`), 1.5);
  assert.equal(gladys.fake.lastState(`${DEVICE}:power`), 3.7);
});

test('the charge switch starts and stops the charge remotely', async () => {
  const { gladys, cp } = await setup({
    answers: {
      RemoteStartTransaction: { status: 'Accepted' },
      RemoteStopTransaction: { status: 'Accepted' },
    },
  });
  await boot(cp);
  const device = { external_id: DEVICE };

  const started = await gladys.fake.setValue(device, feature('charge-on'), 1);
  assert.deepEqual(started, { success: true });
  assert.equal(cp.received.at(-1).action, 'RemoteStartTransaction');

  const [, , { transactionId }] = await cp.call('StartTransaction', {
    connectorId: 1,
    idTag: 'gladys',
    meterStart: 0,
  });
  await flush();
  assert.equal(gladys.fake.lastState(`${DEVICE}:charge-on`), 1);

  const stopped = await gladys.fake.setValue(device, feature('charge-on'), 0);
  assert.deepEqual(stopped, { success: true });
  assert.deepEqual(cp.received.at(-1), {
    action: 'RemoteStopTransaction',
    payload: { transactionId },
  });
});

test('the current limit is clamped to the configured maximum and fed back', async () => {
  const { gladys, cp } = await setup({
    config: { max_current: 20 },
    answers: { SetChargingProfile: { status: 'Accepted' } },
  });
  await boot(cp);
  const ack = await gladys.fake.setValue({ external_id: DEVICE }, feature('target-current'), 32);
  assert.deepEqual(ack, { success: true });
  const limit = cp.received.at(-1).payload.csChargingProfiles.chargingSchedule;
  assert.equal(limit.chargingSchedulePeriod[0].limit, 20);
  await flush();
  assert.equal(gladys.fake.lastState(`${DEVICE}:target-current`), 20);
});

test('a command the charge point refuses, or a read-only feature, fails the ack', async () => {
  const { gladys, cp } = await setup({
    answers: { RemoteStartTransaction: { status: 'Rejected' } },
  });
  await boot(cp);
  const refused = await gladys.fake.setValue({ external_id: DEVICE }, feature('charge-on'), 1);
  assert.equal(refused.success, false);
  assert.match(refused.error, /refused to start/);

  const readOnly = await gladys.fake.setValue({ external_id: DEVICE }, feature('power'), 1);
  assert.equal(readOnly.success, false);
  assert.match(readOnly.error, /read-only/);

  const unknown = await gladys.fake.setValue(
    { external_id: 'ext:test-integration:charger:nope-1' },
    { external_id: 'ext:test-integration:charger:nope-1:charge-on' },
    1,
  );
  assert.equal(unknown.success, false);
});

test('a disconnected charge point fails the command instead of hanging', async () => {
  const { gladys, cp } = await setup();
  await boot(cp);
  cp.disconnect();
  const ack = await gladys.fake.setValue({ external_id: DEVICE }, feature('charge-on'), 1);
  assert.equal(ack.success, false);
  assert.match(ack.error, /not connected/);
});

test('the manifest actions restart, unlock and refresh a charge point', async () => {
  const { gladys, cp } = await setup({
    answers: { Reset: { status: 'Accepted' }, UnlockConnector: { status: 'Unlocked' } },
  });
  await boot(cp);

  const reset = await gladys.fake.action('reset_charger', { device: DEVICE, type: 'hard' });
  assert.equal(reset.success, true);
  assert.match(reset.data.message.en, /restarting/);
  assert.ok(reset.data.message.fr && reset.data.message.de && reset.data.message.es);
  assert.deepEqual(cp.received.at(-1), { action: 'Reset', payload: { type: 'Hard' } });

  const unlock = await gladys.fake.action('unlock_connector', { device: DEVICE });
  assert.equal(unlock.success, true);
  assert.match(unlock.data.message.en, /released/);

  const before = cp.received.length;
  const refresh = await gladys.fake.action('refresh_charger', { device: DEVICE });
  assert.equal(refresh.success, true);
  assert.deepEqual(
    cp.received.slice(before).map((r) => r.payload.requestedMessage),
    ['StatusNotification', 'MeterValues'],
  );
});

test('an unlock the charge point cannot do is explained', async () => {
  const { gladys, cp } = await setup({ answers: { UnlockConnector: { status: 'NotSupported' } } });
  await boot(cp);
  const ack = await gladys.fake.action('unlock_connector', { device: DEVICE });
  assert.equal(ack.success, true);
  assert.match(ack.data.message.en, /cannot unlock/);
});

test('refreshing an offline charge point says so', async () => {
  const { gladys, cp } = await setup();
  await boot(cp);
  cp.disconnect();
  const ack = await gladys.fake.action('refresh_charger', { device: DEVICE });
  assert.equal(ack.success, false);
  assert.match(ack.error, /not connected/);
});

test('losing the gateway marks the charge points unreachable', async () => {
  const { gladys, link, cp, integration } = await setup();
  await boot(cp);
  link.up = false;
  link.emit('down');
  await flush();
  assert.equal(integration.central.isConnected('EVB-P1'), false);
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.equal(gladys.fake.transports.at(-1).transport, DEVICE_TRANSPORTS.UNREACHABLE);
});

test('restricting the allowed identities closes the other sessions', async () => {
  const { gladys, link, cp, integration } = await setup();
  await boot(cp);
  await gladys.fake.configUpdated({ charge_point_ids: 'EVB-OTHER' });
  assert.deepEqual(link.closed, ['EVB-P1']);
  assert.equal(integration.central.isConnected('EVB-P1'), false);
  assert.deepEqual(integration.config.charge_point_ids, ['EVB-OTHER']);
});

test('a created device receives the known values and a fresh status', async () => {
  const { gladys, cp, store } = await setup();
  await boot(cp);
  store.ensureConnector('EVB-P1', 1).targetCurrent = 16;
  const before = cp.received.length;
  await gladys.fake.deviceCreated({ external_id: DEVICE, features: [] });
  await flush(10);
  assert.equal(gladys.fake.lastState(`${DEVICE}:target-current`), 16);
  assert.equal(gladys.fake.lastState(`${DEVICE}:charge-on`), 0);
  assert.ok(cp.received.slice(before).some((r) => r.action === 'TriggerMessage'));
});

test('a scan re-publishes the known charge points', async () => {
  const { gladys, cp } = await setup();
  await boot(cp);
  await gladys.fake.scanRequest();
  assert.equal(gladys.fake.discoveredDevices.length, 1);
});
