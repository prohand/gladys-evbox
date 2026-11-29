// -----------------------------------------------------------------------------
// Device type: EVBOX CHARGE POINT CONNECTOR.
//
// One Gladys device per connector of a charge point: a wallbox (Elvi, Livo)
// has one, a BusinessLine two. The device is built from what the charge point
// told about itself (BootNotification) and kept in the store (src/store.js).
//
// External ids: `charger:<identity>-<connector>`, the identity being the one
// the charge point puts in its OCPP URL (usually its serial, e.g. EVB-P1234567).
// They are forever (CLAUDE.md): never derive them from a label.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  DEVICE_FEATURE_UNITS,
  DEVICE_TRANSPORTS,
} from '@gladysassistant/integration-sdk';
import { MAX_CURRENT, MIN_CURRENT } from '../config.js';

export const DEVICE_TYPE = 'charger';

// Feature keys (forever, like the external ids).
export const FEATURES = {
  CONNECTOR_STATUS: 'connector-status',
  CHARGING_STATE: 'charging-state',
  CHARGE_ON: 'charge-on',
  PLUGGED: 'plugged',
  POWER: 'power',
  CURRENT: 'current',
  VOLTAGE: 'voltage',
  ENERGY: 'energy',
  SESSION_ENERGY: 'session-energy',
  TARGET_CURRENT: 'target-current',
  ERROR: 'error',
};

// Central system state key -> feature key.
const STATE_FEATURES = {
  connectorStatus: FEATURES.CONNECTOR_STATUS,
  chargingState: FEATURES.CHARGING_STATE,
  charging: FEATURES.CHARGE_ON,
  plugged: FEATURES.PLUGGED,
  powerKw: FEATURES.POWER,
  currentA: FEATURES.CURRENT,
  voltageV: FEATURES.VOLTAGE,
  energyKwh: FEATURES.ENERGY,
  sessionKwh: FEATURES.SESSION_ENERGY,
  targetCurrent: FEATURES.TARGET_CURRENT,
  errorCode: FEATURES.ERROR,
};

// Device params, refreshed silently on every publication (firmware update...).
export const PARAMS = {
  CHARGE_POINT_ID: 'CHARGE_POINT_ID',
  CONNECTOR_ID: 'CONNECTOR_ID',
  VENDOR: 'VENDOR',
  MODEL: 'MODEL',
  SERIAL_NUMBER: 'SERIAL_NUMBER',
  FIRMWARE_VERSION: 'FIRMWARE_VERSION',
};

/**
 * Stable platform id of a connector. The identity is kept as is, except the
 * characters an external id should not carry (`:` separates its parts).
 */
export function platformId(chargePointId, connectorId) {
  return `${chargePointId.replace(/[^A-Za-z0-9._-]/g, '_')}-${connectorId}`;
}

export function connectorIds(gladys, chargePointId, connectorId) {
  return gladys.externalIds(DEVICE_TYPE, platformId(chargePointId, connectorId));
}

/** Device name shown in the Discovery screen (the user can rename it). */
function deviceName(chargePointId, connectorId, info, connectorCount) {
  const vendor = info.vendor || 'EVBox';
  const label = info.model ? `${vendor} ${info.model}` : vendor;
  const suffix = connectorCount > 1 ? ` #${connectorId}` : '';
  return `${label} (${chargePointId})${suffix}`;
}

function feature(ids, key, name, category, type, extra) {
  return {
    name,
    external_id: ids.feature(key),
    category,
    type,
    read_only: true,
    has_feedback: false,
    keep_history: true,
    ...extra,
  };
}

/**
 * Discovery payload of one connector.
 * @param {object} gladys - SDK client.
 * @param {string} chargePointId - OCPP identity.
 * @param {number} connectorId - Connector number (1...).
 * @param {object} chargePoint - Store record ({ info, connectors }).
 * @param {object} config - Normalized config.
 */
export function buildConnectorDevice(gladys, chargePointId, connectorId, chargePoint, config) {
  const ids = connectorIds(gladys, chargePointId, connectorId);
  const info = chargePoint.info ?? {};
  const connectorCount = Object.keys(chargePoint.connectors ?? {}).length;
  const C = DEVICE_FEATURE_CATEGORIES;
  const T = DEVICE_FEATURE_TYPES;
  const U = DEVICE_FEATURE_UNITS;
  const params = [
    [PARAMS.CHARGE_POINT_ID, chargePointId],
    [PARAMS.CONNECTOR_ID, String(connectorId)],
    [PARAMS.VENDOR, info.vendor],
    [PARAMS.MODEL, info.model],
    [PARAMS.SERIAL_NUMBER, info.serialNumber],
    [PARAMS.FIRMWARE_VERSION, info.firmwareVersion],
  ]
    .filter(([, value]) => value)
    .map(([name, value]) => ({ name, value }));

  // Three phases at 230 V: the most power the configured current can carry.
  const maxPowerKw = Math.ceil((config.max_current * 3 * 230) / 1000);

  return {
    name: deviceName(chargePointId, connectorId, info, connectorCount),
    external_id: ids.device,
    // The charge point pushes its values over OCPP: nothing to poll.
    should_poll: false,
    params,
    features: [
      feature(
        ids,
        FEATURES.CONNECTOR_STATUS,
        'Connector status',
        C.CHARGING_STATION,
        T.CHARGING_STATION.CONNECTOR_STATUS,
        { min: 0, max: 4 },
      ),
      feature(
        ids,
        FEATURES.CHARGING_STATE,
        'Charging state',
        C.CHARGING_STATION,
        T.CHARGING_STATION.CHARGING_STATE,
        { min: 0, max: 5 },
      ),
      feature(
        ids,
        FEATURES.CHARGE_ON,
        'Charging',
        C.ELECTRICAL_VEHICLE_CHARGE,
        T.ELECTRICAL_VEHICLE_CHARGE.CHARGE_ON,
        // Command: remote start / stop. The state follows the transaction the
        // charge point reports, hence the feedback.
        { min: 0, max: 1, read_only: false, has_feedback: true },
      ),
      feature(
        ids,
        FEATURES.PLUGGED,
        'Vehicle plugged',
        C.ELECTRICAL_VEHICLE_CHARGE,
        T.ELECTRICAL_VEHICLE_CHARGE.PLUGGED,
        { min: 0, max: 1 },
      ),
      feature(
        ids,
        FEATURES.POWER,
        'Charging power',
        C.ELECTRICAL_VEHICLE_CHARGE,
        T.ELECTRICAL_VEHICLE_CHARGE.CHARGE_POWER,
        { unit: U.KILOWATT, min: 0, max: maxPowerKw },
      ),
      feature(
        ids,
        FEATURES.CURRENT,
        'Charging current',
        C.ELECTRICAL_VEHICLE_CHARGE,
        T.ELECTRICAL_VEHICLE_CHARGE.CHARGE_CURRENT,
        { unit: U.AMPERE, min: 0, max: MAX_CURRENT },
      ),
      feature(
        ids,
        FEATURES.VOLTAGE,
        'Voltage',
        C.ELECTRICAL_VEHICLE_CHARGE,
        T.ELECTRICAL_VEHICLE_CHARGE.CHARGE_VOLTAGE,
        { unit: U.VOLT, min: 0, max: 500 },
      ),
      feature(
        ids,
        FEATURES.ENERGY,
        'Energy meter',
        C.ELECTRICAL_VEHICLE_CHARGE,
        T.ELECTRICAL_VEHICLE_CHARGE.CHARGE_ENERGY_CONSUMPTION_TOTAL,
        { unit: U.KILOWATT_HOUR, min: 0, max: 10000000 },
      ),
      feature(
        ids,
        FEATURES.SESSION_ENERGY,
        'Session energy',
        C.ELECTRICAL_VEHICLE_CHARGE,
        T.ELECTRICAL_VEHICLE_CHARGE.LAST_CHARGE_ENERGY_CONSUMPTION,
        { unit: U.KILOWATT_HOUR, min: 0, max: 1000 },
      ),
      feature(
        ids,
        FEATURES.TARGET_CURRENT,
        'Charging current limit',
        C.ELECTRICAL_VEHICLE_CHARGE,
        T.ELECTRICAL_VEHICLE_CHARGE.TARGET_CURRENT,
        {
          unit: U.AMPERE,
          min: MIN_CURRENT,
          max: config.max_current,
          step: 1,
          read_only: false,
          has_feedback: true,
        },
      ),
      feature(ids, FEATURES.ERROR, 'Error code', C.TEXT, T.TEXT.TEXT, {
        min: 0,
        max: 0,
        keep_history: false,
      }),
    ],
  };
}

/** Discovery payload of every known connector. */
export function buildDiscoveredDevices(gladys, store, config) {
  return store
    .ids()
    .flatMap((id) =>
      store
        .connectorIds(id)
        .map((connectorId) => buildConnectorDevice(gladys, id, connectorId, store.get(id), config)),
    );
}

/**
 * Charge point and connector behind a device external_id, or null.
 * @returns {{ chargePointId: string, connectorId: number } | null}
 */
export function findConnector(gladys, store, externalId) {
  for (const chargePointId of store.ids()) {
    for (const connectorId of store.connectorIds(chargePointId)) {
      if (connectorIds(gladys, chargePointId, connectorId).device === externalId) {
        return { chargePointId, connectorId };
      }
    }
  }
  return null;
}

/** Feature key of a feature external_id of the device, or null. */
export function featureKey(device, feature) {
  const prefix = `${device.external_id}:`;
  return feature.external_id.startsWith(prefix) ? feature.external_id.slice(prefix.length) : null;
}

/**
 * States to publish for new connector values (see CentralSystem 'state').
 * @returns {Array<{ device_feature_external_id: string, state?: number, text?: string }>}
 */
export function buildStates(gladys, chargePointId, connectorId, partial) {
  const ids = connectorIds(gladys, chargePointId, connectorId);
  const states = [];
  for (const [key, value] of Object.entries(partial)) {
    const featureKeyName = STATE_FEATURES[key];
    if (!featureKeyName || value === undefined || value === null) {
      continue;
    }
    const device_feature_external_id = ids.feature(featureKeyName);
    if (typeof value === 'string') {
      states.push({ device_feature_external_id, text: value });
    } else if (typeof value === 'boolean') {
      states.push({ device_feature_external_id, state: value ? 1 : 0 });
    } else if (Number.isFinite(value)) {
      states.push({ device_feature_external_id, state: value });
    }
  }
  return states;
}

/** Values kept in the store, re-published when a device is (re)created. */
export function storedStates(gladys, store, chargePointId, connectorId) {
  const connector = store.get(chargePointId)?.connectors?.[String(connectorId)] ?? {};
  const partial = { charging: Boolean(connector.transaction) };
  if (connector.targetCurrent !== undefined) {
    partial.targetCurrent = connector.targetCurrent;
  }
  if (connector.lastSessionKwh !== undefined && !connector.transaction) {
    partial.sessionKwh = connector.lastSessionKwh;
  }
  return buildStates(gladys, chargePointId, connectorId, partial);
}

/** publishTransports entries of the connectors of some charge points. */
export function buildTransportEntries(gladys, store, isConnected, chargePointIds = store.ids()) {
  return chargePointIds.flatMap((id) =>
    store.connectorIds(id).map((connectorId) => ({
      external_id: connectorIds(gladys, id, connectorId).device,
      transport: isConnected(id) ? DEVICE_TRANSPORTS.LOCAL : DEVICE_TRANSPORTS.UNREACHABLE,
    })),
  );
}
