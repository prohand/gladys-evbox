# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [1.6.1] - 2026-12-22

## [1.6.0] - 2026-11-30

## [1.5.0] - 2026-11-30

### Added

- Scene triggers: charging started, charging ended (energy, duration, reason), connector status
  changed, vehicle plugged in, vehicle unplugged, charge point fault, charge point offline and
  online. Each one can be limited to one connector, and some to a status or a stop reason.
- Scene actions: start charging (with an optional current limit), stop charging, set the current
  limit, read the charge point status, refresh a charge point, unlock the cable and restart a
  charge point. Their outputs can be used by the following actions and conditions of the scene.
- Dashboard widget "EVBox charge point": live power, session energy and current limit, power curve
  of the last 24 hours, connection, connector status, vehicle and error code, with buttons to start
  or stop the charge, unlock the cable and refresh the values.

### Changed

- German and Spanish texts added to the "Initialization failed" status message.
- `SECURITY.md` names the integration and links to the Security tab of the repository.

## [1.4.0] - 2026-11-29

## [1.3.0] - 2026-11-29

### Fixed

- The `ocpp` sub-container runs the image of the installed version again: in 1.2.0 it still
  started the 1.1.0 image. The Release workflow now moves it with every release.

## [1.2.0] - 2026-11-29

### Fixed

- The `ocpp` sub-container now runs the published image of this version: it still pointed to an
  image that was never published, so the integration could not be installed.

## [1.1.0] - 2026-11-29

### Added

- First version of the EVBox integration, created from the Gladys JavaScript template.
- Local OCPP 1.6J central system for EVBox charge points: the `ocpp` sub-container publishes the
  endpoint the charge points connect to (`ws://<gladys>:<port>/<identity>`), the main container
  answers them (BootNotification, Heartbeat, StatusNotification, MeterValues, Start/StopTransaction,
  Authorize).
- One Gladys device per connector: connector status, charging state, vehicle plugged, charging
  power, current, voltage, energy meter, session energy and error code.
- Charge control: start/stop a charge (remote start/stop) and set the charging current limit
  (OCPP charging profiles).
- Actions to refresh a charge point, unlock its cable and restart it.
- Configuration: maximum current, meter values interval, badge (idTag) used to start a charge and
  list of allowed charge point identities.
- Documentation in English, French, German and Spanish, catalog descriptions in the four languages
  and a cover image.

### Changed

- `@gladysassistant/integration-sdk` checked at its latest version (0.16.1, already the one of the
  template).

### Removed

- Example code of the template: demo devices, weather station (Open-Meteo), example scene trigger,
  scene action and dashboard widget.

[Unreleased]: https://github.com/prohand/gladys-evbox/compare/v1.6.1...HEAD
[1.6.1]: https://github.com/prohand/gladys-evbox/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/prohand/gladys-evbox/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/prohand/gladys-evbox/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/prohand/gladys-evbox/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/prohand/gladys-evbox/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/prohand/gladys-evbox/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/prohand/gladys-evbox/releases/tag/v1.1.0
