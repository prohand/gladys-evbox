import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, DEFAULT_CONFIG } from '../src/config.js';

test('normalizeConfig returns the defaults when called with no argument', () => {
  assert.deepEqual(normalizeConfig(), {
    max_current: DEFAULT_CONFIG.max_current,
    meter_interval: DEFAULT_CONFIG.meter_interval,
    id_tag: DEFAULT_CONFIG.id_tag,
    charge_point_ids: [],
  });
});

test('normalizeConfig coerces numeric strings coming from a form', () => {
  const config = normalizeConfig({ max_current: '16', meter_interval: '30' });
  assert.equal(config.max_current, 16);
  assert.equal(config.meter_interval, 30);
});

test('normalizeConfig keeps the current and the interval within their bounds', () => {
  assert.equal(normalizeConfig({ max_current: 2 }).max_current, 6);
  assert.equal(normalizeConfig({ max_current: 500 }).max_current, 80);
  assert.equal(normalizeConfig({ meter_interval: -5 }).meter_interval, 0);
  assert.equal(normalizeConfig({ max_current: 'abc' }).max_current, DEFAULT_CONFIG.max_current);
  assert.equal(normalizeConfig({ max_current: '' }).max_current, DEFAULT_CONFIG.max_current);
});

test('normalizeConfig falls back to the default badge and caps it at 20 characters', () => {
  assert.equal(normalizeConfig({ id_tag: '  ' }).id_tag, 'gladys');
  assert.equal(normalizeConfig({ id_tag: 'x'.repeat(30) }).id_tag.length, 20);
});

test('normalizeConfig splits the allowed charge point identities', () => {
  const config = normalizeConfig({ charge_point_ids: ' EVB-P1, EVB-P2;EVB-P3  EVB-P4 ,' });
  assert.deepEqual(config.charge_point_ids, ['EVB-P1', 'EVB-P2', 'EVB-P3', 'EVB-P4']);
});
