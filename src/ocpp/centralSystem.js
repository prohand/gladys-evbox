// -----------------------------------------------------------------------------
// OCPP 1.6J central system: answers the charge points and sends them commands.
//
// Transport-agnostic: it receives frames through handleConnect /
// handleMessage / handleDisconnect and writes through `transport.send(id,
// text)` — the gateway link in production, a stub in the tests.
//
// Events:
//   'chargePointsChanged' ()                      a charge point or connector appeared, or its info changed
//   'connection'          (id, connected)
//   'state'               (id, connectorId, partial) new values of a connector, keys:
//        connectorStatus, chargingState, plugged, errorCode, charging,
//        energyKwh, powerKw, currentA, voltageV, sessionKwh, targetCurrent
//   'event'               (name, id, connectorId, details) something HAPPENED on a
//        connector, one per transition (see EVENTS): the scene triggers.
// -----------------------------------------------------------------------------

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createLogger } from '@gladysassistant/integration-sdk';
import {
  MEASURANDS,
  MESSAGE_TYPES,
  buildCall,
  buildCallError,
  buildCallResult,
  mapStatus,
  parseMessage,
  parseMeterValues,
  round,
} from './protocol.js';

export const HEARTBEAT_INTERVAL_SECONDS = 300;
export const DEFAULT_CALL_TIMEOUT_MS = 20000;
// Measurands asked to the charge point at boot (MeterValuesSampledData).
export const SAMPLED_MEASURANDS = [
  MEASURANDS.ENERGY,
  MEASURANDS.POWER,
  MEASURANDS.CURRENT,
  MEASURANDS.VOLTAGE,
];
// Ids of the charging profiles the integration installs (one per connector
// and purpose, so a new limit replaces the previous one).
const TX_DEFAULT_PROFILE_ID_BASE = 1000;
// OCPP 1.6 StopTransaction: "reason" absent means Local.
const DEFAULT_STOP_REASON = 'Local';

// Names of the 'event' emissions. A value (power, status) is a state; these
// are transitions, emitted once each, never on a repeated report.
export const EVENTS = {
  CHARGING_STARTED: 'chargingStarted',
  CHARGING_STOPPED: 'chargingStopped',
  STATUS_CHANGED: 'statusChanged',
  VEHICLE_PLUGGED: 'vehiclePlugged',
  VEHICLE_UNPLUGGED: 'vehicleUnplugged',
  FAULT: 'fault',
};
const TX_PROFILE_ID_BASE = 2000;

export class OcppError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export class CentralSystem extends EventEmitter {
  /**
   * @param {object} options
   * @param {{ send(id: string, text: string): boolean, close(id: string): boolean }} options.transport
   * @param {import('../store.js').ChargePointStore} options.store
   * @param {() => object} options.getConfig - Current normalized config.
   * @param {number} [options.refreshDelayMs] - Delay before asking a charge
   *   point that reconnected without booting for its status; null disables it.
   */
  constructor({
    transport,
    store,
    getConfig,
    logger = createLogger({ name: 'ocpp' }),
    now = () => new Date(),
    refreshDelayMs = 5000,
  }) {
    super();
    this.transport = transport;
    this.store = store;
    this.getConfig = getConfig;
    this.logger = logger;
    this.now = now;
    this.refreshDelayMs = refreshDelayMs;
    this.connected = new Set();
    this.pending = new Map(); // uniqueId -> { id, resolve, reject, timer }
    this.refreshTimers = new Map();
  }

  isConnected(id) {
    return this.connected.has(id);
  }

  isAllowed(id) {
    const allowed = this.getConfig().charge_point_ids;
    return allowed.length === 0 || allowed.includes(id);
  }

  // --- Sessions ---------------------------------------------------------------

  handleConnect(id) {
    if (!this.isAllowed(id)) {
      this.logger.warn(`Charge point "${id}" refused: not in the allowed identities`);
      this.transport.close(id);
      return;
    }
    this.connected.add(id);
    const isNew = !this.store.get(id);
    this.store.ensure(id);
    if (isNew) {
      this.store.save();
    }
    this.emit('connection', id, true);
    // A charge point that comes back after a network drop does not boot
    // again: ask it for its status so Gladys is up to date.
    if (this.refreshDelayMs !== null) {
      clearTimeout(this.refreshTimers.get(id));
      const timer = setTimeout(() => {
        this.refreshTimers.delete(id);
        this.refresh(id).catch(() => {});
      }, this.refreshDelayMs);
      timer.unref?.();
      this.refreshTimers.set(id, timer);
    }
  }

  handleDisconnect(id) {
    clearTimeout(this.refreshTimers.get(id));
    this.refreshTimers.delete(id);
    for (const [uniqueId, call] of this.pending) {
      if (call.id === id) {
        this.settle(uniqueId, new OcppError('Disconnected', `Charge point "${id}" disconnected`));
      }
    }
    if (this.connected.delete(id)) {
      this.emit('connection', id, false);
    }
  }

  /** The link to the gateway dropped: every session is gone with it. */
  handleLinkDown() {
    for (const id of [...this.connected]) {
      this.handleDisconnect(id);
    }
  }

  stop() {
    this.handleLinkDown();
  }

  async handleMessage(id, text) {
    if (!this.connected.has(id)) {
      // A message from a refused charge point, or one that raced its session.
      return;
    }
    let message;
    try {
      message = parseMessage(text);
    } catch (err) {
      this.logger.warn(`Invalid frame from "${id}": ${err.message}`);
      return;
    }
    if (message.type === MESSAGE_TYPES.CALL) {
      let reply;
      try {
        const payload = await this.handleCall(id, message.action, message.payload);
        reply = buildCallResult(message.id, payload);
      } catch (err) {
        const code = err instanceof OcppError ? err.code : 'InternalError';
        if (!(err instanceof OcppError)) {
          this.logger.error(`${message.action} from "${id}" failed`, err);
        }
        reply = buildCallError(message.id, code, err.message);
      }
      this.transport.send(id, reply);
      return;
    }
    const call = this.pending.get(message.id);
    if (!call || call.id !== id) {
      return;
    }
    if (message.type === MESSAGE_TYPES.CALL_RESULT) {
      this.settle(message.id, null, message.payload);
    } else {
      this.settle(
        message.id,
        new OcppError(
          message.code,
          message.description || `${call.action} failed: ${message.code}`,
        ),
      );
    }
  }

  settle(uniqueId, error, payload) {
    const call = this.pending.get(uniqueId);
    if (!call) {
      return;
    }
    this.pending.delete(uniqueId);
    clearTimeout(call.timer);
    if (error) {
      call.reject(error);
    } else {
      call.resolve(payload);
    }
  }

  // --- Requests from the charge points -----------------------------------------

  async handleCall(id, action, payload) {
    switch (action) {
      case 'BootNotification':
        return this.onBootNotification(id, payload);
      case 'Heartbeat':
        return { currentTime: this.now().toISOString() };
      case 'StatusNotification':
        return this.onStatusNotification(id, payload);
      case 'MeterValues':
        return this.onMeterValues(id, payload);
      case 'StartTransaction':
        return this.onStartTransaction(id, payload);
      case 'StopTransaction':
        return this.onStopTransaction(id, payload);
      case 'Authorize':
        return { idTagInfo: { status: 'Accepted' } };
      case 'DataTransfer':
        return { status: 'UnknownVendorId' };
      case 'DiagnosticsStatusNotification':
      case 'FirmwareStatusNotification':
      case 'SecurityEventNotification':
      case 'LogStatusNotification':
      case 'SignedFirmwareStatusNotification':
        return {};
      default:
        throw new OcppError('NotImplemented', `${action} is not supported`);
    }
  }

  onBootNotification(id, payload) {
    const chargePoint = this.store.ensure(id);
    chargePoint.info = {
      vendor: str(payload.chargePointVendor),
      model: str(payload.chargePointModel),
      serialNumber: str(payload.chargePointSerialNumber ?? payload.chargeBoxSerialNumber),
      firmwareVersion: str(payload.firmwareVersion),
    };
    // Every charge point has a connector 1; the others show up in their
    // StatusNotification.
    if (this.store.connectorIds(id).length === 0) {
      this.store.ensureConnector(id, 1);
    }
    this.store.save();
    this.logger.info(
      `BootNotification from "${id}": ${chargePoint.info.vendor} ${chargePoint.info.model}`,
    );
    this.emit('chargePointsChanged');
    clearTimeout(this.refreshTimers.get(id));
    this.refreshTimers.delete(id);
    // Configure the charge point once the boot is accepted (after this reply).
    setImmediate(() => this.configure(id).catch(() => {}));
    return {
      status: 'Accepted',
      currentTime: this.now().toISOString(),
      interval: HEARTBEAT_INTERVAL_SECONDS,
    };
  }

  onStatusNotification(id, payload) {
    const connectorId = Number(payload.connectorId);
    if (!Number.isInteger(connectorId) || connectorId < 1) {
      // Connector 0 is the charge point as a whole: its connectors report too.
      return {};
    }
    const isNew = !this.store.get(id)?.connectors?.[String(connectorId)];
    const connector = this.store.ensureConnector(id, connectorId);
    const status = str(payload.status);
    const errorCode = str(payload.errorCode) || 'NoError';
    const mapped = mapStatus(status);
    const events = this.statusTransitions(connector, status, errorCode, mapped, payload);
    const changed = connector.status !== status || events.length > 0;
    connector.status = status;
    if (isNew || changed) {
      this.store.save();
    }
    if (isNew) {
      this.emit('chargePointsChanged');
    }
    const partial = { errorCode };
    if (mapped) {
      partial.connectorStatus = mapped.connectorStatus;
      if (mapped.chargingState !== null) {
        partial.chargingState = mapped.chargingState;
      }
      if (mapped.plugged !== null) {
        partial.plugged = mapped.plugged;
      }
    }
    this.emit('state', id, connectorId, partial);
    for (const [name, details] of events) {
      this.emit('event', name, id, connectorId, details);
    }
    return {};
  }

  /**
   * Transitions a StatusNotification brings, as [name, details] pairs, and
   * the connector record updated with what they are computed from. A charge
   * point repeats its status (boot, TriggerMessage): only a change counts.
   */
  statusTransitions(connector, status, errorCode, mapped, payload) {
    const events = [];
    const previousStatus = connector.status || null;
    if (previousStatus && previousStatus !== status) {
      events.push([EVENTS.STATUS_CHANGED, { status, previousStatus, errorCode }]);
    }
    // The cable: only a known change (Faulted or Unavailable say nothing
    // about it, the last known value is kept across them).
    if (mapped && mapped.plugged !== null) {
      if (connector.plugged === false && mapped.plugged) {
        events.push([EVENTS.VEHICLE_PLUGGED, { status }]);
      } else if (connector.plugged === true && !mapped.plugged) {
        events.push([EVENTS.VEHICLE_UNPLUGGED, { sessionKwh: connector.lastSessionKwh ?? null }]);
      }
      connector.plugged = mapped.plugged;
    }
    // A fault: an error code, or the Faulted status. Fired when it appears
    // or becomes another one, not while the same fault is repeated.
    const faulted = status === 'Faulted';
    const fault = errorCode !== 'NoError' || faulted ? `${errorCode}|${faulted}` : null;
    if (fault && fault !== connector.fault) {
      events.push([
        EVENTS.FAULT,
        {
          errorCode,
          status,
          info: str(payload.info) || null,
          vendorErrorCode: str(payload.vendorErrorCode) || null,
        },
      ]);
    }
    connector.fault = fault;
    return events;
  }

  onMeterValues(id, payload) {
    const connectorId = Number(payload.connectorId);
    if (!Number.isInteger(connectorId) || connectorId < 1) {
      return {};
    }
    const values = parseMeterValues(payload.meterValue);
    const connector = this.store.ensureConnector(id, connectorId);
    const partial = this.withSession(connector, values);
    if (Object.keys(partial).length > 0) {
      this.emit('state', id, connectorId, partial);
    }
    return {};
  }

  // Energy of the session in progress, from the meter register.
  withSession(connector, values) {
    const partial = {};
    for (const key of ['energyKwh', 'powerKw', 'currentA', 'voltageV']) {
      if (values[key] !== undefined) {
        partial[key] = values[key];
      }
    }
    if (values.energyKwh !== undefined && connector.transaction) {
      partial.sessionKwh = Math.max(
        0,
        round(values.energyKwh - connector.transaction.meterStart / 1000, 3),
      );
    }
    return partial;
  }

  onStartTransaction(id, payload) {
    const connectorId = Number(payload.connectorId);
    if (!Number.isInteger(connectorId) || connectorId < 1) {
      throw new OcppError('PropertyConstraintViolation', 'connectorId must be 1 or more');
    }
    const isNew = !this.store.get(id)?.connectors?.[String(connectorId)];
    const connector = this.store.ensureConnector(id, connectorId);
    const meterStart = Number(payload.meterStart) || 0;
    const transactionId = this.store.nextTransactionId(this.now().getTime());
    connector.transaction = {
      id: transactionId,
      meterStart,
      idTag: str(payload.idTag),
      startedAt: str(payload.timestamp) || this.now().toISOString(),
    };
    this.store.save();
    if (isNew) {
      this.emit('chargePointsChanged');
    }
    this.logger.info(`Charge started on "${id}" connector ${connectorId} (#${transactionId})`);
    this.emit('state', id, connectorId, {
      charging: true,
      energyKwh: round(meterStart / 1000, 3),
      sessionKwh: 0,
    });
    this.emit('event', EVENTS.CHARGING_STARTED, id, connectorId, {
      idTag: connector.transaction.idTag || null,
      meterKwh: round(meterStart / 1000, 3),
    });
    return { transactionId, idTagInfo: { status: 'Accepted' } };
  }

  onStopTransaction(id, payload) {
    const transactionId = Number(payload.transactionId);
    const found = this.store.findTransaction(transactionId);
    if (!found || found.id !== id) {
      // Unknown transaction (started before the integration knew the charge
      // point): accept it all the same, the charge point must be able to
      // empty its queue.
      return { idTagInfo: { status: 'Accepted' } };
    }
    const { connectorId, connector } = found;
    const meterStop = Number(payload.meterStop);
    const partial = { charging: false, powerKw: 0, currentA: 0 };
    if (Number.isFinite(meterStop)) {
      partial.energyKwh = round(meterStop / 1000, 3);
      partial.sessionKwh = Math.max(
        0,
        round((meterStop - connector.transaction.meterStart) / 1000, 3),
      );
    }
    const { transaction } = connector;
    delete connector.transaction;
    connector.lastSessionKwh = partial.sessionKwh;
    this.store.save();
    this.logger.info(`Charge stopped on "${id}" connector ${connectorId} (#${transactionId})`);
    this.emit('state', id, connectorId, partial);
    const startedAt = Date.parse(transaction.startedAt);
    const stoppedAt = Date.parse(str(payload.timestamp)) || this.now().getTime();
    this.emit('event', EVENTS.CHARGING_STOPPED, id, connectorId, {
      reason: str(payload.reason) || DEFAULT_STOP_REASON,
      idTag: transaction.idTag || null,
      sessionKwh: partial.sessionKwh ?? null,
      meterKwh: partial.energyKwh ?? null,
      durationMinutes: Number.isFinite(startedAt)
        ? Math.max(0, Math.round((stoppedAt - startedAt) / 60000))
        : null,
    });
    return { idTagInfo: { status: 'Accepted' } };
  }

  // --- Requests to the charge points -------------------------------------------

  /**
   * Send a CALL and resolve with the CALLRESULT payload.
   * @throws {OcppError} On a CALLERROR, a timeout, or a disconnected charge point.
   */
  call(id, action, payload, timeoutMs = DEFAULT_CALL_TIMEOUT_MS) {
    if (!this.connected.has(id)) {
      return Promise.reject(new OcppError('NotConnected', `Charge point "${id}" is not connected`));
    }
    const uniqueId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.settle(
          uniqueId,
          new OcppError('Timeout', `Charge point "${id}" did not answer ${action} in time`),
        );
      }, timeoutMs);
      // Not unref'd: someone awaits this call, so the timer must keep the
      // event loop alive until the answer or the timeout (Node 22 otherwise
      // exits with the promise still pending).
      this.pending.set(uniqueId, { id, action, resolve, reject, timer });
      if (!this.transport.send(id, buildCall(uniqueId, action, payload))) {
        this.settle(uniqueId, new OcppError('NotConnected', 'The OCPP gateway is not reachable'));
      }
    });
  }

  /** After the boot: sampling interval and measurands, then the status. */
  async configure(id) {
    const { meter_interval: interval } = this.getConfig();
    const settings = [['MeterValuesSampledData', SAMPLED_MEASURANDS.join(',')]];
    if (interval > 0) {
      settings.unshift(['MeterValueSampleInterval', String(interval)]);
    }
    for (const [key, value] of settings) {
      try {
        const { status } = await this.call(id, 'ChangeConfiguration', { key, value });
        if (status !== 'Accepted') {
          this.logger.info(`"${id}" answered ${status} to ${key}=${value}`);
        }
      } catch (err) {
        this.logger.info(`"${id}" could not set ${key}: ${err.message}`);
      }
    }
    await this.refresh(id);
  }

  /** Ask the charge point to send its status and meter values again. */
  async refresh(id, timeoutMs) {
    await this.call(
      id,
      'TriggerMessage',
      { requestedMessage: 'StatusNotification' },
      timeoutMs,
    ).catch(() => {});
    for (const connectorId of this.store.connectorIds(id)) {
      await this.call(
        id,
        'TriggerMessage',
        { requestedMessage: 'MeterValues', connectorId },
        timeoutMs,
      ).catch(() => {});
    }
  }

  /** Start a charge (RemoteStartTransaction). No-op while one runs. */
  async startCharging(id, connectorId, timeoutMs) {
    const connector = this.store.get(id)?.connectors?.[String(connectorId)];
    if (connector?.transaction) {
      return;
    }
    const { status } = await this.call(
      id,
      'RemoteStartTransaction',
      { connectorId, idTag: this.getConfig().id_tag },
      timeoutMs,
    );
    if (status !== 'Accepted') {
      throw new OcppError('Rejected', `Charge point "${id}" refused to start charging`);
    }
  }

  /** Stop the charge in progress (RemoteStopTransaction). No-op without one. */
  async stopCharging(id, connectorId, timeoutMs) {
    const transaction = this.store.get(id)?.connectors?.[String(connectorId)]?.transaction;
    if (!transaction) {
      return;
    }
    const { status } = await this.call(
      id,
      'RemoteStopTransaction',
      { transactionId: transaction.id },
      timeoutMs,
    );
    if (status !== 'Accepted') {
      throw new OcppError('Rejected', `Charge point "${id}" refused to stop charging`);
    }
  }

  /**
   * Limit the charging current of a connector (SetChargingProfile): a default
   * profile for the next charges, plus a profile on the charge in progress.
   */
  async setMaxCurrent(id, connectorId, amps, timeoutMs) {
    const limit = round(amps, 1);
    const schedule = {
      chargingRateUnit: 'A',
      chargingSchedulePeriod: [{ startPeriod: 0, limit }],
    };
    const { status } = await this.call(
      id,
      'SetChargingProfile',
      {
        connectorId,
        csChargingProfiles: {
          chargingProfileId: TX_DEFAULT_PROFILE_ID_BASE + connectorId,
          stackLevel: 0,
          chargingProfilePurpose: 'TxDefaultProfile',
          chargingProfileKind: 'Relative',
          chargingSchedule: schedule,
        },
      },
      timeoutMs,
    );
    if (status !== 'Accepted') {
      throw new OcppError('Rejected', `Charge point "${id}" refused the current limit`);
    }
    const connector = this.store.ensureConnector(id, connectorId);
    if (connector.transaction) {
      await this.call(
        id,
        'SetChargingProfile',
        {
          connectorId,
          csChargingProfiles: {
            chargingProfileId: TX_PROFILE_ID_BASE + connectorId,
            transactionId: connector.transaction.id,
            stackLevel: 0,
            chargingProfilePurpose: 'TxProfile',
            chargingProfileKind: 'Relative',
            chargingSchedule: schedule,
          },
        },
        timeoutMs,
      ).catch((err) => {
        this.logger.info(
          `"${id}" did not apply the limit to the charge in progress: ${err.message}`,
        );
      });
    }
    connector.targetCurrent = limit;
    this.store.save();
    this.emit('state', id, connectorId, { targetCurrent: limit });
  }

  /** Restart the charge point (Reset). */
  async reset(id, type = 'Soft', timeoutMs) {
    const { status } = await this.call(id, 'Reset', { type }, timeoutMs);
    if (status !== 'Accepted') {
      throw new OcppError('Rejected', `Charge point "${id}" refused to restart`);
    }
  }

  /** Release the cable of a connector (UnlockConnector). Resolves the OCPP status. */
  async unlock(id, connectorId, timeoutMs) {
    const { status } = await this.call(id, 'UnlockConnector', { connectorId }, timeoutMs);
    return status;
  }
}

function str(value) {
  return typeof value === 'string' ? value.trim() : '';
}
