# EVBox

EVBox charge points (Elvi, Livo, BusinessLine…) in [Gladys Assistant](https://gladysassistant.com), **locally**, over the open OCPP 1.6J protocol: connector status, power, current, voltage, energy, start/stop of a charge and charging current limit.

_Intégration EVBox pour Gladys Assistant : vos bornes en local via OCPP 1.6J._

An unofficial external integration, not affiliated with EVBox, built with the official SDK [`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js) (`^0.16.1`), from the [official JavaScript template](https://github.com/GladysAssistant/integration-template-js).

## Install

From Gladys: **Integrations** → external integrations store → **EVBox** → **Install**, then point the charge point's OCPP backend URL at the address shown in the **Configuration** tab.

User documentation: [English](docs/en.md) · [Français](docs/fr.md) · [Deutsch](docs/de.md) · [Español](docs/es.md).

## How it works

```
EVBox charge point --ws://<gladys>:<host port>/<identity>--> ocpp sub-container (src/ocpp/gateway.js, :9000)
main container (index.js, src/integration.js) --TCP ocpp:9100, private network--> ocpp sub-container
```

Only a sub-container can publish a port, and the main container reaches its sub-containers by their DNS alias: the `ocpp` sub-container (same image, `node src/ocpp/gateway.js`) relays the OCPP frames, and the OCPP central system (`src/ocpp/centralSystem.js`) runs in the main container, next to the Gladys token.

## Develop

```bash
npm install
npm test
npm run lint
npm run format:check
```

Edit in the browser: https://github.dev/prohand/gladys-evbox · Open in a codespace: https://codespaces.new/prohand/gladys-evbox

The Docker image is published by the **Release** workflow as `ghcr.io/prohand/gladys-evbox:<version>` (the `ocpp` sub-container follows it). SDK reference: [SDK README](https://github.com/GladysAssistant/integration-sdk-js#readme). Manifest and release process: [template README](https://github.com/GladysAssistant/integration-template-js#readme).

## License

[Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)
