import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHARGING_STATE,
  CONNECTOR_STATUS,
  MESSAGE_TYPES,
  buildCall,
  buildCallError,
  buildCallResult,
  chargePointIdFromPath,
  mapStatus,
  parseMessage,
  parseMeterValues,
} from '../src/ocpp/protocol.js';

test('the charge point identity is the last segment of the URL', () => {
  assert.equal(chargePointIdFromPath('/EVB-P1234567'), 'EVB-P1234567');
  assert.equal(chargePointIdFromPath('/ocpp/16/EVB-P1234567/'), 'EVB-P1234567');
  assert.equal(chargePointIdFromPath('/EVB%20P1?token=x'), 'EVB P1');
  assert.equal(chargePointIdFromPath('/'), null);
  assert.equal(chargePointIdFromPath(''), null);
  assert.equal(chargePointIdFromPath('/%E0%A4%A'), null, 'malformed escape');
  assert.equal(chargePointIdFromPath(`/${'x'.repeat(65)}`), null, 'too long');
  assert.equal(chargePointIdFromPath('/a%0Ab'), null, 'control character');
});

test('OCPP-J frames are parsed and built', () => {
  assert.deepEqual(parseMessage('[2,"1","Heartbeat",{}]'), {
    type: MESSAGE_TYPES.CALL,
    id: '1',
    action: 'Heartbeat',
    payload: {},
  });
  assert.deepEqual(parseMessage('[3,"1",{"status":"Accepted"}]'), {
    type: MESSAGE_TYPES.CALL_RESULT,
    id: '1',
    payload: { status: 'Accepted' },
  });
  assert.deepEqual(parseMessage('[4,"1","NotSupported","nope",{}]'), {
    type: MESSAGE_TYPES.CALL_ERROR,
    id: '1',
    code: 'NotSupported',
    description: 'nope',
  });
  assert.throws(() => parseMessage('not json'), /Invalid JSON/);
  assert.throws(() => parseMessage('{"a":1}'), /Not an OCPP-J message/);
  assert.throws(() => parseMessage('[9,"1"]'), /Unknown/);

  assert.equal(buildCall('a', 'Reset', { type: 'Soft' }), '[2,"a","Reset",{"type":"Soft"}]');
  assert.equal(buildCallResult('a', {}), '[3,"a",{}]');
  assert.equal(buildCallError('a', 'NotImplemented', 'x'), '[4,"a","NotImplemented","x",{}]');
});

test('the OCPP 1.6 statuses split into connector status and charging state', () => {
  assert.deepEqual(mapStatus('Available'), {
    connectorStatus: CONNECTOR_STATUS.AVAILABLE,
    chargingState: null,
    plugged: false,
  });
  assert.deepEqual(mapStatus('Charging'), {
    connectorStatus: CONNECTOR_STATUS.OCCUPIED,
    chargingState: CHARGING_STATE.CHARGING,
    plugged: true,
  });
  assert.equal(mapStatus('SuspendedEV').chargingState, CHARGING_STATE.PAUSED_BY_VEHICLE);
  assert.equal(mapStatus('SuspendedEVSE').chargingState, CHARGING_STATE.PAUSED_BY_CHARGER);
  assert.equal(mapStatus('Finishing').chargingState, CHARGING_STATE.IDLE);
  assert.equal(mapStatus('Faulted').connectorStatus, CONNECTOR_STATUS.FAULTED);
  assert.equal(mapStatus('Faulted').plugged, null, 'says nothing about the cable');
  assert.equal(mapStatus('Bogus'), null);
});

test('meter values convert to kWh, kW, A and V', () => {
  const values = parseMeterValues([
    {
      timestamp: '2026-11-29T10:00:00Z',
      sampledValue: [
        { value: '1234567' }, // Energy.Active.Import.Register in Wh by default
        { value: '7.4', measurand: 'Power.Active.Import', unit: 'kW' },
        { value: '32.1', measurand: 'Current.Import', unit: 'A' },
        { value: '231', measurand: 'Voltage', unit: 'V' },
        { value: '80', measurand: 'SoC', unit: 'Percent', location: 'EV' },
        { value: '5', measurand: 'Temperature', unit: 'Celsius' },
      ],
    },
  ]);
  assert.deepEqual(values, {
    energyKwh: 1234.567,
    powerKw: 7.4,
    currentA: 32.1,
    voltageV: 231,
    soc: 80,
  });
});

test('per-phase meter values combine into one value per measurand', () => {
  const values = parseMeterValues([
    {
      timestamp: '2026-11-29T10:00:00Z',
      sampledValue: [
        { value: '3680', measurand: 'Power.Active.Import', phase: 'L1', unit: 'W' },
        { value: '3700', measurand: 'Power.Active.Import', phase: 'L2', unit: 'W' },
        { value: '3620', measurand: 'Power.Active.Import', phase: 'L3', unit: 'W' },
        { value: '15.8', measurand: 'Current.Import', phase: 'L1' },
        { value: '16.1', measurand: 'Current.Import', phase: 'L2' },
        { value: '15.9', measurand: 'Current.Import', phase: 'L3' },
        { value: '230', measurand: 'Voltage', phase: 'L1-N' },
        { value: '232', measurand: 'Voltage', phase: 'L2-N' },
        { value: '234', measurand: 'Voltage', phase: 'L3-N' },
        { value: '400', measurand: 'Voltage', phase: 'L1-L2' },
      ],
    },
  ]);
  assert.equal(values.powerKw, 11, 'power adds up');
  assert.equal(values.currentA, 16.1, 'current is the most loaded phase');
  assert.equal(values.voltageV, 232, 'voltage averages the phase-to-neutral values');
});

test('meter values keep the most recent sample and skip what they cannot read', () => {
  const values = parseMeterValues([
    { timestamp: '2026-11-29T10:01:00Z', sampledValue: [{ value: '2000' }] },
    { timestamp: '2026-11-29T10:00:00Z', sampledValue: [{ value: '1000' }] },
    {
      timestamp: '2026-11-29T10:02:00Z',
      sampledValue: [
        { value: 'abc' },
        { value: '1', unit: 'varh' },
        { value: 'signed', format: 'SignedData' },
      ],
    },
  ]);
  assert.deepEqual(values, { energyKwh: 2 });
  assert.deepEqual(parseMeterValues(undefined), {});
});
