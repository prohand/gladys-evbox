// -----------------------------------------------------------------------------
// Last known values of each connector, for the scene actions (outputs) and the
// dashboard widget.
//
// The device features already carry them in Gladys, but the integration
// cannot read its states back through the SDK: it keeps what the charge
// points sent (in memory) next to what the store persists (status,
// transaction, current limit), and merges both here.
// -----------------------------------------------------------------------------

export class LiveValues {
  constructor() {
    this.values = new Map();
  }

  /** Merge new values of a connector (the CentralSystem 'state' partial). */
  update(chargePointId, connectorId, partial) {
    const key = `${chargePointId}#${connectorId}`;
    this.values.set(key, { ...this.values.get(key), ...partial });
  }

  get(chargePointId, connectorId) {
    return this.values.get(`${chargePointId}#${connectorId}`) ?? {};
  }
}

const numberOrNull = (value) => (Number.isFinite(value) ? value : null);

/**
 * Everything known about a connector, with null for what is not known yet.
 * @param {{ store: import('./store.js').ChargePointStore, central: import('./ocpp/centralSystem.js').CentralSystem, live: LiveValues }} context
 */
export function connectorSnapshot({ store, central, live }, chargePointId, connectorId) {
  const connector = store.get(chargePointId)?.connectors?.[String(connectorId)] ?? {};
  const values = live.get(chargePointId, connectorId);
  const charging = Boolean(connector.transaction);
  return {
    connected: central.isConnected(chargePointId),
    status: connector.status || null,
    charging,
    plugged: typeof connector.plugged === 'boolean' ? connector.plugged : null,
    powerKw: numberOrNull(values.powerKw),
    currentA: numberOrNull(values.currentA),
    voltageV: numberOrNull(values.voltageV),
    energyKwh: numberOrNull(values.energyKwh),
    sessionKwh: numberOrNull(values.sessionKwh ?? (charging ? null : connector.lastSessionKwh)),
    currentLimit: numberOrNull(connector.targetCurrent),
    errorCode: values.errorCode || null,
  };
}
