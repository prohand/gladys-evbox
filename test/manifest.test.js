// -----------------------------------------------------------------------------
// Consistency checks between `gladys-assistant-integration.json` and the code.
// The manifest is validated by the store indexer, but nothing there can know
// which handlers the code actually registers — these tests keep both in sync.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { DEFAULT_CONFIG } from '../src/config.js';
import { createIntegration } from '../src/integration.js';
import { ChargePointStore } from '../src/store.js';
import { OCPP_PORT } from '../src/ocpp/gateway.js';
import { GATEWAY_CONTROL_PORT, GATEWAY_HOST } from '../src/ocpp/link.js';
import { SCENE_TRIGGERS, createSceneActions } from '../src/scenes.js';
import { CHARGER_WIDGET } from '../src/widgets.js';
import { createStubLink } from './helpers.js';

const manifest = JSON.parse(
  await readFile(new URL('../gladys-assistant-integration.json', import.meta.url), 'utf8'),
);
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

// Every list of form fields the manifest can declare (same field grammar).
const allFields = [
  ...(manifest.config_schema ?? []),
  ...[
    ...(manifest.actions ?? []),
    ...(manifest.scene_triggers ?? []),
    ...(manifest.scene_actions ?? []),
  ].flatMap((item) => item.fields ?? []),
  ...(manifest.widgets ?? []).flatMap((widget) => widget.settings ?? []),
];

const LANGUAGES = ['en', 'fr', 'de', 'es'];
const CATEGORIES_MIN_GLADYS_VERSION = [4, 86, 0];
// Manifest fields older Gladys releases reject as unknown.
const CAPABILITY_FIELDS = ['scene_triggers', 'scene_actions', 'widgets'];
const CAPABILITY_MIN_GLADYS_VERSION = [5, 1, 0];

const keysOf = (list) => (list ?? []).map((entry) => entry.key);

// Minimum version of the manifest `gladys_version` range, e.g. [5, 1, 0].
function minGladysVersion() {
  const match = manifest.gladys_version.match(/>=\s*(\d+)\.(\d+)\.(\d+)/);
  assert.ok(match, 'gladys_version must declare a minimum version');
  return match.slice(1).map(Number);
}

function isAtLeast(version, required) {
  for (let i = 0; i < required.length; i += 1) {
    if (version[i] !== required[i]) {
      return version[i] > required[i];
    }
  }
  return true;
}

test('every manifest action has a registered handler', async () => {
  const gladys = createFakeGladys();
  createIntegration(gladys, { link: createStubLink(), store: new ChargePointStore(null) });
  for (const action of manifest.actions) {
    // An unregistered action is acked "not implemented" by the SDK; a
    // registered one fails on the unknown device instead.
    const ack = await gladys.fake.action(action.key, { device: 'unknown' });
    assert.equal(ack.success, false);
    assert.doesNotMatch(String(ack.error), /not implemented/i, `"${action.key}" has no handler`);
  }
});

test('scene triggers, scene actions and widgets are declared, on Gladys >= 5.1.0', () => {
  for (const field of CAPABILITY_FIELDS) {
    assert.ok(manifest[field]?.length > 0, `${field} must not be empty`);
  }
  assert.ok(
    isAtLeast(minGladysVersion(), CAPABILITY_MIN_GLADYS_VERSION),
    `scene_triggers, scene_actions and widgets require gladys_version >= 5.1.0`,
  );
});

test('every scene trigger the code fires is declared in scene_triggers, and vice versa', () => {
  // An undeclared key is a 404 on publishSceneEvent; a declared key nobody
  // fires is a dead card in the scene editor.
  const fired = Object.values(SCENE_TRIGGERS).sort();
  assert.deepEqual(keysOf(manifest.scene_triggers).sort(), fired);
  for (const trigger of manifest.scene_triggers) {
    assert.ok(trigger.fields.length > 0, `${trigger.key}: fields filter the trigger`);
    assert.ok(trigger.variables.length > 0, `${trigger.key}: variables feed the scene`);
    // `device` filters, it is never a required field of a trigger card.
    assert.equal(trigger.fields[0].key, 'device');
    assert.notEqual(trigger.fields[0].required, true);
  }
});

test('every scene_actions key has a handler, and vice versa', async () => {
  const handlers = Object.keys(createSceneActions({})).sort();
  assert.deepEqual(keysOf(manifest.scene_actions).sort(), handlers);
  const gladys = createFakeGladys();
  createIntegration(gladys, { link: createStubLink(), store: new ChargePointStore(null) });
  for (const action of manifest.scene_actions) {
    assert.ok(action.outputs.length > 0, `${action.key}: outputs feed the scene`);
    assert.ok(action.timeout_seconds >= 5 && action.timeout_seconds <= 120);
    const ack = await gladys.fake.sceneAction(action.key, { device: 'unknown' });
    assert.doesNotMatch(String(ack.error), /not implemented/i, `"${action.key}" has no handler`);
  }
});

test('every widgets key has an onWidgetGet handler, and vice versa', async () => {
  assert.deepEqual(keysOf(manifest.widgets), [CHARGER_WIDGET]);
  const gladys = createFakeGladys();
  createIntegration(gladys, { link: createStubLink(), store: new ChargePointStore(null) });
  const ack = await gladys.fake.widgetGet(CHARGER_WIDGET, { settings: {} });
  assert.equal(ack.success, true, ack.error);
  assert.ok(Array.isArray(ack.data.content.components));
});

test('transports: local only (OCPP on the home network), no country restriction', () => {
  // The charge point talks to Gladys on the LAN: no cloud, hence no
  // GLADYS_PREFER_LOCAL choice to read; EVBox charge points sell worldwide.
  assert.deepEqual(manifest.transports, ['local']);
  assert.equal(manifest.countries, undefined);
});

test('declaring catalog categories requires Gladys >= 4.86.0', () => {
  assert.ok(manifest.categories.length >= 1 && manifest.categories.length <= 3);
  assert.ok(
    isAtLeast(minGladysVersion(), CATEGORIES_MIN_GLADYS_VERSION),
    `categories requires gladys_version >= 4.86.0, got "${manifest.gladys_version}"`,
  );
});

test('config_schema defaults stay consistent with DEFAULT_CONFIG', () => {
  for (const field of manifest.config_schema) {
    if (field.type === 'section') {
      continue;
    }
    assert.ok(field.key in DEFAULT_CONFIG, `DEFAULT_CONFIG misses "${field.key}"`);
    if (field.default !== undefined) {
      assert.equal(
        DEFAULT_CONFIG[field.key],
        field.default,
        `DEFAULT_CONFIG.${field.key} must match the manifest default`,
      );
    }
  }
});

test('section fields are purely presentational', () => {
  const sections = manifest.config_schema.filter((f) => f.type === 'section');
  assert.ok(sections.length > 0, 'the setup guidance is a section block');
  for (const section of sections) {
    assert.equal(section.required, undefined, `section "${section.key}" must not be required`);
    assert.equal(section.default, undefined, `section "${section.key}" must not have a default`);
    assert.equal(section.placeholder, undefined, `section "${section.key}" has a placeholder`);
    assert.ok(section.label?.en, `section "${section.key}" needs an English label`);
    assert.ok(!(section.key in DEFAULT_CONFIG), `section "${section.key}" stores no value`);
    for (const link of section.links ?? []) {
      assert.match(link.url, /^https:\/\//, 'section links must be https');
    }
  }
});

test('the {{port:...}} placeholders reference a declared port name', () => {
  const portNames = (manifest.containers ?? []).flatMap((c) => c.ports ?? []).map((p) => p.name);
  const texts = manifest.config_schema
    .filter((f) => f.type === 'section')
    .flatMap((f) => [...Object.values(f.label), ...Object.values(f.description ?? {})]);
  const used = texts.flatMap((text) => [...text.matchAll(/\{\{port:([a-z0-9_]+)\}\}/g)]);
  assert.ok(used.length > 0, 'the setup guidance spells out the OCPP address');
  for (const [, name] of used) {
    assert.ok(portNames.includes(name), `{{port:${name}}} references no declared port`);
  }
});

test('the ocpp sub-container runs the gateway of this very image', () => {
  const gateway = manifest.containers.find((c) => c.name === GATEWAY_HOST);
  assert.ok(gateway, `the link reaches the sub-container by its name "${GATEWAY_HOST}"`);
  // Same image and tag as the integration: the Release workflow moves both.
  assert.equal(gateway.docker_image, manifest.docker_image);
  assert.deepEqual(gateway.command, ['node', 'src/ocpp/gateway.js']);
  const ports = gateway.ports.map((p) => p.container_port);
  assert.deepEqual(ports, [OCPP_PORT], 'only the OCPP endpoint is published');
  assert.ok(!ports.includes(GATEWAY_CONTROL_PORT), 'the control port stays private');
  assert.equal(gateway.ports[0].browsable, false, 'a WebSocket endpoint opens no web UI');
});

test('dynamic selects declare a source and no static options', () => {
  const dynamicSelects = allFields.filter((f) => f.source !== undefined);
  assert.ok(dynamicSelects.length > 0);
  for (const field of dynamicSelects) {
    assert.equal(field.source, 'devices');
    assert.equal(field.options, undefined, `field "${field.key}": source and options together`);
  }
});

test('the manifest version is the package version, and the image is tagged with it', () => {
  assert.equal(manifest.version, pkg.version, 'manifest version must match package.json');
  assert.ok(
    manifest.docker_image.endsWith(`:${manifest.version}`),
    `docker_image must be tagged :${manifest.version}, got "${manifest.docker_image}"`,
  );
});

test('the catalog description holds 10 to 100 characters in en, fr, de and es', () => {
  for (const lang of ['en', 'fr', 'de', 'es']) {
    const text = manifest.description[lang];
    assert.ok(text, `description.${lang} is missing`);
    assert.ok(
      text.length >= 10 && text.length <= 100,
      `description.${lang} has ${text.length} characters (10 to 100 allowed)`,
    );
  }
});

test('every user-facing text is a multi-language object in en, fr, de and es', () => {
  const declarations = [
    ...manifest.actions,
    ...manifest.scene_triggers,
    ...manifest.scene_actions,
    ...manifest.widgets,
  ];
  const texts = [
    manifest.description,
    ...allFields.flatMap((f) => [f.label, f.description, f.placeholder]),
    ...declarations.flatMap((d) => [d.label, d.description]),
    ...manifest.scene_triggers.flatMap((t) => t.variables.map((v) => v.label)),
    ...manifest.scene_actions.flatMap((a) => a.outputs.map((o) => o.label)),
    ...allFields.flatMap((f) => (f.options ?? []).map((o) => o.label)),
    ...manifest.containers.flatMap((c) => c.ports.map((p) => p.label)),
    ...manifest.config_schema.flatMap((f) => (f.links ?? []).map((l) => l.label)),
  ].filter((text) => text !== undefined);
  assert.ok(texts.length > 100);
  for (const text of texts) {
    assert.equal(typeof text, 'object', `plain string: ${JSON.stringify(text)}`);
    for (const lang of LANGUAGES) {
      assert.ok(text[lang], `missing ${lang}: ${JSON.stringify(text)}`);
    }
  }
});
