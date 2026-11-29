// -----------------------------------------------------------------------------
// Wiring between Gladys (the SDK client), the OCPP gateway link and the OCPP
// central system. Kept out of index.js so the tests can drive it with the
// SDK's fake Gladys and a stub gateway link.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { MIN_CURRENT, normalizeConfig } from './config.js';
import { CentralSystem } from './ocpp/centralSystem.js';
import {
  FEATURES,
  buildDiscoveredDevices,
  buildStates,
  buildTransportEntries,
  featureKey,
  findConnector,
  storedStates,
} from './devices/charger.js';

// Gladys awaits the ack of a command for 5 seconds: the charge point must
// answer before.
export const SET_VALUE_TIMEOUT_MS = 4000;
// Manifest actions declare `timeout_seconds: 30`.
export const ACTION_TIMEOUT_MS = 25000;

const GATEWAY_DOWN_MESSAGE = {
  en: 'The OCPP gateway (ocpp sub-container) is not reachable.',
  fr: 'La passerelle OCPP (sous-conteneur ocpp) est injoignable.',
  de: 'Das OCPP-Gateway (Sub-Container ocpp) ist nicht erreichbar.',
  es: 'La pasarela OCPP (subcontenedor ocpp) no está accesible.',
};

/**
 * Register every handler on the SDK client. Call before `gladys.connect()`.
 * @param {import('@gladysassistant/integration-sdk').GladysIntegration} gladys
 * @param {{ link: import('./ocpp/link.js').GatewayLink, store: import('./store.js').ChargePointStore, logger?: object, refreshDelayMs?: number | null }} options
 */
export function createIntegration(
  gladys,
  { link, store, logger = createLogger({ name: 'evbox' }), refreshDelayMs },
) {
  let config = normalizeConfig(gladys.config ?? {});

  const central = new CentralSystem({
    transport: link,
    store,
    getConfig: () => config,
    refreshDelayMs,
  });

  // Gladys may be momentarily unreachable: a lost publication is replayed at
  // the next (re)connection, never thrown into the OCPP handlers.
  const safely = (label, promise) =>
    promise.catch((err) => logger.warn(`${label} failed: ${err.message}`));

  const publishDevices = () =>
    gladys.publishDiscoveredDevices(buildDiscoveredDevices(gladys, store, config));

  const publishTransports = async (chargePointIds) => {
    const entries = buildTransportEntries(
      gladys,
      store,
      (id) => central.isConnected(id),
      chargePointIds,
    );
    for (let i = 0; i < entries.length; i += 100) {
      await gladys.publishTransports(entries.slice(i, i + 100));
    }
  };

  const publishStoredStates = async () => {
    const states = store
      .ids()
      .flatMap((id) =>
        store
          .connectorIds(id)
          .flatMap((connectorId) => storedStates(gladys, store, id, connectorId)),
      );
    if (states.length > 0) {
      await gladys.publishChangedStates(states);
    }
  };

  const publishConnectionStatus = () =>
    link.up
      ? gladys.setConnectionStatus(true)
      : gladys.setConnectionStatus(false, GATEWAY_DOWN_MESSAGE);

  /** Device external_id -> charge point and connector, or an explicit error. */
  const resolveDevice = (externalId) => {
    const target = findConnector(gladys, store, externalId);
    if (!target) {
      throw new Error(`Unknown charge point device: ${externalId}`);
    }
    return target;
  };

  // --- Gateway link ------------------------------------------------------------
  link.on('connect', (id) => central.handleConnect(id));
  link.on('message', (id, data) => central.handleMessage(id, data));
  link.on('disconnect', (id) => central.handleDisconnect(id));
  link.on('up', () => {
    if (gladys.connected) {
      safely('Connection status', publishConnectionStatus());
    }
  });
  link.on('down', () => {
    central.handleLinkDown();
    if (gladys.connected) {
      safely('Connection status', publishConnectionStatus());
    }
  });

  // --- Central system -> Gladys ------------------------------------------------
  central.on('chargePointsChanged', () => {
    if (gladys.connected) {
      safely(
        'Device publication',
        publishDevices().then(() => publishTransports()),
      );
    }
  });
  central.on('connection', (id) => {
    if (gladys.connected) {
      safely('Transport publication', publishTransports([id]));
    }
  });
  central.on('state', (id, connectorId, partial) => {
    const states = buildStates(gladys, id, connectorId, partial);
    if (states.length > 0 && gladys.connected) {
      safely('State publication', gladys.publishChangedStates(states));
    }
  });

  // --- Gladys -> integration ---------------------------------------------------
  gladys.onScanRequest(async () => {
    await publishDevices();
    await publishTransports();
  });

  gladys.onSetValue(async (device, feature, value) => {
    const { chargePointId, connectorId } = resolveDevice(device.external_id);
    switch (featureKey(device, feature)) {
      case FEATURES.CHARGE_ON:
        if (Number(value) === 1) {
          await central.startCharging(chargePointId, connectorId, SET_VALUE_TIMEOUT_MS);
        } else {
          await central.stopCharging(chargePointId, connectorId, SET_VALUE_TIMEOUT_MS);
        }
        return;
      case FEATURES.TARGET_CURRENT: {
        const amps = Math.min(config.max_current, Math.max(MIN_CURRENT, Number(value)));
        if (!Number.isFinite(amps)) {
          throw new Error(`Invalid current: ${value}`);
        }
        await central.setMaxCurrent(chargePointId, connectorId, amps, SET_VALUE_TIMEOUT_MS);
        return;
      }
      default:
        throw new Error(`Feature ${feature.external_id} is read-only`);
    }
  });

  gladys.onDeviceCreated(async (device) => {
    // The SDK forgot the values of this device: send what is known, and ask
    // the charge point for the rest.
    const target = findConnector(gladys, store, device.external_id);
    if (!target) {
      return;
    }
    const states = storedStates(gladys, store, target.chargePointId, target.connectorId);
    await gladys.publishChangedStates(states);
    await publishTransports([target.chargePointId]);
    if (central.isConnected(target.chargePointId)) {
      central.refresh(target.chargePointId, ACTION_TIMEOUT_MS).catch(() => {});
    }
  });

  gladys.onAction('reset_charger', async (fields) => {
    const { chargePointId } = resolveDevice(fields.device);
    const type = fields.type === 'hard' ? 'Hard' : 'Soft';
    await central.reset(chargePointId, type, ACTION_TIMEOUT_MS);
    return {
      en: `Charge point ${chargePointId} is restarting.`,
      fr: `La borne ${chargePointId} redémarre.`,
      de: `Ladestation ${chargePointId} wird neu gestartet.`,
      es: `El punto de carga ${chargePointId} se está reiniciando.`,
    };
  });

  gladys.onAction('unlock_connector', async (fields) => {
    const { chargePointId, connectorId } = resolveDevice(fields.device);
    const status = await central.unlock(chargePointId, connectorId, ACTION_TIMEOUT_MS);
    if (status === 'Unlocked') {
      return {
        en: 'The cable is released.',
        fr: 'Le câble est déverrouillé.',
        de: 'Das Kabel ist entriegelt.',
        es: 'El cable está desbloqueado.',
      };
    }
    if (status === 'NotSupported') {
      return {
        en: 'This charge point cannot unlock its cable remotely.',
        fr: 'Cette borne ne sait pas déverrouiller son câble à distance.',
        de: 'Diese Ladestation kann ihr Kabel nicht aus der Ferne entriegeln.',
        es: 'Este punto de carga no puede desbloquear su cable a distancia.',
      };
    }
    throw new Error(`Unlock failed (${status})`);
  });

  gladys.onAction('refresh_charger', async (fields) => {
    const { chargePointId } = resolveDevice(fields.device);
    if (!central.isConnected(chargePointId)) {
      throw new Error(`Charge point "${chargePointId}" is not connected`);
    }
    await central.refresh(chargePointId, ACTION_TIMEOUT_MS / 4);
    return {
      en: `Charge point ${chargePointId} asked to send its values again.`,
      fr: `La borne ${chargePointId} a été invitée à renvoyer ses valeurs.`,
      de: `Ladestation ${chargePointId} wurde gebeten, ihre Werte erneut zu senden.`,
      es: `Se pidió al punto de carga ${chargePointId} que reenvíe sus valores.`,
    };
  });

  gladys.onConfigUpdated(async (newConfig) => {
    config = normalizeConfig(newConfig);
    // Close the sessions of the charge points no longer allowed.
    for (const id of [...central.connected]) {
      if (!central.isAllowed(id)) {
        link.close(id);
        central.handleDisconnect(id);
      }
    }
    await publishDevices();
  });

  // --- Lifecycle ---------------------------------------------------------------
  gladys.on('connected', async () => {
    try {
      config = normalizeConfig(await gladys.getConfig());
      await publishDevices();
      await publishTransports();
      await publishStoredStates();
      await publishConnectionStatus();
      link.start();
    } catch (err) {
      logger.error('Post-connection initialization failed', err);
      await gladys
        .setConnectionStatus(false, {
          en: 'Initialization failed, check the integration logs.',
          fr: "L'initialisation a échoué, consultez les logs de l'intégration.",
        })
        .catch(() => {});
    }
  });

  return {
    central,
    get config() {
      return config;
    },
    stop() {
      link.stop();
      central.stop();
    },
  };
}
