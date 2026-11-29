import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  DEVICE_TRANSPORTS,
} from '@gladysassistant/integration-sdk';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import {
  FEATURES,
  buildConnectorDevice,
  buildDiscoveredDevices,
  buildStates,
  buildTransportEntries,
  featureKey,
  findConnector,
  platformId,
  storedStates,
} from '../src/devices/charger.js';
import { normalizeConfig } from '../src/config.js';
import { ChargePointStore } from '../src/store.js';

const config = normalizeConfig();

function storeWith() {
  const store = new ChargePointStore(null);
  store.ensure('EVB-P1').info = { vendor: 'EVBox', model: 'Elvi', firmwareVersion: '4.2' };
  store.ensureConnector('EVB-P1', 1);
  store.ensure('EVB-P2').info = { vendor: 'EVBox', model: 'BusinessLine' };
  store.ensureConnector('EVB-P2', 1);
  store.ensureConnector('EVB-P2', 2);
  return store;
}

test('one device per connector, named after the charge point', () => {
  const gladys = createFakeGladys();
  const devices = buildDiscoveredDevices(gladys, storeWith(), config);
  assert.deepEqual(
    devices.map((d) => d.name),
    ['EVBox Elvi (EVB-P1)', 'EVBox BusinessLine (EVB-P2) #1', 'EVBox BusinessLine (EVB-P2) #2'],
  );
  assert.deepEqual(
    devices.map((d) => d.external_id),
    [
      'ext:test-integration:charger:EVB-P1-1',
      'ext:test-integration:charger:EVB-P2-1',
      'ext:test-integration:charger:EVB-P2-2',
    ],
  );
  assert.ok(
    devices.every((d) => d.should_poll === false),
    'values are pushed, never polled',
  );
});

test('a charge point without boot information still gets a name', () => {
  const store = new ChargePointStore(null);
  store.ensureConnector('EVB-P9', 1);
  const [device] = buildDiscoveredDevices(createFakeGladys(), store, config);
  assert.equal(device.name, 'EVBox (EVB-P9)');
  assert.deepEqual(device.params, [
    { name: 'CHARGE_POINT_ID', value: 'EVB-P9' },
    { name: 'CONNECTOR_ID', value: '1' },
  ]);
});

test('the platform id keeps the identity, minus the external id separators', () => {
  assert.equal(platformId('EVB-P1234567', 1), 'EVB-P1234567-1');
  assert.equal(platformId('site:box 1', 2), 'site_box_1-2');
});

test('Gladys accepts the discovery payload', async () => {
  // The SDK fake checks the payload like the host API does: external_id
  // prefix, known category/type/unit, and every feature column Gladys needs.
  const gladys = createFakeGladys();
  await gladys.publishDiscoveredDevices(buildDiscoveredDevices(gladys, storeWith(), config));
  assert.equal(gladys.fake.discoveredDevices.length, 3);
});

test('every feature carries the columns Gladys needs to create it', () => {
  for (const device of buildDiscoveredDevices(createFakeGladys(), storeWith(), config)) {
    for (const feature of device.features) {
      const where = `${device.name} / ${feature.name ?? feature.external_id}`;
      assert.ok(typeof feature.name === 'string' && feature.name.length > 0, `${where}: name`);
      assert.ok(Number.isFinite(feature.min), `${where}: min must be a finite number`);
      assert.ok(Number.isFinite(feature.max), `${where}: max must be a finite number`);
      assert.ok(feature.min <= feature.max, `${where}: min must not exceed max`);
      assert.equal(typeof feature.read_only, 'boolean', `${where}: read_only`);
      assert.equal(typeof feature.has_feedback, 'boolean', `${where}: has_feedback`);
    }
  }
});

test('only the charge command and the current limit are controllable', () => {
  const store = storeWith();
  const device = buildConnectorDevice(
    createFakeGladys(),
    'EVB-P1',
    1,
    store.get('EVB-P1'),
    normalizeConfig({ max_current: 16 }),
  );
  const writable = device.features.filter((f) => !f.read_only);
  assert.deepEqual(
    writable.map((f) => f.type),
    [
      DEVICE_FEATURE_TYPES.ELECTRICAL_VEHICLE_CHARGE.CHARGE_ON,
      DEVICE_FEATURE_TYPES.ELECTRICAL_VEHICLE_CHARGE.TARGET_CURRENT,
    ],
  );
  const limit = writable[1];
  assert.equal(limit.min, 6);
  assert.equal(limit.max, 16, 'bounded by the configured maximum');
  const status = device.features.find(
    (f) => f.category === DEVICE_FEATURE_CATEGORIES.CHARGING_STATION,
  );
  assert.equal(status.type, DEVICE_FEATURE_TYPES.CHARGING_STATION.CONNECTOR_STATUS);
});

test('feature external ids are unique and use the stable feature keys', () => {
  const devices = buildDiscoveredDevices(createFakeGladys(), storeWith(), config);
  const ids = devices.flatMap((d) => d.features.map((f) => f.external_id));
  assert.equal(new Set(ids).size, ids.length);
  const keys = devices[0].features.map((f) => featureKey(devices[0], f));
  assert.deepEqual(keys.sort(), Object.values(FEATURES).sort());
});

test('a device external id leads back to its charge point and connector', () => {
  const gladys = createFakeGladys();
  const store = storeWith();
  assert.deepEqual(findConnector(gladys, store, 'ext:test-integration:charger:EVB-P2-2'), {
    chargePointId: 'EVB-P2',
    connectorId: 2,
  });
  assert.equal(findConnector(gladys, store, 'ext:test-integration:charger:nope-1'), null);
  assert.equal(featureKey({ external_id: 'a' }, { external_id: 'b:power' }), null);
});

test('connector values become Gladys states, text for the error code', () => {
  const states = buildStates(createFakeGladys(), 'EVB-P1', 1, {
    connectorStatus: 1,
    plugged: true,
    charging: false,
    powerKw: 7.4,
    errorCode: 'NoError',
    unknown: 3,
    voltageV: undefined,
  });
  const base = 'ext:test-integration:charger:EVB-P1-1';
  assert.deepEqual(states, [
    { device_feature_external_id: `${base}:connector-status`, state: 1 },
    { device_feature_external_id: `${base}:plugged`, state: 1 },
    { device_feature_external_id: `${base}:charge-on`, state: 0 },
    { device_feature_external_id: `${base}:power`, state: 7.4 },
    { device_feature_external_id: `${base}:error`, text: 'NoError' },
  ]);
});

test('the stored values are re-published for a re-created device', () => {
  const gladys = createFakeGladys();
  const store = storeWith();
  const connector = store.ensureConnector('EVB-P1', 1);
  connector.targetCurrent = 16;
  connector.lastSessionKwh = 12.3;
  const base = 'ext:test-integration:charger:EVB-P1-1';
  assert.deepEqual(storedStates(gladys, store, 'EVB-P1', 1), [
    { device_feature_external_id: `${base}:charge-on`, state: 0 },
    { device_feature_external_id: `${base}:target-current`, state: 16 },
    { device_feature_external_id: `${base}:session-energy`, state: 12.3 },
  ]);
});

test('the transport badge is local while connected, unreachable otherwise', () => {
  const entries = buildTransportEntries(createFakeGladys(), storeWith(), (id) => id === 'EVB-P1');
  assert.deepEqual(
    entries.map((e) => e.transport),
    [DEVICE_TRANSPORTS.LOCAL, DEVICE_TRANSPORTS.UNREACHABLE, DEVICE_TRANSPORTS.UNREACHABLE],
  );
});
