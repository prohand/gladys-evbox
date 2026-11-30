// -----------------------------------------------------------------------------
// Scene triggers and scene actions, end-to-end: the SDK's fake Gladys, the
// integration wiring and a simulated charge point behind a stub gateway link.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createLogger } from '@gladysassistant/integration-sdk';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { createIntegration } from '../src/integration.js';
import { SCENE_TRIGGERS } from '../src/scenes.js';
import { ChargePointStore } from '../src/store.js';
import { createChargePoint, createStubLink, flush } from './helpers.js';

const manifest = JSON.parse(
  await readFile(new URL('../gladys-assistant-integration.json', import.meta.url), 'utf8'),
);
const DEVICE = 'ext:test-integration:charger:EVB-P1-1';

async function setup({ config = {}, answers = {} } = {}) {
  const gladys = createFakeGladys({ config });
  const link = createStubLink();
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
  cp.connect();
  await cp.call('BootNotification', { chargePointVendor: 'EVBox', chargePointModel: 'Elvi' });
  await flush(10);
  return { gladys, link, store, integration, cp };
}

const status = (cp, value, extra = {}) =>
  cp.call('StatusNotification', { connectorId: 1, status: value, errorCode: 'NoError', ...extra });

const eventsOf = (gladys, key) => gladys.fake.sceneEvents.filter((e) => e.key === key);

/** Every key of `data` is a declared field or variable, every value a primitive. */
function assertDeclared(event) {
  const trigger = manifest.scene_triggers.find((t) => t.key === event.key);
  assert.ok(trigger, `trigger "${event.key}" is not declared`);
  const declared = [...trigger.fields, ...trigger.variables].map((entry) => entry.key);
  for (const [key, value] of Object.entries(event.data)) {
    assert.ok(declared.includes(key), `${event.key}: data.${key} is not declared`);
    assert.ok(value === null || typeof value !== 'object', `${event.key}: data.${key}`);
  }
  for (const variable of trigger.variables) {
    assert.ok(variable.key in event.data, `${event.key}: variable ${variable.key} is missing`);
  }
}

test('a full charge fires plugged, started, stopped and unplugged, once each', async () => {
  const { gladys, cp } = await setup();
  await status(cp, 'Available');
  await status(cp, 'Available'); // repeated: no transition
  await status(cp, 'Preparing');
  const [, , { transactionId }] = await cp.call('StartTransaction', {
    connectorId: 1,
    idTag: 'BADGE1',
    meterStart: 1000,
    timestamp: '2026-11-29T10:00:00Z',
  });
  await status(cp, 'Charging');
  await cp.call('StopTransaction', {
    transactionId,
    meterStop: 8500,
    timestamp: '2026-11-29T11:30:00Z',
    reason: 'EVDisconnected',
  });
  await status(cp, 'Finishing');
  await status(cp, 'Available');
  await flush();

  for (const event of gladys.fake.sceneEvents) {
    assertDeclared(event);
  }
  assert.deepEqual(eventsOf(gladys, SCENE_TRIGGERS.VEHICLE_PLUGGED), [
    {
      key: 'vehicle_plugged',
      data: { device: DEVICE, charge_point: 'EVB-P1', connector: 1, status: 'Preparing' },
    },
  ]);
  assert.deepEqual(eventsOf(gladys, SCENE_TRIGGERS.CHARGING_STARTED)[0].data, {
    device: DEVICE,
    charge_point: 'EVB-P1',
    connector: 1,
    id_tag: 'BADGE1',
    meter_kwh: 1,
  });
  assert.deepEqual(eventsOf(gladys, SCENE_TRIGGERS.CHARGING_STOPPED)[0].data, {
    device: DEVICE,
    charge_point: 'EVB-P1',
    connector: 1,
    reason: 'EVDisconnected',
    id_tag: 'BADGE1',
    session_kwh: 7.5,
    meter_kwh: 8.5,
    duration_minutes: 90,
  });
  assert.deepEqual(eventsOf(gladys, SCENE_TRIGGERS.VEHICLE_UNPLUGGED)[0].data.session_kwh, 7.5);
  assert.deepEqual(
    eventsOf(gladys, SCENE_TRIGGERS.STATUS_CHANGED).map((e) => [
      e.data.previous_status,
      e.data.status,
    ]),
    [
      ['Available', 'Preparing'],
      ['Preparing', 'Charging'],
      ['Charging', 'Finishing'],
      ['Finishing', 'Available'],
    ],
  );
  for (const key of [
    'vehicle_plugged',
    'charging_started',
    'charging_stopped',
    'vehicle_unplugged',
  ]) {
    assert.equal(eventsOf(gladys, key).length, 1, `${key} fires once`);
  }
});

test('a stop without reason is a local stop', async () => {
  const { gladys, cp } = await setup();
  const [, , { transactionId }] = await cp.call('StartTransaction', {
    connectorId: 1,
    idTag: 'gladys',
    meterStart: 0,
  });
  await cp.call('StopTransaction', { transactionId, meterStop: 0 });
  await flush();
  const [stopped] = eventsOf(gladys, SCENE_TRIGGERS.CHARGING_STOPPED);
  assert.equal(stopped.data.reason, 'Local');
  assert.equal(stopped.data.duration_minutes, 0);
});

test('a fault fires once, and again only for another fault', async () => {
  const { gladys, cp } = await setup();
  await status(cp, 'Available');
  await status(cp, 'Faulted', { errorCode: 'GroundFailure', info: 'RCD tripped' });
  await status(cp, 'Faulted', { errorCode: 'GroundFailure', info: 'RCD tripped' });
  await status(cp, 'Available');
  await status(cp, 'Available', { errorCode: 'HighTemperature', vendorErrorCode: 'T42' });
  await flush();
  const faults = eventsOf(gladys, SCENE_TRIGGERS.FAULT);
  faults.forEach(assertDeclared);
  assert.deepEqual(
    faults.map((e) => e.data),
    [
      {
        device: DEVICE,
        charge_point: 'EVB-P1',
        connector: 1,
        error_code: 'GroundFailure',
        status: 'Faulted',
        info: 'RCD tripped',
        vendor_error_code: null,
      },
      {
        device: DEVICE,
        charge_point: 'EVB-P1',
        connector: 1,
        error_code: 'HighTemperature',
        status: 'Available',
        info: null,
        vendor_error_code: 'T42',
      },
    ],
  );
});

test('the cable state survives a fault: no plugged event after Faulted', async () => {
  const { gladys, cp } = await setup();
  await status(cp, 'Charging');
  await status(cp, 'Faulted', { errorCode: 'OtherError' });
  await status(cp, 'Charging');
  await flush();
  assert.equal(eventsOf(gladys, SCENE_TRIGGERS.VEHICLE_PLUGGED).length, 0);
  assert.equal(eventsOf(gladys, SCENE_TRIGGERS.VEHICLE_UNPLUGGED).length, 0);
});

test('a charge point going offline and back fires one event per connector', async () => {
  const { gladys, cp, link } = await setup();
  await status(cp, 'Available');
  await cp.call('StatusNotification', {
    connectorId: 2,
    status: 'Available',
    errorCode: 'NoError',
  });
  cp.disconnect();
  await flush();
  const offline = eventsOf(gladys, SCENE_TRIGGERS.OFFLINE);
  offline.forEach(assertDeclared);
  assert.deepEqual(
    offline.map((e) => e.data),
    [
      { device: DEVICE, charge_point: 'EVB-P1', connector: 1 },
      {
        device: 'ext:test-integration:charger:EVB-P1-2',
        charge_point: 'EVB-P1',
        connector: 2,
      },
    ],
  );

  const before = eventsOf(gladys, SCENE_TRIGGERS.ONLINE).length;
  link.emit('connect', 'EVB-P1', 'ocpp1.6');
  await flush();
  assert.equal(eventsOf(gladys, SCENE_TRIGGERS.ONLINE).length - before, 2);

  // Losing the gateway takes every charge point offline.
  link.up = false;
  link.emit('down');
  await flush();
  assert.equal(eventsOf(gladys, SCENE_TRIGGERS.OFFLINE).length, 4);
});

test('scene actions start a charge with a limit, then stop it', async () => {
  const { gladys, cp } = await setup({
    config: { max_current: 20 },
    answers: {
      RemoteStartTransaction: { status: 'Accepted' },
      RemoteStopTransaction: { status: 'Accepted' },
      SetChargingProfile: { status: 'Accepted' },
    },
  });
  const started = await gladys.fake.sceneAction('start_charging', { device: DEVICE, current: 25 });
  assert.equal(started.success, true, started.error);
  assert.deepEqual(started.data.outputs, { already_charging: false, current_limit: 20 });
  assert.deepEqual(
    cp.received.slice(-2).map((r) => r.action),
    ['SetChargingProfile', 'RemoteStartTransaction'],
  );

  const [, , { transactionId }] = await cp.call('StartTransaction', {
    connectorId: 1,
    idTag: 'gladys',
    meterStart: 0,
  });
  await cp.call('MeterValues', {
    connectorId: 1,
    transactionId,
    meterValue: [
      {
        timestamp: '2026-11-29T10:10:00Z',
        sampledValue: [{ value: '2400', measurand: 'Energy.Active.Import.Register', unit: 'Wh' }],
      },
    ],
  });
  const again = await gladys.fake.sceneAction('start_charging', { device: DEVICE });
  assert.deepEqual(again.data.outputs, { already_charging: true, current_limit: null });

  const stopped = await gladys.fake.sceneAction('stop_charging', { device: DEVICE });
  assert.equal(stopped.success, true, stopped.error);
  assert.deepEqual(stopped.data.outputs, { was_charging: true, session_kwh: 2.4 });
  assert.deepEqual(cp.received.at(-1), {
    action: 'RemoteStopTransaction',
    payload: { transactionId },
  });
  // A command fires no scene event by itself: only the charge point reports do.
  assert.equal(eventsOf(gladys, SCENE_TRIGGERS.CHARGING_STOPPED).length, 0);
});

test('set_current_limit clamps the current and reports it', async () => {
  const { gladys, cp } = await setup({ answers: { SetChargingProfile: { status: 'Accepted' } } });
  const ack = await gladys.fake.sceneAction('set_current_limit', { device: DEVICE, current: 3 });
  assert.equal(ack.success, true, ack.error);
  assert.deepEqual(ack.data.outputs, { current_limit: 6 });
  assert.equal(
    cp.received.at(-1).payload.csChargingProfiles.chargingSchedule.chargingSchedulePeriod[0].limit,
    6,
  );

  const invalid = await gladys.fake.sceneAction('set_current_limit', {
    device: DEVICE,
    current: 'x',
  });
  assert.equal(invalid.success, false);
});

test('get_charger_status gives the last known values', async () => {
  const { gladys, cp } = await setup();
  await status(cp, 'Charging');
  await cp.call('MeterValues', {
    connectorId: 1,
    meterValue: [
      {
        timestamp: '2026-11-29T10:10:00Z',
        sampledValue: [
          { value: '12345', measurand: 'Energy.Active.Import.Register', unit: 'Wh' },
          { value: '7.4', measurand: 'Power.Active.Import', unit: 'kW' },
        ],
      },
    ],
  });
  const ack = await gladys.fake.sceneAction('get_charger_status', { device: DEVICE });
  assert.equal(ack.success, true, ack.error);
  assert.deepEqual(ack.data.outputs, {
    connected: true,
    status: 'Charging',
    charging: false,
    plugged: true,
    power_kw: 7.4,
    session_kwh: null,
    energy_kwh: 12.345,
    current_limit: null,
    error_code: 'NoError',
  });
});

test('refresh, unlock and reset run as scene actions; offline is an output', async () => {
  const { gladys, cp } = await setup({
    answers: { Reset: { status: 'Accepted' }, UnlockConnector: { status: 'Unlocked' } },
  });
  const refresh = await gladys.fake.sceneAction('refresh_charger', { device: DEVICE });
  assert.deepEqual(refresh.data.outputs, { connected: true });
  assert.equal(cp.received.at(-1).action, 'TriggerMessage');

  const unlock = await gladys.fake.sceneAction('unlock_connector', { device: DEVICE });
  assert.deepEqual(unlock.data.outputs, { unlocked: true, status: 'Unlocked' });

  const reset = await gladys.fake.sceneAction('reset_charger', { device: DEVICE, type: 'soft' });
  assert.deepEqual(reset.data.outputs, { type: 'soft' });
  assert.deepEqual(cp.received.at(-1), { action: 'Reset', payload: { type: 'Soft' } });

  cp.disconnect();
  const offline = await gladys.fake.sceneAction('refresh_charger', { device: DEVICE });
  assert.equal(offline.success, true);
  assert.deepEqual(offline.data.outputs, { connected: false });
  const status_ = await gladys.fake.sceneAction('get_charger_status', { device: DEVICE });
  assert.equal(status_.data.outputs.connected, false);
});

test('a scene action on an unknown connector fails that action only', async () => {
  const { gladys } = await setup();
  for (const action of manifest.scene_actions) {
    const ack = await gladys.fake.sceneAction(action.key, { device: 'unknown', current: 10 });
    assert.equal(ack.success, false, `${action.key} must fail`);
    assert.match(ack.error, /Unknown charge point device/, action.key);
  }
});

test('every scene action output is declared in the manifest', async () => {
  const { gladys } = await setup({
    answers: {
      RemoteStartTransaction: { status: 'Accepted' },
      SetChargingProfile: { status: 'Accepted' },
      Reset: { status: 'Accepted' },
      UnlockConnector: { status: 'Unlocked' },
    },
  });
  for (const action of manifest.scene_actions) {
    const ack = await gladys.fake.sceneAction(action.key, { device: DEVICE, current: 10 });
    assert.equal(ack.success, true, `${action.key}: ${ack.error}`);
    const declared = action.outputs.map((o) => o.key);
    assert.deepEqual(Object.keys(ack.data.outputs).sort(), [...declared].sort(), action.key);
  }
});
