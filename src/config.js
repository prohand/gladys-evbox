// -----------------------------------------------------------------------------
// Integration configuration.
//
// The configuration is filled in by the user in Gladys, from the `config_schema`
// declared in `gladys-assistant-integration.json`. The SDK fetches it for you
// (`gladys.getConfig()`) and notifies you of every change through
// `gladys.onConfigUpdated()`.
//
// This module only provides defaults and normalizes the received object, so the
// rest of the code never has to deal with `undefined` or form strings.
// -----------------------------------------------------------------------------

// Bounds of the charging current limit, in amperes. IEC 61851 does not let a
// charge point offer less than 6 A; 32 A is the most a single-phase or
// three-phase EVBox wallbox delivers, the manifest allows up to 80 A.
export const MIN_CURRENT = 6;
export const MAX_CURRENT = 80;

// Defaults: they MUST stay consistent with the `default` values declared in the
// `config_schema` of the manifest (test/manifest.test.js checks it).
export const DEFAULT_CONFIG = {
  // Highest value offered by the "charging current limit" feature.
  max_current: 32,
  // Seconds between two MeterValues the charge point is asked to send while
  // charging (MeterValueSampleInterval). 0 keeps the charge point's setting.
  meter_interval: 60,
  // idTag sent with a remote start: it shows in the charge point history.
  id_tag: 'gladys',
  // Comma-separated charge point identities allowed to connect; empty = any.
  charge_point_ids: '',
};

function toNumber(value, fallback, min, max) {
  const number = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, number));
}

/**
 * Merge the user config with the defaults.
 * @param {Record<string, unknown>} raw config returned by the SDK
 * @returns {{ max_current: number, meter_interval: number, id_tag: string, charge_point_ids: string[] }}
 */
export function normalizeConfig(raw = {}) {
  const idTag = String(raw.id_tag ?? '').trim();
  return {
    max_current: Math.round(
      toNumber(raw.max_current, DEFAULT_CONFIG.max_current, MIN_CURRENT, MAX_CURRENT),
    ),
    meter_interval: Math.round(
      toNumber(raw.meter_interval, DEFAULT_CONFIG.meter_interval, 0, 3600),
    ),
    // OCPP 1.6 idTag: CiString20.
    id_tag: (idTag || DEFAULT_CONFIG.id_tag).slice(0, 20),
    charge_point_ids: String(raw.charge_point_ids ?? DEFAULT_CONFIG.charge_point_ids)
      .split(/[,;\s]+/)
      .map((id) => id.trim())
      .filter(Boolean),
  };
}

/**
 * A requested charging current within MIN_CURRENT and the configured maximum.
 * @throws {Error} When the value is not a number.
 */
export function clampCurrent(value, config) {
  const amps = Math.min(config.max_current, Math.max(MIN_CURRENT, Number(value)));
  if (value === '' || value === null || value === undefined || !Number.isFinite(amps)) {
    throw new Error(`Invalid current: ${value}`);
  }
  return amps;
}
