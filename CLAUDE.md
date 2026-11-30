# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM,
no build step) that runs in its own sandboxed Docker container and talks to
Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency. It started from the official JavaScript template.

## Commands

```bash
npm install
npm test                                  # node --test, the built-in runner
node --test test/devices.test.js          # one file
node --test --test-name-pattern "charge"  # tests whose name matches
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
npx github:GladysAssistant/integration-store .   # store admission checks
```

The CI (`.github/workflows/ci.yml`) runs `format:check`, `lint` and `test` on
Node 22 and 24, and builds the Docker image: run the three commands before
pushing.

## Architecture

```
index.js                          main container entry: SDK client, store, gateway link
src/integration.js                SDK handlers (scan, set value, actions, config), registered before connect()
src/devices/charger.js            Gladys device of a charge point connector (features, states, transports)
src/ocpp/gateway.js               program of the `ocpp` sub-container: OCPP endpoint + control link
src/ocpp/websocket.js             minimal RFC 6455 server (no dependency)
src/ocpp/link.js                  main container side of the control link (reaches `ocpp:9100`)
src/ocpp/centralSystem.js         OCPP 1.6J central system (answers the charge points, sends commands)
src/ocpp/protocol.js              OCPP-J frames, status and meter value mapping (pure functions)
src/scenes.js                     scene triggers (central system events -> publishSceneEvent) and scene actions
src/widgets.js                    dashboard widget `charger` (content, button actions, throttled refresh nudges)
src/snapshot.js                   last known values of each connector (scene action outputs, widget)
src/store.js                      known charge points, persisted in /data/charge-points.json
src/config.js                     DEFAULT_CONFIG (mirrors the manifest defaults) + normalization
gladys-assistant-integration.json manifest: name, config_schema, actions, image...
docs/en.md, docs/fr.md            user documentation, re-hosted by Gladys (mandatory)
test/                             node --test, against the SDK's fake Gladys (integration-sdk/testing)
.github/scripts/release.mjs       release helpers (manifest bump, changelog), tested in test/
```

## Rules

- **External ids are forever.** Build them with
  `gladys.externalIds(type, platformId)`, `platformId` being the unique id the
  platform gives the device (serial, cloud id, MAC), never a label. Gladys keys
  devices, their history, scenes and dashboards on them: changing one creates a
  new device and orphans the old one. The same goes for every key users store:
  manifest `config_schema`, `actions`, widget and scene keys, feature keys.
- **Every feature carries `name`, `min`, `max`, `read_only` and
  `has_feedback`**, even where they mean nothing: Gladys stores them NOT NULL.
  `min`/`max` are `0`/`1` for a binary feature, the real range for a numeric
  one, `0`/`0` for a feature without a range (text, image...). A missing one
  can pass the publication on a core that does not check it, then fail when
  the user clicks "Add" (HTTP 422 `t_device_feature.min cannot be null`). The
  SDK's fake Gladys refuses it on publication, and `test/devices.test.js`
  checks them.
- **The container rootfs is read-only.** Write only under `/data`, the one
  writable volume. Never log tokens, passwords or API keys.
- **Versions belong to the Release workflow** (Actions → Release). Never edit
  `version` in `package.json` or in the manifest, nor the `docker_image` tag,
  by hand — except on the README's hand-pushed tag path, which bumps all three
  together before tagging. `test/manifest.test.js` checks they agree.
- **Changelog.** Every user-visible change adds a line under `## [Unreleased]`
  in `CHANGELOG.md` (`### Added`, `Changed`, `Fixed`, `Removed`, `Security`).
  Never write a version heading: the Release workflow moves the section, and it
  becomes the notes of the GitHub Release.
- **Manifest.** Texts are multi-language objects `{ "en": ..., "fr": ... }`:
  `label`, `description` and `placeholder` alike, never a plain string. The
  catalog `description` holds 10 to 100 characters per language. A field the
  older cores do not know needs a higher `gladys_version` minimum
  (`categories`: 4.86.0; `widgets`, `scene_triggers`, `scene_actions`,
  `type: "provider"`: 5.1.0). `test/manifest.test.js` ties the manifest to the
  code (defaults, action, scene and widget handlers): change both sides
  together.
- **User-facing text** is bilingual (English and French): action messages,
  manifest texts, and `docs/en.md` / `docs/fr.md`, kept in sync.
- **Style.** Prettier formats, ESLint catches mistakes. Comments explain why,
  in English. Tests never touch the network
  (`test/gateway.test.js` only uses the loopback interface, on ephemeral ports).

## Objectif

Cette intégration s'appelle **EVBox**. Intégration EVBox pour Gladys Assistant.

Cahier des charges écrit au lancement du projet :

```text
Reproduire dans Gladys l'intégration Home Assistant « EVBox ».
Ce qu'elle fait : Bornes EVBox (via OCPP ou cloud)
Accès : Cloud.

Commencer par les fonctions principales, en local quand c’est possible, avec des tests.
Rédiger aussi de vraies descriptions fr, de et es dans le manifeste (10 à 100 caractères) : celles du lancement sont génériques.
```

SDK des intégrations externes Gladys (obligatoire) :

- Tout passe par le SDK officiel [`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js) (version du modèle : `^0.16.1`) : ne jamais appeler l'API REST ou la WebSocket de Gladys à la main.
- Avant de coder, passer le SDK à sa dernière version (`npm install @gladysassistant/integration-sdk@latest`), relancer `npm test` et noter la montée de version dans `CHANGELOG.md`.
- La référence est le README du SDK (`node_modules/@gladysassistant/integration-sdk/README.md`) et ses types (`index.d.ts`) : les lire avant d'utiliser une fonction, et ne rien utiliser qui n'y figure pas.
- Catégories, types, unités et fréquences des appareils : uniquement les constantes du SDK (`DEVICE_FEATURE_CATEGORIES`, `DEVICE_FEATURE_TYPES`, `DEVICE_FEATURE_UNITS`, `DEVICE_POLL_FREQUENCIES`), jamais de chaînes recopiées à la main.
- Identifiants externes : `gladys.externalIds(type, platformId)`.
- Tests : le faux Gladys du SDK (`createFakeGladys()` de `@gladysassistant/integration-sdk/testing`), sans réseau.
- Retirer le code d'exemple du modèle qui ne sert pas à cette intégration (appareils de démonstration, `src/weather.js`), avec ses entrées du manifeste, ses tests et sa documentation.

Déclencheurs, actions de scène et widgets (obligatoire) :

- Sauf pour une intégration de type `calendar` ou `ai` (champ `type` du manifeste) : Gladys n'a ni déclencheurs, ni actions de scène, ni widgets pour ces types. Ne pas en écrire, retirer les exemples du modèle (entrées du manifeste, code, tests, documentation) et ignorer le reste de cette section.
- Pour les autres types que `device` (`communication`, `weather`, `provider`, `tts`…) : ces entrées sont facultatives. En écrire seulement si elles sont vraiment utiles (un `provider` doit en déclarer au moins une) ; sinon retirer les exemples du modèle (entrées du manifeste, code, tests, documentation).
- Le modèle n'en a que des exemples (`motion_detected`, `identify_device`, `demo_status`) : les **remplacer** par ceux de cette intégration, jamais les supprimer sans rien mettre à la place.
- `scene_triggers` : au moins un déclencheur pour chaque événement utile du service ou des appareils (alerte, changement d'état, nouvelle donnée, appareil hors ligne…), avec des `fields` pour filtrer et des `variables` pour la scène.
- `scene_actions` : une action pour chaque commande utile du service (rafraîchir, envoyer, activer…), avec ses `fields` et `outputs`.
- `widgets` : au moins un widget de tableau de bord qui montre l'essentiel de l'intégration (état, dernières valeurs, raccourcis).
- Coder chaque entrée avec les fonctions du SDK prévues pour ça (voir son README) : un déclencheur doit vraiment être émis, une action vraiment exécutée, un widget vraiment rempli.
- Les tester avec le faux Gladys du SDK, et les décrire dans les 4 fichiers `docs/*.md` (section « Scènes et tableaux de bord »).
- Seule exception : le service n'a vraiment aucun événement, aucune commande ou rien à afficher. L'expliquer alors dans la pull request.

Manifeste : transports, pays et langues (obligatoire) :

- `transports` : `["local"]`, `["cloud"]` ou les deux, selon ce que l'intégration utilise vraiment (local = réseau de la maison, cloud = service en ligne). Ne jamais garder la valeur du modèle sans vérifier. Avec les deux, Gladys affiche le choix « préférer la connexion locale » (clé `GLADYS_PREFER_LOCAL`) : le code doit le lire.
- `countries` : codes pays ISO à 2 lettres (`["FR", "BE"]`) quand le service ne marche que dans certains pays (fournisseur d'énergie, opérateur, service national…). Sinon pas de champ (= monde entier) et le dire dans la pull request. Avec `countries`, `gladys_version` doit valoir au moins `>=5.3.0`.
- Langues : chaque texte multilingue du manifeste (`description`, `label`, `placeholder`, options, sections, déclencheurs, actions, widgets…) en `en`, `fr`, `de` et `es`. Pareil pour les textes montrés par le code (contenu des widgets, messages), quand le SDK le permet.
- `SECURITY.md` : le garder juste pour cette intégration (nom, lien vers l'onglet Security du dépôt).

Image de couverture (obligatoire, ne pas garder celle du modèle) :

- Dessiner `docs/cover.svg` pour cette intégration : 800×534 (`viewBox="0 0 800 534"`), le nom de l'intégration en grand, un pictogramme simple qui évoque ce qu'elle fait, des couleurs proches de celles du produit. Ne pas copier de logo ou d'image d'un site : tout est dessiné dans le SVG.
- La convertir : `npm install --no-save @resvg/resvg-js`, puis `node .github/scripts/cover.mjs`, qui écrit `cover.png` et vérifie la taille (800×534) et le poids (150 Ko au plus).
- Commiter `docs/cover.svg` et `cover.png`.

Règles pour ce projet :

- Garder la structure du template : `index.js`, `src/`, `test/`.
- Mettre à jour `gladys-assistant-integration.json` en même temps que le code : `test/manifest.test.js` vérifie que les deux restent cohérents.
- Ne pas modifier `version` ni `docker_image` : le workflow Release s'en charge.
- Tenir à jour `docs/fr.md`, `docs/en.md`, `docs/de.md` et `docs/es.md` (300 caractères minimum chacune) et la section `## [Unreleased]` de `CHANGELOG.md`.
- Avant chaque push : `npm run format`, `npm run lint` et `npm test`.
- Travailler sur une branche et ouvrir une pull request ; ne jamais pousser sur la branche principale.
