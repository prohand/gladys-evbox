// -----------------------------------------------------------------------------
// Dashboard widget `charger` (manifest `widgets`): one connector at a glance.
//
// - live tiles (power, session energy, current limit) and the power chart are
//   bound to the device features: the core keeps them up to date by itself;
// - the status list (connection, connector status, vehicle, error) is
//   computed here, re-pulled on `ttl_seconds` and nudged on every change;
// - the start / stop button goes through the `charge-on` feature (onSetValue),
//   the unlock and refresh buttons through onWidgetAction.
// Every text is a { en, fr, de, es } object: the core picks the language.
// -----------------------------------------------------------------------------

import {
  WIDGET_CHART_INTERVALS,
  WIDGET_CHART_TYPES,
  WIDGET_COLORS,
} from '@gladysassistant/integration-sdk';
import { FEATURES, connectorIds } from './devices/charger.js';
import { connectorSnapshot } from './snapshot.js';

export const CHARGER_WIDGET = 'charger';

// Keys of the `button` actions of the content.
export const WIDGET_ACTIONS = {
  REFRESH: 'refresh',
  UNLOCK: 'unlock',
};

// The core accepts one nudge per 10 s per widget and drops the others: the
// last change of a burst is sent once the window is over.
export const WIDGET_REFRESH_INTERVAL_MS = 10000;

// OCPP 1.6 ChargePointStatus -> text and color of the status row.
const STATUS_LABELS = {
  Available: {
    text: { en: 'Available', fr: 'Disponible', de: 'Verfügbar', es: 'Disponible' },
    color: WIDGET_COLORS.SUCCESS,
  },
  Preparing: {
    text: { en: 'Preparing', fr: 'En préparation', de: 'Vorbereitung', es: 'Preparando' },
    color: WIDGET_COLORS.INFO,
  },
  Charging: {
    text: { en: 'Charging', fr: 'En charge', de: 'Lädt', es: 'Cargando' },
    color: WIDGET_COLORS.PRIMARY,
  },
  SuspendedEV: {
    text: {
      en: 'Paused by the vehicle',
      fr: 'En pause (véhicule)',
      de: 'Pausiert (Fahrzeug)',
      es: 'En pausa (vehículo)',
    },
    color: WIDGET_COLORS.WARNING,
  },
  SuspendedEVSE: {
    text: {
      en: 'Paused by the charge point',
      fr: 'En pause (borne)',
      de: 'Pausiert (Ladestation)',
      es: 'En pausa (punto de carga)',
    },
    color: WIDGET_COLORS.WARNING,
  },
  Finishing: {
    text: { en: 'Finishing', fr: 'Fin de charge', de: 'Ladeende', es: 'Finalizando' },
    color: WIDGET_COLORS.INFO,
  },
  Reserved: {
    text: { en: 'Reserved', fr: 'Réservée', de: 'Reserviert', es: 'Reservado' },
    color: WIDGET_COLORS.NEUTRAL,
  },
  Unavailable: {
    text: { en: 'Unavailable', fr: 'Indisponible', de: 'Nicht verfügbar', es: 'No disponible' },
    color: WIDGET_COLORS.NEUTRAL,
  },
  Faulted: {
    text: { en: 'Faulted', fr: 'En défaut', de: 'Störung', es: 'Avería' },
    color: WIDGET_COLORS.DANGER,
  },
};

const UNKNOWN = { en: 'Unknown', fr: 'Inconnu', de: 'Unbekannt', es: 'Desconocido' };

const TEXTS = {
  connection: { en: 'Connection', fr: 'Connexion', de: 'Verbindung', es: 'Conexión' },
  online: { en: 'Online', fr: 'En ligne', de: 'Online', es: 'En línea' },
  offline: { en: 'Offline', fr: 'Hors ligne', de: 'Offline', es: 'Desconectado' },
  status: { en: 'Connector', fr: 'Prise', de: 'Anschluss', es: 'Conector' },
  vehicle: { en: 'Vehicle', fr: 'Véhicule', de: 'Fahrzeug', es: 'Vehículo' },
  plugged: { en: 'Plugged in', fr: 'Branché', de: 'Angesteckt', es: 'Conectado' },
  unplugged: { en: 'Not plugged', fr: 'Non branché', de: 'Nicht angesteckt', es: 'No conectado' },
  error: { en: 'Error', fr: 'Erreur', de: 'Fehler', es: 'Error' },
  power: { en: 'Power', fr: 'Puissance', de: 'Leistung', es: 'Potencia' },
  session: { en: 'Session', fr: 'Session', de: 'Sitzung', es: 'Sesión' },
  limit: { en: 'Current limit', fr: 'Limite', de: 'Stromlimit', es: 'Límite' },
  chart: {
    en: 'Charging power',
    fr: 'Puissance de charge',
    de: 'Ladeleistung',
    es: 'Potencia de carga',
  },
  start: { en: 'Start charging', fr: 'Démarrer', de: 'Laden starten', es: 'Iniciar carga' },
  stop: { en: 'Stop charging', fr: 'Arrêter', de: 'Laden stoppen', es: 'Detener carga' },
  unlock: { en: 'Unlock cable', fr: 'Déverrouiller', de: 'Entriegeln', es: 'Desbloquear' },
  refresh: { en: 'Refresh', fr: 'Rafraîchir', de: 'Aktualisieren', es: 'Actualizar' },
  pickDevice: {
    en: 'Choose a connector in the settings of this widget.',
    fr: 'Choisissez une prise dans les réglages de ce widget.',
    de: 'Wählen Sie einen Anschluss in den Einstellungen dieses Widgets.',
    es: 'Elija un conector en los ajustes de este widget.',
  },
  unknownDevice: {
    en: 'This connector is not known to the integration (anymore): check the charge point connects to Gladys.',
    fr: "Cette prise n'est pas (ou plus) connue de l'intégration : vérifiez que la borne se connecte à Gladys.",
    de: 'Dieser Anschluss ist der Integration (nicht mehr) bekannt: prüfen Sie, ob sich die Ladestation mit Gladys verbindet.',
    es: 'La integración no conoce (o ya no conoce) este conector: compruebe que el punto de carga se conecta a Gladys.',
  },
};

function statusItems(values) {
  const status = STATUS_LABELS[values.status];
  const items = [
    {
      label: TEXTS.connection,
      icon: values.connected ? 'wifi' : 'wifi-off',
      value: values.connected ? TEXTS.online : TEXTS.offline,
      color: values.connected ? WIDGET_COLORS.SUCCESS : WIDGET_COLORS.DANGER,
    },
    {
      label: TEXTS.status,
      icon: 'battery-charging',
      value: status?.text ?? (values.status || UNKNOWN),
      color: status?.color ?? WIDGET_COLORS.NEUTRAL,
    },
  ];
  if (values.plugged !== null) {
    items.push({
      label: TEXTS.vehicle,
      icon: 'truck',
      value: values.plugged ? TEXTS.plugged : TEXTS.unplugged,
      color: values.plugged ? WIDGET_COLORS.INFO : WIDGET_COLORS.NEUTRAL,
    });
  }
  if (values.errorCode && values.errorCode !== 'NoError') {
    items.push({
      label: TEXTS.error,
      icon: 'alert-triangle',
      value: values.errorCode,
      color: WIDGET_COLORS.DANGER,
    });
  }
  return items;
}

/**
 * Content of the `charger` widget.
 * @param {object} context - { gladys, store, central, live, resolve } where
 *   `resolve(externalId)` gives the charge point and connector, or null.
 * @param {Record<string, unknown>} settings - Widget instance settings.
 */
export function buildChargerContent(context, settings = {}) {
  const { gladys, resolve } = context;
  if (!settings.device) {
    return { components: [{ type: 'text', text: TEXTS.pickDevice, variant: 'body' }] };
  }
  const target = resolve(String(settings.device));
  if (!target) {
    return { components: [{ type: 'text', text: TEXTS.unknownDevice, variant: 'body' }] };
  }
  const { chargePointId, connectorId } = target;
  const ids = connectorIds(gladys, chargePointId, connectorId);
  const values = connectorSnapshot(context, chargePointId, connectorId);

  const components = [
    {
      type: 'value',
      label: TEXTS.power,
      icon: 'zap',
      device_feature: ids.feature(FEATURES.POWER),
    },
    {
      type: 'value',
      label: TEXTS.session,
      icon: 'battery-charging',
      device_feature: ids.feature(FEATURES.SESSION_ENERGY),
    },
    {
      type: 'value',
      label: TEXTS.limit,
      icon: 'sliders',
      device_feature: ids.feature(FEATURES.TARGET_CURRENT),
    },
    {
      type: 'chart',
      title: TEXTS.chart,
      chart_type: WIDGET_CHART_TYPES.AREA,
      interval: WIDGET_CHART_INTERVALS.LAST_DAY,
      device_features: [ids.feature(FEATURES.POWER)],
    },
    { type: 'status', items: statusItems(values) },
  ];

  // Commands only reach a connected charge point: no dead buttons.
  if (values.connected) {
    components.push(
      values.charging
        ? {
            type: 'button',
            label: TEXTS.stop,
            icon: 'square',
            style: 'danger',
            device_feature: ids.feature(FEATURES.CHARGE_ON),
            value: 0,
          }
        : {
            type: 'button',
            label: TEXTS.start,
            icon: 'play',
            style: 'primary',
            device_feature: ids.feature(FEATURES.CHARGE_ON),
            value: 1,
          },
      {
        type: 'button',
        label: TEXTS.unlock,
        icon: 'unlock',
        style: 'secondary',
        action: { key: WIDGET_ACTIONS.UNLOCK, confirm: true },
      },
      {
        type: 'button',
        label: TEXTS.refresh,
        icon: 'refresh-cw',
        style: 'secondary',
        action: { key: WIDGET_ACTIONS.REFRESH },
      },
    );
  }

  return {
    // The live parts follow the states; the status list is nudged on change,
    // the TTL only bounds a nudge the core dropped.
    ttl_seconds: 60,
    components,
  };
}

/**
 * Trailing throttle of requestWidgetRefresh: at most one nudge per window,
 * and the last change of a burst is never lost.
 */
export function createWidgetRefresher(gladys, intervalMs = WIDGET_REFRESH_INTERVAL_MS) {
  let last = -Infinity;
  let timer = null;
  const nudge = () => {
    timer = null;
    last = Date.now();
    if (gladys.connected) {
      gladys.requestWidgetRefresh(CHARGER_WIDGET);
    }
  };
  return {
    request() {
      if (timer) {
        return;
      }
      const wait = last + intervalMs - Date.now();
      if (wait <= 0) {
        nudge();
        return;
      }
      timer = setTimeout(nudge, wait);
      // Nothing awaits a nudge: it must not keep the process alive.
      timer.unref?.();
    },
    stop() {
      clearTimeout(timer);
      timer = null;
    },
  };
}
