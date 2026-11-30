// -----------------------------------------------------------------------------
// Scene triggers and scene actions (manifest `scene_triggers` and
// `scene_actions`).
//
// Triggers: what HAPPENS on a connector (a charge starts or ends, the status
// changes, a vehicle is plugged, a fault, the charge point goes offline). The
// central system emits each transition once; it becomes one
// `publishSceneEvent`. `data` is flat: the `device` key is the filter of the
// trigger cards (a connector device external_id), the other keys are the
// scene variables the manifest declares.
//
// Actions: the commands a scene can send (start, stop, current limit,
// refresh, unlock, restart) plus a status read whose outputs let the scene
// gate on the connector values. A scene action never fires an event itself:
// the events only come from what the charge point reports.
// -----------------------------------------------------------------------------

import { clampCurrent } from './config.js';
import { connectorIds } from './devices/charger.js';
import { EVENTS } from './ocpp/centralSystem.js';
import { connectorSnapshot } from './snapshot.js';

// Keys of the manifest `scene_triggers` (forever, like every key users store).
export const SCENE_TRIGGERS = {
  CHARGING_STARTED: 'charging_started',
  CHARGING_STOPPED: 'charging_stopped',
  STATUS_CHANGED: 'connector_status_changed',
  VEHICLE_PLUGGED: 'vehicle_plugged',
  VEHICLE_UNPLUGGED: 'vehicle_unplugged',
  FAULT: 'charger_fault',
  OFFLINE: 'charge_point_offline',
  ONLINE: 'charge_point_online',
};

// Central system event -> trigger key and the variables it carries.
const EVENT_TRIGGERS = {
  [EVENTS.CHARGING_STARTED]: (d) => [
    SCENE_TRIGGERS.CHARGING_STARTED,
    { id_tag: d.idTag, meter_kwh: d.meterKwh },
  ],
  [EVENTS.CHARGING_STOPPED]: (d) => [
    SCENE_TRIGGERS.CHARGING_STOPPED,
    {
      reason: d.reason,
      id_tag: d.idTag,
      session_kwh: d.sessionKwh,
      meter_kwh: d.meterKwh,
      duration_minutes: d.durationMinutes,
    },
  ],
  [EVENTS.STATUS_CHANGED]: (d) => [
    SCENE_TRIGGERS.STATUS_CHANGED,
    { status: d.status, previous_status: d.previousStatus, error_code: d.errorCode },
  ],
  [EVENTS.VEHICLE_PLUGGED]: (d) => [SCENE_TRIGGERS.VEHICLE_PLUGGED, { status: d.status }],
  [EVENTS.VEHICLE_UNPLUGGED]: (d) => [
    SCENE_TRIGGERS.VEHICLE_UNPLUGGED,
    { session_kwh: d.sessionKwh },
  ],
  [EVENTS.FAULT]: (d) => [
    SCENE_TRIGGERS.FAULT,
    {
      error_code: d.errorCode,
      status: d.status,
      info: d.info,
      vendor_error_code: d.vendorErrorCode,
    },
  ],
};

function baseData(gladys, chargePointId, connectorId) {
  return {
    device: connectorIds(gladys, chargePointId, connectorId).device,
    charge_point: chargePointId,
    connector: connectorId,
  };
}

/**
 * Scene event of a central system 'event', or null for an unknown one.
 * @returns {{ key: string, data: Record<string, string | number | boolean | null> } | null}
 */
export function buildSceneEvent(gladys, name, chargePointId, connectorId, details = {}) {
  const build = EVENT_TRIGGERS[name];
  if (!build) {
    return null;
  }
  const [key, variables] = build(details);
  const data = { ...baseData(gladys, chargePointId, connectorId) };
  for (const [variable, value] of Object.entries(variables)) {
    data[variable] = value ?? null;
  }
  return { key, data };
}

/**
 * Offline / online events of a charge point: one per connector, so the
 * `device` filter works the same as for the other triggers.
 */
export function buildConnectionEvents(gladys, store, chargePointId, connected) {
  const key = connected ? SCENE_TRIGGERS.ONLINE : SCENE_TRIGGERS.OFFLINE;
  return store
    .connectorIds(chargePointId)
    .map((connectorId) => ({ key, data: baseData(gladys, chargePointId, connectorId) }));
}

/**
 * Handlers of the manifest `scene_actions`, keyed like them.
 * @param {object} context
 * @param {import('./ocpp/centralSystem.js').CentralSystem} context.central
 * @param {import('./store.js').ChargePointStore} context.store
 * @param {import('./snapshot.js').LiveValues} context.live
 * @param {() => object} context.getConfig - Current normalized config.
 * @param {(externalId: string) => { chargePointId: string, connectorId: number }} context.resolveDevice
 * @param {number} context.timeoutMs - Deadline of one OCPP call.
 * @returns {Record<string, (fields: Record<string, unknown>) => Promise<object>>}
 */
export function createSceneActions({ central, store, live, getConfig, resolveDevice, timeoutMs }) {
  const snapshot = (chargePointId, connectorId) =>
    connectorSnapshot({ store, central, live }, chargePointId, connectorId);

  return {
    async start_charging(fields) {
      const { chargePointId, connectorId } = resolveDevice(fields.device);
      let currentLimit = null;
      if (fields.current !== undefined && fields.current !== null && fields.current !== '') {
        currentLimit = clampCurrent(fields.current, getConfig());
        await central.setMaxCurrent(chargePointId, connectorId, currentLimit, timeoutMs);
      }
      const alreadyCharging = snapshot(chargePointId, connectorId).charging;
      await central.startCharging(chargePointId, connectorId, timeoutMs);
      return { already_charging: alreadyCharging, current_limit: currentLimit };
    },

    async stop_charging(fields) {
      const { chargePointId, connectorId } = resolveDevice(fields.device);
      const { charging, sessionKwh } = snapshot(chargePointId, connectorId);
      await central.stopCharging(chargePointId, connectorId, timeoutMs);
      return { was_charging: charging, session_kwh: charging ? sessionKwh : null };
    },

    async set_current_limit(fields) {
      const { chargePointId, connectorId } = resolveDevice(fields.device);
      const amps = clampCurrent(fields.current, getConfig());
      await central.setMaxCurrent(chargePointId, connectorId, amps, timeoutMs);
      return { current_limit: amps };
    },

    async get_charger_status(fields) {
      const { chargePointId, connectorId } = resolveDevice(fields.device);
      const values = snapshot(chargePointId, connectorId);
      return {
        connected: values.connected,
        status: values.status,
        charging: values.charging,
        plugged: values.plugged,
        power_kw: values.powerKw,
        session_kwh: values.sessionKwh,
        energy_kwh: values.energyKwh,
        current_limit: values.currentLimit,
        error_code: values.errorCode,
      };
    },

    // Offline is an answer, not a failure: the scene can gate on `connected`.
    async refresh_charger(fields) {
      const { chargePointId } = resolveDevice(fields.device);
      if (!central.isConnected(chargePointId)) {
        return { connected: false };
      }
      await central.refresh(chargePointId, timeoutMs / 4);
      return { connected: true };
    },

    async unlock_connector(fields) {
      const { chargePointId, connectorId } = resolveDevice(fields.device);
      const status = await central.unlock(chargePointId, connectorId, timeoutMs);
      return { unlocked: status === 'Unlocked', status };
    },

    async reset_charger(fields) {
      const { chargePointId } = resolveDevice(fields.device);
      const type = fields.type === 'hard' ? 'Hard' : 'Soft';
      await central.reset(chargePointId, type, timeoutMs);
      return { type: type.toLowerCase() };
    },
  };
}
