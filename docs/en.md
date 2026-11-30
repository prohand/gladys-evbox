# EVBox

Control your EVBox charge points (Elvi, Livo, BusinessLine…) from Gladys, **locally**, through the open OCPP 1.6J protocol: connector status, charging power, current, voltage, energy, start/stop of a charge and charging current limit.

Unofficial integration, not affiliated with EVBox.

## How it works

An OCPP charge point connects to a "central system" (backend) that it reaches over the network. This integration turns Gladys into that central system: it starts a small OCPP endpoint (the `ocpp` sub-container, which publishes one port on your network), and the charge point connects to it. Nothing goes through the internet.

> **Important:** an OCPP charge point talks to **one** central system at a time. Once pointed at Gladys, it is no longer connected to the EVBox cloud or to the backend of your energy provider or employer (billing, app…). Point it back at its previous URL to undo.

## Requirements

- An EVBox charge point speaking **OCPP 1.6J** (OCPP over WebSocket/JSON), which is the case of the current EVBox wallboxes.
- Access to the OCPP settings of the charge point (backend URL), from the EVBox app or through your installer.
- The charge point and Gladys on the same local network (the endpoint uses `ws://`, without encryption: do not expose it to the internet).

## Installation

1. In Gladys, open **Integrations**, then the external integrations store.
2. Search for **EVBox** and click **Install**. The install screen shows the `ocpp` sub-container and the port it publishes.
3. Wait for the containers to start: the integration shows up in the list.

## Connect the charge point

1. Open the **Configuration** tab of the integration. The first block gives the exact address to use, for example `ws://192.168.1.10:41234/EVB-P1234567`: the Gladys address, the port Gladys chose for the OCPP endpoint, then the **identity** of the charge point (usually its serial number, written on its label).
2. If you browse Gladys through Gladys Plus or a reverse proxy, replace the host name by the **local IP address** of the Gladys machine: the charge point must reach it on your network.
3. Enter this address as the OCPP backend URL of the charge point, protocol OCPP 1.6J, and restart it if asked.
4. A few seconds later the charge point appears in the **Discovery** tab: add it. A charge point with two sockets gives two devices (`#1`, `#2`).

## Configuration

| Field                        | Role                                                                                                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Maximum charging current     | Highest value of the "charging current limit" control (6 to 80 A, 32 by default). Set it to what your installation allows. Applies to devices added afterwards. |
| Meter values interval        | How often the charge point sends its measurements while charging (60 s by default, 0 keeps its own setting).                                                    |
| Badge used to start a charge | idTag sent when Gladys starts a charge; it shows in the history of the charge point.                                                                            |
| Allowed charge points        | Identities allowed to connect, separated by commas. Empty: any charge point of your network may connect.                                                        |

## Devices

Each socket is a device with these features:

| Feature                | Description                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------- |
| Connector status       | Available, occupied, reserved, unavailable or faulted.                                    |
| Charging state         | Charging, vehicle connected, paused by the vehicle, paused by the charge point, finished. |
| Charging               | On/off: starts (remote start) or stops (remote stop) a charge.                            |
| Vehicle plugged        | A vehicle is connected to the socket.                                                     |
| Charging power         | Instantaneous power, in kW.                                                               |
| Charging current       | Current of the most loaded phase, in A.                                                   |
| Voltage                | Voltage, in V.                                                                            |
| Energy meter           | Energy meter of the socket, in kWh.                                                       |
| Session energy         | Energy of the charge in progress, or of the last one, in kWh.                             |
| Charging current limit | Maximum current granted to the vehicle, in A (OCPP charging profile).                     |
| Error code             | OCPP error code of the socket (`NoError` when everything is fine).                        |

The badge of the device shows `local` while the charge point is connected, `unreachable` otherwise. The values a charge point does not measure stay empty.

Scene ideas: start the charge when the off-peak hours begin, lower the current when the house draws too much power, get a message when the charge ends or when the connector is faulted.

## Actions

In the **Configuration** tab:

- **Refresh a charge point**: asks the charge point to send its status and measurements again.
- **Unlock the cable**: releases the cable stuck in the socket (if the charge point supports it).
- **Restart a charge point**: soft restart (ends the charge cleanly) or hard restart.

## Scenes and dashboards

### Scene triggers

In the scene editor, the **EVBox** triggers fire on what happens at a socket. The **Connector** field limits a trigger to one socket; leave it empty for every socket. Each trigger fires once per change, never on a repeated report of the charge point.

| Trigger                  | When                                                               | Filters           | Scene variables                                                                            |
| ------------------------ | ------------------------------------------------------------------ | ----------------- | ------------------------------------------------------------------------------------------ |
| Charging started         | A charge starts (badge, app or Gladys).                            | Connector         | charge point, connector, badge (idTag), energy meter (kWh)                                 |
| Charging ended           | A charge ends.                                                     | Connector, reason | charge point, connector, session energy (kWh), duration (min), reason, badge, energy meter |
| Connector status changed | The socket changes status (available, charging, paused, faulted…). | Connector, status | charge point, connector, status, previous status, error code                               |
| Vehicle plugged in       | A vehicle is plugged in.                                           | Connector         | charge point, connector, status                                                            |
| Vehicle unplugged        | The vehicle is unplugged.                                          | Connector         | charge point, connector, energy of the last session (kWh)                                  |
| Charge point fault       | The socket reports an error code or the Faulted status.            | Connector         | charge point, connector, error code, status, details, vendor error code                    |
| Charge point offline     | The charge point loses its connection to Gladys (once per socket). | Connector         | charge point, connector                                                                    |
| Charge point online      | The charge point connects to Gladys again (once per socket).       | Connector         | charge point, connector                                                                    |

The statuses and the reasons are the OCPP 1.6 ones (`Available`, `Preparing`, `Charging`, `SuspendedEV`, `SuspendedEVSE`, `Finishing`, `Reserved`, `Unavailable`, `Faulted`; reasons `Local`, `Remote`, `EVDisconnected`, `EnergyLimitReached`…).

### Scene actions

| Action                       | Fields                              | Outputs for the rest of the scene                                                                              |
| ---------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Start charging               | Connector, current limit (optional) | already charging, current limit                                                                                |
| Stop charging                | Connector                           | was charging, session energy (kWh)                                                                             |
| Set the current limit        | Connector, current limit (A)        | current limit applied (kept between 6 A and the maximum current of the configuration)                          |
| Read the charge point status | Connector                           | online, status, charging, vehicle plugged, power (kW), session energy, energy meter, current limit, error code |
| Refresh a charge point       | Connector                           | online (an offline charge point does not fail the scene)                                                       |
| Unlock the cable             | Connector                           | cable released, OCPP answer                                                                                    |
| Restart a charge point       | Connector, restart (soft or hard)   | restart type                                                                                                   |

"Read the charge point status" gives the last values the charge point sent: follow it with a condition on its outputs, e.g. only start the charge when the vehicle is plugged in.

### Dashboard widget

The **EVBox charge point** widget shows one socket (chosen in its settings): live charging power, session energy and current limit, the power curve of the last 24 hours, the connection, the socket status, the vehicle and the error code if any. While the charge point is connected, buttons start or stop the charge, unlock the cable (after a confirmation) and refresh the values.

## Limitations

- OCPP 1.6J only (not OCPP 2.0.1), without TLS nor password: keep the charge point on your local network and use the "Allowed charge points" list.
- Every badge presented at the charge point is accepted.
- The vehicle charge level (SoC) is not shown: AC charge points do not know it.

## Help

A question or a problem? Ask on the [Gladys community forum](https://community.gladysassistant.com) or open an issue on the [GitHub repository](https://github.com/prohand/gladys-evbox/issues). The logs of both containers (integration and `ocpp`) are in the integration's page in Gladys.
