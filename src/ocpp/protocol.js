// -----------------------------------------------------------------------------
// OCPP 1.6J message format and value mapping (pure functions).
//
// OCPP-J messages are JSON arrays:
//   CALL        [2, uniqueId, action, payload]
//   CALLRESULT  [3, uniqueId, payload]
//   CALLERROR   [4, uniqueId, errorCode, errorDescription, errorDetails]
// -----------------------------------------------------------------------------

export const MESSAGE_TYPES = {
  CALL: 2,
  CALL_RESULT: 3,
  CALL_ERROR: 4,
};

// Values of the Gladys `charging-station` features. The SDK exports the
// feature categories and types but not these value enums: they mirror
// CHARGING_STATION_CONNECTOR_STATUS and CHARGING_STATION_CHARGING_STATE of
// server/utils/constants.js in the Gladys repository.
export const CONNECTOR_STATUS = {
  AVAILABLE: 0,
  OCCUPIED: 1,
  RESERVED: 2,
  UNAVAILABLE: 3,
  FAULTED: 4,
};

export const CHARGING_STATE = {
  CHARGING: 0,
  EV_CONNECTED: 1,
  PAUSED_BY_VEHICLE: 2,
  PAUSED_BY_CHARGER: 3,
  IDLE: 4,
  DISCHARGING: 5,
};

// OCPP 1.6 ChargePointStatus split across the two Gladys enums, as the Gladys
// constants document it. `plugged`: a cable is connected to a vehicle.
const STATUS_MAP = {
  Available: { connectorStatus: CONNECTOR_STATUS.AVAILABLE, chargingState: null, plugged: false },
  Preparing: {
    connectorStatus: CONNECTOR_STATUS.OCCUPIED,
    chargingState: CHARGING_STATE.EV_CONNECTED,
    plugged: true,
  },
  Charging: {
    connectorStatus: CONNECTOR_STATUS.OCCUPIED,
    chargingState: CHARGING_STATE.CHARGING,
    plugged: true,
  },
  SuspendedEVSE: {
    connectorStatus: CONNECTOR_STATUS.OCCUPIED,
    chargingState: CHARGING_STATE.PAUSED_BY_CHARGER,
    plugged: true,
  },
  SuspendedEV: {
    connectorStatus: CONNECTOR_STATUS.OCCUPIED,
    chargingState: CHARGING_STATE.PAUSED_BY_VEHICLE,
    plugged: true,
  },
  Finishing: {
    connectorStatus: CONNECTOR_STATUS.OCCUPIED,
    chargingState: CHARGING_STATE.IDLE,
    plugged: true,
  },
  Reserved: { connectorStatus: CONNECTOR_STATUS.RESERVED, chargingState: null, plugged: null },
  Unavailable: {
    connectorStatus: CONNECTOR_STATUS.UNAVAILABLE,
    chargingState: null,
    plugged: null,
  },
  Faulted: { connectorStatus: CONNECTOR_STATUS.FAULTED, chargingState: null, plugged: null },
};

/**
 * Map an OCPP 1.6 ChargePointStatus to the Gladys values.
 * @param {string} status - e.g. 'Charging'.
 * @returns {{ connectorStatus: number, chargingState: number | null, plugged: boolean | null } | null}
 *   `null` for an unknown status; `plugged: null` when the status says nothing about the cable.
 */
export function mapStatus(status) {
  return STATUS_MAP[status] ?? null;
}

// OCPP 1.6 CiString of the identity is 1 to 48 characters in practice; leave
// some room for vendor variations but refuse anything unreasonable.
const MAX_IDENTITY_LENGTH = 64;

/**
 * Charge point identity from the WebSocket URL: OCPP-J appends it as the last
 * path segment (`ws://host:port/any/prefix/<identity>`).
 * @param {string} url - Request URL (path and query).
 * @returns {string | null} The identity, or null when missing or invalid.
 */
export function chargePointIdFromPath(url) {
  const path = String(url ?? '').split('?')[0];
  const segment = path.split('/').filter(Boolean).pop();
  if (!segment) {
    return null;
  }
  let id;
  try {
    id = decodeURIComponent(segment);
  } catch {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  if (id.length > MAX_IDENTITY_LENGTH || /[\u0000-\u001f\u007f]/.test(id)) {
    return null;
  }
  return id;
}

/**
 * Parse an OCPP-J message.
 * @param {string} text - Raw WebSocket text.
 * @returns {{ type: number, id: string, action?: string, payload?: object, code?: string, description?: string }}
 * @throws {Error} When the message is not a valid OCPP-J frame.
 */
export function parseMessage(text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON');
  }
  if (!Array.isArray(message) || typeof message[1] !== 'string') {
    throw new Error('Not an OCPP-J message');
  }
  const [type, id] = message;
  if (type === MESSAGE_TYPES.CALL && typeof message[2] === 'string') {
    return { type, id, action: message[2], payload: asObject(message[3]) };
  }
  if (type === MESSAGE_TYPES.CALL_RESULT) {
    return { type, id, payload: asObject(message[2]) };
  }
  if (type === MESSAGE_TYPES.CALL_ERROR) {
    return {
      type,
      id,
      code: String(message[2] ?? 'GenericError'),
      description: String(message[3] ?? ''),
    };
  }
  throw new Error('Unknown OCPP-J message type');
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function buildCall(id, action, payload) {
  return JSON.stringify([MESSAGE_TYPES.CALL, id, action, payload]);
}

export function buildCallResult(id, payload) {
  return JSON.stringify([MESSAGE_TYPES.CALL_RESULT, id, payload]);
}

export function buildCallError(id, code, description = '') {
  return JSON.stringify([MESSAGE_TYPES.CALL_ERROR, id, code, description, {}]);
}

// Measurand names of OCPP 1.6 (§7.31) the integration publishes.
export const MEASURANDS = {
  ENERGY: 'Energy.Active.Import.Register',
  POWER: 'Power.Active.Import',
  CURRENT: 'Current.Import',
  VOLTAGE: 'Voltage',
  SOC: 'SoC',
};

// Conversion to the Gladys units (kWh, kW, A, V, %).
const UNIT_FACTORS = {
  [MEASURANDS.ENERGY]: { Wh: 0.001, kWh: 1 },
  [MEASURANDS.POWER]: { W: 0.001, kW: 1 },
  [MEASURANDS.CURRENT]: { A: 1 },
  [MEASURANDS.VOLTAGE]: { V: 1 },
  [MEASURANDS.SOC]: { Percent: 1 },
};
const DEFAULT_UNITS = {
  [MEASURANDS.ENERGY]: 'Wh',
  [MEASURANDS.POWER]: 'W',
  [MEASURANDS.CURRENT]: 'A',
  [MEASURANDS.VOLTAGE]: 'V',
  [MEASURANDS.SOC]: 'Percent',
};

/**
 * Reduce the samples of ONE measurand to one value: the value without a phase
 * when the charge point sends one, else the phase values combined (power adds
 * up, current takes the most loaded phase, voltage averages the phase-to-
 * neutral readings).
 */
function combine(measurand, samples) {
  const total = samples.find((sample) => !sample.phase);
  if (total) {
    return total.value;
  }
  const values = samples.map((sample) => sample.value);
  if (measurand === MEASURANDS.POWER) {
    return values.reduce((sum, value) => sum + value, 0);
  }
  if (measurand === MEASURANDS.CURRENT) {
    return Math.max(...values);
  }
  if (measurand === MEASURANDS.VOLTAGE) {
    const toNeutral = samples.filter((sample) => !/^L\d-L\d$/.test(sample.phase));
    const used = toNeutral.length > 0 ? toNeutral : samples;
    return used.reduce((sum, sample) => sum + sample.value, 0) / used.length;
  }
  return values[values.length - 1];
}

/**
 * Read the values of a MeterValues / StopTransaction `meterValue` list.
 * @param {Array<{ timestamp?: string, sampledValue?: object[] }>} meterValues
 * @returns {{ energyKwh?: number, powerKw?: number, currentA?: number, voltageV?: number, soc?: number }}
 *   The most recent value of each measurand, in Gladys units.
 */
export function parseMeterValues(meterValues) {
  const result = {};
  const keys = {
    [MEASURANDS.ENERGY]: 'energyKwh',
    [MEASURANDS.POWER]: 'powerKw',
    [MEASURANDS.CURRENT]: 'currentA',
    [MEASURANDS.VOLTAGE]: 'voltageV',
    [MEASURANDS.SOC]: 'soc',
  };
  const ordered = [...(Array.isArray(meterValues) ? meterValues : [])].sort(
    (a, b) => (Date.parse(a?.timestamp) || 0) - (Date.parse(b?.timestamp) || 0),
  );
  for (const meterValue of ordered) {
    const byMeasurand = new Map();
    for (const sampled of meterValue?.sampledValue ?? []) {
      if (sampled?.format === 'SignedData') {
        continue;
      }
      const measurand = sampled?.measurand ?? MEASURANDS.ENERGY;
      const factors = UNIT_FACTORS[measurand];
      if (!factors) {
        continue;
      }
      const factor = factors[sampled.unit ?? DEFAULT_UNITS[measurand]];
      const raw = Number(sampled.value);
      if (factor === undefined || !Number.isFinite(raw)) {
        continue;
      }
      if (!byMeasurand.has(measurand)) {
        byMeasurand.set(measurand, []);
      }
      byMeasurand.get(measurand).push({ value: raw * factor, phase: sampled.phase });
    }
    for (const [measurand, samples] of byMeasurand) {
      result[keys[measurand]] = round(combine(measurand, samples), 3);
    }
  }
  return result;
}

export function round(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
