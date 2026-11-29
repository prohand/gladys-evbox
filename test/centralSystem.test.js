import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@gladysassistant/integration-sdk';
import { CentralSystem, HEARTBEAT_INTERVAL_SECONDS } from '../src/ocpp/centralSystem.js';
import { CHARGING_STATE, CONNECTOR_STATUS } from '../src/ocpp/protocol.js';
import { normalizeConfig } from '../src/config.js';
import { ChargePointStore } from '../src/store.js';
import { createChargePoint, createStubLink, flush } from './helpers.js';

const NOW = new Date('2026-11-29T10:00:00.000Z');

function setup({ config = {}, answers } = {}) {
  const link = createStubLink();
  const store = new ChargePointStore(null);
  let current = normalizeConfig(config);
  const central = new CentralSystem({
    transport: link,
    store,
    getConfig: () => current,
    logger: createLogger({ level: 'silent' }),
    now: () => NOW,
    refreshDelayMs: null,
  });
  link.on('connect', (id) => central.handleConnect(id));
  link.on('message', (id, data) => central.handleMessage(id, data));
  link.on('disconnect', (id) => central.handleDisconnect(id));
  const events = [];
  central.on('state', (id, connectorId, partial) => events.push({ id, connectorId, partial }));
  const cp = createChargePoint(link, 'EVB-P1', {
    ChangeConfiguration: { status: 'Accepted' },
    TriggerMessage: { status: 'Accepted' },
    ...answers,
  });
  return {
    link,
    store,
    central,
    events,
    cp,
    setConfig: (raw) => {
      current = normalizeConfig(raw);
    },
  };
}

const BOOT = {
  chargePointVendor: 'EVBox',
  chargePointModel: 'Elvi',
  chargePointSerialNumber: 'EVB-P1',
  firmwareVersion: '4.2.0',
};

test('a BootNotification is accepted and records the charge point', async () => {
  const { cp, store, central } = setup();
  let changed = 0;
  central.on('chargePointsChanged', () => {
    changed += 1;
  });
  cp.connect();
  assert.equal(central.isConnected('EVB-P1'), true);
  const [type, , payload] = await cp.call('BootNotification', BOOT);
  assert.equal(type, 3);
  assert.deepEqual(payload, {
    status: 'Accepted',
    currentTime: NOW.toISOString(),
    interval: HEARTBEAT_INTERVAL_SECONDS,
  });
  assert.deepEqual(store.get('EVB-P1').info, {
    vendor: 'EVBox',
    model: 'Elvi',
    serialNumber: 'EVB-P1',
    firmwareVersion: '4.2.0',
  });
  assert.deepEqual(store.connectorIds('EVB-P1'), [1], 'connector 1 exists from the boot');
  assert.equal(changed, 1);
});

test('after the boot the charge point is configured, then asked for its status', async () => {
  const { cp } = setup({ config: { meter_interval: 30 } });
  cp.connect();
  await cp.call('BootNotification', BOOT);
  await flush(10);
  assert.deepEqual(
    cp.received.map(({ action, payload }) => [action, payload.key ?? payload.requestedMessage]),
    [
      ['ChangeConfiguration', 'MeterValueSampleInterval'],
      ['ChangeConfiguration', 'MeterValuesSampledData'],
      ['TriggerMessage', 'StatusNotification'],
      ['TriggerMessage', 'MeterValues'],
    ],
  );
  assert.equal(cp.received[0].payload.value, '30');
});

test('a meter interval of 0 keeps the setting of the charge point', async () => {
  const { cp } = setup({ config: { meter_interval: 0 } });
  cp.connect();
  await cp.call('BootNotification', BOOT);
  await flush(10);
  assert.ok(!cp.received.some(({ payload }) => payload.key === 'MeterValueSampleInterval'));
});

test('Heartbeat, Authorize and DataTransfer get their answer; unknown actions NotImplemented', async () => {
  const { cp } = setup();
  cp.connect();
  assert.deepEqual((await cp.call('Heartbeat', {}))[2], { currentTime: NOW.toISOString() });
  assert.deepEqual((await cp.call('Authorize', { idTag: 'ABC' }))[2], {
    idTagInfo: { status: 'Accepted' },
  });
  assert.deepEqual((await cp.call('DataTransfer', { vendorId: 'x' }))[2], {
    status: 'UnknownVendorId',
  });
  assert.deepEqual((await cp.call('FirmwareStatusNotification', { status: 'Idle' }))[2], {});
  const error = await cp.call('ReserveNow', {});
  assert.equal(error[0], 4);
  assert.equal(error[2], 'NotImplemented');
});

test('a StatusNotification publishes the connector status, charging state and cable', async () => {
  const { cp, events, store, central } = setup();
  let changed = 0;
  central.on('chargePointsChanged', () => {
    changed += 1;
  });
  cp.connect();
  await cp.call('StatusNotification', { connectorId: 2, status: 'Charging', errorCode: 'NoError' });
  assert.deepEqual(events.at(-1), {
    id: 'EVB-P1',
    connectorId: 2,
    partial: {
      errorCode: 'NoError',
      connectorStatus: CONNECTOR_STATUS.OCCUPIED,
      chargingState: CHARGING_STATE.CHARGING,
      plugged: true,
    },
  });
  assert.deepEqual(store.connectorIds('EVB-P1'), [2], 'a new connector appears');
  assert.equal(changed, 1);

  await cp.call('StatusNotification', {
    connectorId: 0,
    status: 'Available',
    errorCode: 'NoError',
  });
  assert.equal(events.length, 1, 'connector 0 is the charge point itself');

  await cp.call('StatusNotification', {
    connectorId: 2,
    status: 'Faulted',
    errorCode: 'GroundFailure',
  });
  assert.deepEqual(events.at(-1).partial, {
    errorCode: 'GroundFailure',
    connectorStatus: CONNECTOR_STATUS.FAULTED,
  });
  assert.equal(changed, 1, 'a known connector does not re-publish the devices');
});

test('a full charge: start, meter values, stop, with the session energy', async () => {
  const { cp, events, store } = setup();
  cp.connect();
  const [, , started] = await cp.call('StartTransaction', {
    connectorId: 1,
    idTag: 'gladys',
    meterStart: 1000000,
    timestamp: NOW.toISOString(),
  });
  assert.equal(started.idTagInfo.status, 'Accepted');
  assert.ok(Number.isInteger(started.transactionId));
  assert.deepEqual(events.at(-1).partial, { charging: true, energyKwh: 1000, sessionKwh: 0 });

  await cp.call('MeterValues', {
    connectorId: 1,
    transactionId: started.transactionId,
    meterValue: [
      {
        timestamp: NOW.toISOString(),
        sampledValue: [
          { value: '1005500', measurand: 'Energy.Active.Import.Register', unit: 'Wh' },
          { value: '7360', measurand: 'Power.Active.Import', unit: 'W' },
          { value: '32', measurand: 'Current.Import', unit: 'A' },
        ],
      },
    ],
  });
  assert.deepEqual(events.at(-1).partial, {
    energyKwh: 1005.5,
    powerKw: 7.36,
    currentA: 32,
    sessionKwh: 5.5,
  });

  const [, , stopped] = await cp.call('StopTransaction', {
    transactionId: started.transactionId,
    meterStop: 1012345,
    timestamp: NOW.toISOString(),
    reason: 'EVDisconnected',
  });
  assert.deepEqual(stopped, { idTagInfo: { status: 'Accepted' } });
  assert.deepEqual(events.at(-1).partial, {
    charging: false,
    powerKw: 0,
    currentA: 0,
    energyKwh: 1012.345,
    sessionKwh: 12.345,
  });
  const connector = store.get('EVB-P1').connectors['1'];
  assert.equal(connector.transaction, undefined);
  assert.equal(connector.lastSessionKwh, 12.345);
});

test('transaction ids never repeat, across restarts too', () => {
  const store = new ChargePointStore(null);
  const first = store.nextTransactionId(NOW.getTime());
  const second = store.nextTransactionId(NOW.getTime());
  assert.equal(second, first + 1);
  // The clock went backwards: the stored counter still wins.
  assert.equal(store.nextTransactionId(0), second + 1);
  assert.ok(first < 2 ** 31, 'OCPP transaction ids are 32-bit integers');
});

test('an unknown StopTransaction is accepted so the charge point empties its queue', async () => {
  const { cp, events } = setup();
  cp.connect();
  const [, , payload] = await cp.call('StopTransaction', { transactionId: 999, meterStop: 1 });
  assert.deepEqual(payload, { idTagInfo: { status: 'Accepted' } });
  assert.equal(events.length, 0);
});

test('a StartTransaction without a valid connector is refused', async () => {
  const { cp } = setup();
  cp.connect();
  const error = await cp.call('StartTransaction', { connectorId: 0, idTag: 'x', meterStart: 0 });
  assert.equal(error[0], 4);
  assert.equal(error[2], 'PropertyConstraintViolation');
});

test('remote start sends the configured badge, remote stop the transaction id', async () => {
  const { cp, central } = setup({
    config: { id_tag: 'MYTAG' },
    answers: {
      RemoteStartTransaction: { status: 'Accepted' },
      RemoteStopTransaction: { status: 'Accepted' },
    },
  });
  cp.connect();
  await central.startCharging('EVB-P1', 1);
  assert.deepEqual(cp.received.at(-1), {
    action: 'RemoteStartTransaction',
    payload: { connectorId: 1, idTag: 'MYTAG' },
  });

  // Nothing to stop yet.
  await central.stopCharging('EVB-P1', 1);
  assert.equal(cp.received.length, 1);

  const [, , { transactionId }] = await cp.call('StartTransaction', {
    connectorId: 1,
    idTag: 'MYTAG',
    meterStart: 0,
  });
  // Already charging: no second start.
  await central.startCharging('EVB-P1', 1);
  assert.equal(cp.received.length, 1);

  await central.stopCharging('EVB-P1', 1);
  assert.deepEqual(cp.received.at(-1), {
    action: 'RemoteStopTransaction',
    payload: { transactionId },
  });
});

test('a refused remote start fails with a clear error', async () => {
  const { cp, central } = setup({ answers: { RemoteStartTransaction: { status: 'Rejected' } } });
  cp.connect();
  await assert.rejects(central.startCharging('EVB-P1', 1), /refused to start/);
});

test('the current limit installs a default profile, and one on the charge in progress', async () => {
  const { cp, central, events, store } = setup({
    answers: { SetChargingProfile: { status: 'Accepted' } },
  });
  cp.connect();
  await central.setMaxCurrent('EVB-P1', 1, 16);
  assert.equal(cp.received.length, 1);
  assert.deepEqual(cp.received[0].payload, {
    connectorId: 1,
    csChargingProfiles: {
      chargingProfileId: 1001,
      stackLevel: 0,
      chargingProfilePurpose: 'TxDefaultProfile',
      chargingProfileKind: 'Relative',
      chargingSchedule: {
        chargingRateUnit: 'A',
        chargingSchedulePeriod: [{ startPeriod: 0, limit: 16 }],
      },
    },
  });
  assert.deepEqual(events.at(-1).partial, { targetCurrent: 16 });
  assert.equal(store.get('EVB-P1').connectors['1'].targetCurrent, 16);

  const [, , { transactionId }] = await cp.call('StartTransaction', {
    connectorId: 1,
    idTag: 'x',
    meterStart: 0,
  });
  await central.setMaxCurrent('EVB-P1', 1, 10);
  const txProfile = cp.received.at(-1).payload.csChargingProfiles;
  assert.equal(txProfile.chargingProfilePurpose, 'TxProfile');
  assert.equal(txProfile.transactionId, transactionId);
  assert.equal(txProfile.chargingSchedule.chargingSchedulePeriod[0].limit, 10);
});

test('a refused current limit is not recorded', async () => {
  const { cp, central, store } = setup({ answers: { SetChargingProfile: { status: 'Rejected' } } });
  cp.connect();
  await assert.rejects(central.setMaxCurrent('EVB-P1', 1, 16), /refused the current limit/);
  assert.equal(store.get('EVB-P1').connectors['1'], undefined);
});

test('a CALLERROR answer rejects the call with its code', async () => {
  const { link, central } = setup();
  link.emit('connect', 'EVB-P1');
  link.on('sent', (id, message) => {
    if (message[0] === 2) {
      setImmediate(() =>
        link.emit('message', id, JSON.stringify([4, message[1], 'NotSupported', 'No reset', {}])),
      );
    }
  });
  await assert.rejects(central.reset('EVB-P1'), (err) => err.code === 'NotSupported');
});

test('calls time out, and fail at once when the charge point leaves or is offline', async () => {
  const { cp, central } = setup();
  await assert.rejects(central.reset('EVB-P1'), (err) => err.code === 'NotConnected');
  cp.connect();
  await assert.rejects(central.reset('EVB-P1', 'Soft', 20), (err) => err.code === 'Timeout');
  const pending = central.reset('EVB-P1', 'Soft', 10000);
  cp.disconnect();
  await assert.rejects(pending, (err) => err.code === 'Disconnected');
  assert.equal(central.pending.size, 0);
});

test('a link down disconnects every charge point', async () => {
  const { cp, central } = setup();
  const connections = [];
  central.on('connection', (id, connected) => connections.push([id, connected]));
  cp.connect();
  central.handleLinkDown();
  assert.equal(central.isConnected('EVB-P1'), false);
  assert.deepEqual(connections, [
    ['EVB-P1', true],
    ['EVB-P1', false],
  ]);
});

test('a charge point outside the allowed identities is closed and ignored', async () => {
  const { link, central, store } = setup({ config: { charge_point_ids: 'EVB-OTHER' } });
  link.emit('connect', 'EVB-P1');
  assert.deepEqual(link.closed, ['EVB-P1']);
  assert.equal(central.isConnected('EVB-P1'), false);
  await central.handleMessage('EVB-P1', '[2,"1","BootNotification",{}]');
  assert.equal(link.sent.length, 0);
  assert.equal(store.get('EVB-P1'), undefined);
});

test('the unlock and reset commands carry their parameters', async () => {
  const { cp, central } = setup({
    answers: { UnlockConnector: { status: 'Unlocked' }, Reset: { status: 'Accepted' } },
  });
  cp.connect();
  assert.equal(await central.unlock('EVB-P1', 2), 'Unlocked');
  await central.reset('EVB-P1', 'Hard');
  assert.deepEqual(cp.received, [
    { action: 'UnlockConnector', payload: { connectorId: 2 } },
    { action: 'Reset', payload: { type: 'Hard' } },
  ]);
});

test('invalid frames and stray answers are ignored', async () => {
  const { cp, link, central } = setup();
  cp.connect();
  await central.handleMessage('EVB-P1', 'garbage');
  await central.handleMessage('EVB-P1', '[3,"unknown",{}]');
  assert.equal(link.sent.length, 0);
});

test('the store persists the charge points under the data folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'evbox-'));
  try {
    const file = join(dir, 'sub', 'charge-points.json');
    const store = new ChargePointStore(file).load();
    store.ensureConnector('EVB-P1', 1).targetCurrent = 16;
    store.nextTransactionId(NOW.getTime());
    store.save();
    const reloaded = new ChargePointStore(file).load();
    assert.equal(reloaded.get('EVB-P1').connectors['1'].targetCurrent, 16);
    assert.equal(reloaded.data.lastTransactionId, store.data.lastTransactionId);
    reloaded.remove('EVB-P1');
    assert.deepEqual(reloaded.ids(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
