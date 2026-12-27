# Third-party notices

## 叠号 / Multi-Agent Account Manager

- Upstream: https://github.com/ldjx7/multi-agent-account-manager
- License: Apache License 2.0 (see `app/LICENSE`)
- Base commit used: `d3a228e` (v0.9.0, 2026-12-16)
- Usage: the account center and desktop shell under `app/` are derived from this project.
- Modifications:
  - added `app/src/extensions/local/index.ts` (command center tab)
  - relaxed `frame-src` in `app/src-tauri/tauri.conf.json` to allow the embedded control plane
  - removed the ignore of `src/extensions/local/` in `app/.gitignore`
- This project is an independent repository and does not track the upstream remote.

## Other dependencies

- Electron / electron-builder: MIT (used only by the optional lightweight desktop shell)
- Node.js built-in modules: used by the VPS control plane
- DSH (@deepseek-ai/dsh): installed separately on the VPS; see its license at installation time
- Android build uses the Android SDK command-line tools; the APK includes no third-party runtime libraries

## Cloud office 3D scene assets

- Three.js r188 — MIT; see `public/vendor/LICENSE-three.txt`. The offline bundle
  `public/vendor/office-three.js` is built from the locally supplied Three.js
  package and exports the scene classes used by the cloud office.
- rocketbox-threejs 0.3.0 — MIT; see `public/vendor/LICENSE-rocketbox-threejs.txt`.
- Microsoft Rocketbox avatars and animation clips — MIT, Copyright (c) 2020
  Microsoft; see `public/assets/rocketbox/LICENSE-ROCKETBOX.md` and
  `public/assets/rocketbox/CREDITS.md`.
- Kenney Furniture Kit 2.0 (`desk`, `chairDesk`, `loungeDesignSofa`,
  `bookcaseOpenLow`, `lampRoundFloor`, `pottedPlant`) — CC0-1.0, created by
  Kenney (www.kenney.nl); see `public/assets/furniture/LICENSE-Kenney-Furniture.txt`.
  The six GLB files were verified byte-for-byte against the SHA-256 entries in
  openPlan3D's public `docs/furniture-provenance.json` source manifest before
  being added under `public/assets/furniture/`.
