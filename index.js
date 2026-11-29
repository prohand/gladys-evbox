// -----------------------------------------------------------------------------
// Entry point of the EVBox integration for Gladys (main container).
//
// SDK wiring only: the handlers live in src/integration.js and are registered
// BEFORE connect(). The OCPP endpoint the charge points connect to runs in the
// `ocpp` sub-container (src/ocpp/gateway.js); this container reaches it over
// the integration's private network.
//
// Environment variables provided by the Gladys supervisor to the container:
//   - GLADYS_HOST_API_URL         (host API URL)
//   - GLADYS_INTEGRATION_TOKEN    (integration-scoped JWT)
//   - GLADYS_INTEGRATION_SELECTOR (integration identifier)
// The SDK reads them automatically: `new GladysIntegration()` is enough.
// -----------------------------------------------------------------------------

import { GladysIntegration, logger } from '@gladysassistant/integration-sdk';
import { createIntegration } from './src/integration.js';
import { GatewayLink } from './src/ocpp/link.js';
import { ChargePointStore } from './src/store.js';

const gladys = new GladysIntegration();
const store = new ChargePointStore().load();
const link = new GatewayLink();
const integration = createIntegration(gladys, { link, store });

// The SDK disconnects cleanly and exits with code 0 when the supervisor stops
// the container (SIGTERM/SIGINT).
gladys.handleShutdown((signal) => {
  logger.info(`Received ${signal} -> graceful shutdown`);
  integration.stop();
  store.save();
});

logger.info('Starting the EVBox integration...');
gladys.connect().catch((err) => {
  logger.error('Initial connection failed', err);
  process.exit(1);
});
