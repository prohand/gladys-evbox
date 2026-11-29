// -----------------------------------------------------------------------------
// Charge points known to the integration, persisted under /data.
//
// Why persist: a charge point only says who it is (model, serial) in its
// BootNotification, sent at power-up, and the transaction in progress is only
// known from its StartTransaction. Keeping both across a restart of the
// container lets Gladys list the devices and stop a running charge before the
// charge point reconnects. /data is the only writable volume of the container.
// -----------------------------------------------------------------------------

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createLogger } from '@gladysassistant/integration-sdk';

const logger = createLogger({ name: 'store' });

export const DEFAULT_STORE_FILE = join(process.env.DATA_DIR ?? '/data', 'charge-points.json');

export class ChargePointStore {
  /**
   * @param {string | null} file - JSON file, or null to keep everything in memory (tests).
   */
  constructor(file = DEFAULT_STORE_FILE) {
    this.file = file;
    this.data = { chargePoints: {}, lastTransactionId: 0 };
  }

  load() {
    if (!this.file) {
      return this;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'));
      if (parsed && typeof parsed.chargePoints === 'object') {
        this.data = {
          chargePoints: parsed.chargePoints,
          lastTransactionId: Number(parsed.lastTransactionId) || 0,
        };
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        logger.warn(`Could not read ${this.file}, starting empty: ${err.message}`);
      }
    }
    return this;
  }

  save() {
    if (!this.file) {
      return;
    }
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      // Write then rename: a crash mid-write never leaves a truncated file.
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      renameSync(tmp, this.file);
    } catch (err) {
      logger.warn(`Could not write ${this.file}: ${err.message}`);
    }
  }

  ids() {
    return Object.keys(this.data.chargePoints).sort();
  }

  get(id) {
    return this.data.chargePoints[id];
  }

  /** The charge point record, created when missing. */
  ensure(id) {
    if (!this.data.chargePoints[id]) {
      this.data.chargePoints[id] = { info: {}, connectors: {} };
    }
    return this.data.chargePoints[id];
  }

  /** The connector record of a charge point, created when missing. */
  ensureConnector(id, connectorId) {
    const chargePoint = this.ensure(id);
    const key = String(connectorId);
    if (!chargePoint.connectors[key]) {
      chargePoint.connectors[key] = {};
    }
    return chargePoint.connectors[key];
  }

  connectorIds(id) {
    return Object.keys(this.get(id)?.connectors ?? {})
      .map(Number)
      .sort((a, b) => a - b);
  }

  remove(id) {
    delete this.data.chargePoints[id];
  }

  /**
   * A transaction id never handed out before, also across restarts (OCPP 1.6
   * transaction ids are 32-bit integers).
   */
  nextTransactionId(now = Date.now()) {
    const fromClock = Math.floor(now / 1000) % 2000000000;
    const id = Math.max(this.data.lastTransactionId + 1, fromClock);
    this.data.lastTransactionId = id;
    return id;
  }

  /** Connector holding a transaction id, or null. */
  findTransaction(transactionId) {
    for (const [id, chargePoint] of Object.entries(this.data.chargePoints)) {
      for (const [connectorId, connector] of Object.entries(chargePoint.connectors)) {
        if (connector.transaction?.id === transactionId) {
          return { id, connectorId: Number(connectorId), connector };
        }
      }
    }
    return null;
  }
}
