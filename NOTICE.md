# EmberChute modifications

EmberChute is a modified version of **FreeFall 800 v0.3.2** (commit `cdc3486`, https://gitlab.com/prbs23/freefall_800),
distributed under the GNU GPL v3 (see LICENSE). As GPL-3.0 section 5(a) requires, this file lists what was changed and when.

| Date | Change |
|---|---|
| 2026-12-11 | Optional API password on all `/api/` routes (`src/network/http.rs`, `src/network/http/config.rs`, `src/device_config.rs`, `src/nvs.rs`); the web UI and `ota.sh` send it. |
| 2026-12-11 | Recovery build (`FREEFALL_RESET_API_PASSWORD=1`) that erases a stored API password at boot. |
| 2026-12-11 | Backup hotspot: private password, off switch, and automatic return to home Wi-Fi (`src/network/l1.rs`, config/NVS fields). |
| 2026-12-12 | Reproducible build: committed `Cargo.lock` pinned to crate versions from the 0.3.2 release, `build-docker.sh`, `ota.sh --locked`. |
| 2026-12-12 | Branding: the display name is "EmberChute <model>" and there is a new favicon. Network names (`freefall800.local`, `freefall_800_*` hotspot) are unchanged for compatibility. |
| 2026-12-12 | Added the EmberChute Android app (`app/`) and brand assets (`docs/brand/`). |
| 2026-12-12 | Backup hotspot: a phone that joins (DHCP lease) holds it for 10 minutes even if it never loads a page (`src/network/dhcp.rs`, `src/network/l1.rs`); `OPTIONS` answered on every API route. |
| 2026-12-12 | App: Grill rescue screen that joins the backup hotspot as an app-only network (`app/android/GrillPlugin.java`, `app/www/`). |
| 2026-12-12 | App: iPhone version in progress (`app/ios/`: Swift Grill plugin, build script). |

The original FreeFall README is kept as `README-FreeFall.md`, unchanged except for a note at the top.
