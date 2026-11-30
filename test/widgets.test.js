// -----------------------------------------------------------------------------
// Dashboard widget `charger`, through the SDK's fake Gladys: the content is
// checked with the SDK's own validator (what the core would render).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, validateWidgetContent } from '@gladysassistant/integration-sdk';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { buildDiscoveredDevices } from '../src/devices/charger.js';
import { createIntegration } from '../src/integration.js';
import { CHARGER_WIDGET, createWidgetRefresher } from '../src/widgets.js';
import { ChargePointStore } from '../src/store.js';
import { createChargePoint, createStubLink, flush } from './helpers.js';

const DEVICE = 'ext:test-integration:charger:EVB-P1-1';

async function setup({ answers = {} } = {}) {
  const gladys = createFakeGladys();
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
  return { gladys, store, integration, cp };
}

const getContent = async (gladys, settings = { device: DEVICE }, language = 'en') => {
  const ack = await gladys.fake.widgetGet(CHARGER_WIDGET, { settings, language });
  assert.equal(ack.success, true, ack.error);
  return ack.data.content;
};

const byType = (content, type) => content.components.filter((c) => c.type === type);
const statusValue = (content, label) =>
  byType(content, 'status')[0].items.find((item) => item.label.en === label)?.value;

test('the charger widget shows a charging connector, rendered exactly as sent', async () => {
  const { gladys, cp } = await setup();
  await cp.call('StatusNotification', { connectorId: 1, status: 'Charging', errorCode: 'NoError' });
  await cp.call('StartTransaction', { connectorId: 1, idTag: 'gladys', meterStart: 0 });
  const content = await getContent(gladys);

  assert.deepEqual(validateWidgetContent(content), []);
  assert.equal(statusValue(content, 'Connection').en, 'Online');
  assert.deepEqual(statusValue(content, 'Connector'), {
    en: 'Charging',
    fr: 'En charge',
    de: 'Lädt',
    es: 'Cargando',
  });
  assert.equal(statusValue(content, 'Vehicle').en, 'Plugged in');
  const [toggle] = byType(content, 'button');
  assert.deepEqual([toggle.label.en, toggle.value], ['Stop charging', 0]);
  assert.equal(toggle.device_feature, `${DEVICE}:charge-on`);
});

test('the live tiles and the chart reference features the device publishes', async () => {
  const { gladys, store } = await setup();
  const content = await getContent(gladys);
  const featureIds = new Set(
    buildDiscoveredDevices(gladys, store, { max_current: 32 }).flatMap((device) =>
      device.features.map((feature) => feature.external_id),
    ),
  );
  const referenced = content.components.flatMap((c) => [
    ...(c.device_feature ? [c.device_feature] : []),
    ...(c.device_features ?? []),
  ]);
  assert.ok(referenced.length >= 5);
  for (const id of referenced) {
    assert.ok(featureIds.has(id), `${id} is not a published feature`);
  }
});

test('an idle connector offers the start button, a fault shows the error', async () => {
  const { gladys, cp } = await setup();
  await cp.call('StatusNotification', {
    connectorId: 1,
    status: 'Faulted',
    errorCode: 'GroundFailure',
  });
  await flush();
  const content = await getContent(gladys);
  assert.deepEqual(validateWidgetContent(content), []);
  assert.equal(byType(content, 'button')[0].label.en, 'Start charging');
  assert.equal(statusValue(content, 'Error'), 'GroundFailure');
  assert.equal(statusValue(content, 'Connector').en, 'Faulted');
});

test('an offline charge point shows no command button', async () => {
  const { gladys, cp } = await setup();
  cp.disconnect();
  const content = await getContent(gladys);
  assert.deepEqual(validateWidgetContent(content), []);
  assert.equal(statusValue(content, 'Connection').en, 'Offline');
  assert.equal(byType(content, 'button').length, 0);
});

test('without a connector, or an unknown one, the widget explains it in four languages', async () => {
  const { gladys } = await setup();
  for (const settings of [{}, { device: 'ext:test-integration:charger:nope-1' }]) {
    const content = await getContent(gladys, settings);
    assert.deepEqual(validateWidgetContent(content), []);
    const [text] = content.components;
    assert.equal(text.type, 'text');
    assert.ok(text.text.en && text.text.fr && text.text.de && text.text.es);
  }
});

test('every text of the widget is in English, French, German and Spanish', async () => {
  const { gladys, cp } = await setup();
  await cp.call('StatusNotification', {
    connectorId: 1,
    status: 'Preparing',
    errorCode: 'NoError',
  });
  const content = await getContent(gladys);
  const texts = content.components.flatMap((c) => [
    c.label,
    c.title,
    c.text,
    ...(c.items ?? []).flatMap((item) => [item.label, item.value]),
  ]);
  for (const text of texts.filter((t) => t && typeof t === 'object')) {
    assert.ok(text.en && text.fr && text.de && text.es, JSON.stringify(text));
  }
});

test('the widget buttons unlock the cable and refresh the charge point', async () => {
  const { gladys, cp } = await setup({ answers: { UnlockConnector: { status: 'Unlocked' } } });
  const settings = { device: DEVICE };
  const unlock = await gladys.fake.widgetAction(CHARGER_WIDGET, 'unlock', {}, { settings });
  assert.equal(unlock.success, true, unlock.error);
  assert.match(unlock.data.message.en, /released/);
  assert.deepEqual(cp.received.at(-1), { action: 'UnlockConnector', payload: { connectorId: 1 } });

  const before = cp.received.length;
  const refresh = await gladys.fake.widgetAction(CHARGER_WIDGET, 'refresh', {}, { settings });
  assert.equal(refresh.success, true, refresh.error);
  assert.ok(refresh.data.message.es);
  assert.ok(cp.received.slice(before).every((r) => r.action === 'TriggerMessage'));

  const unknown = await gladys.fake.widgetAction(CHARGER_WIDGET, 'nope', {}, { settings });
  assert.equal(unknown.success, false);
  cp.disconnect();
  const offline = await gladys.fake.widgetAction(CHARGER_WIDGET, 'refresh', {}, { settings });
  assert.equal(offline.success, false);
  assert.match(offline.error, /not connected/);
});

test('a change nudges the widget, at most once per window, the last change kept', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const gladys = createFakeGladys();
  await gladys.connect();
  const refresher = createWidgetRefresher(gladys, 10000);
  refresher.request();
  assert.deepEqual(gladys.fake.widgetRefreshes, [CHARGER_WIDGET], 'the first one goes at once');
  refresher.request();
  refresher.request();
  assert.equal(gladys.fake.widgetRefreshes.length, 1, 'the burst waits for the window');
  t.mock.timers.tick(10000);
  assert.deepEqual(gladys.fake.widgetRefreshes, [CHARGER_WIDGET, CHARGER_WIDGET]);
  t.mock.timers.tick(30000);
  assert.equal(gladys.fake.widgetRefreshes.length, 2, 'nothing more without a change');
  refresher.stop();
});

test('the integration nudges the widget when a charge point changes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const { gladys, cp, integration } = await setup();
  // Let the nudges of the connection go, and their window end.
  t.mock.timers.tick(10000);
  t.mock.timers.tick(10000);
  const before = gladys.fake.widgetRefreshes.length;
  await cp.call('StatusNotification', {
    connectorId: 1,
    status: 'Preparing',
    errorCode: 'NoError',
  });
  assert.equal(gladys.fake.widgetRefreshes.length, before + 1);
  cp.disconnect();
  t.mock.timers.tick(10000);
  assert.equal(gladys.fake.widgetRefreshes.length, before + 2);
  integration.stop();
});
