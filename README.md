<p align="center"><img src="docs/brand/banner.png" alt="EmberChute" width="800"></p>

**EmberChute** is firmware and a phone app (Android, with iPhone in testing) for Masterbuilt Gravity Series charcoal grills (560 / 800 / 1150 / XT).
The firmware is a fork of [FreeFall 800](https://gitlab.com/prbs23/freefall_800) by prbs23. It adds security hardening for
the grill's local network API and its backup Wi-Fi hotspot. Everything else is FreeFall 0.3.2, unchanged.

> **Unofficial fork.** EmberChute is not made by, supported by or endorsed by the FreeFall author or by Masterbuilt.
> "Masterbuilt" and "Gravity Series" are their owners' trademarks and are used here only to say which grills this runs on.
> Report EmberChute problems [here](../../issues), not to FreeFall.

> **Status: beta.** The firmware builds reproducibly and passes the simulator test suite (178 tests). On a real Gravity 800
> controller, the API password, recovery build, password-protected updates and the backup
> hotspot have been tested and work, and it ran for two hours on the bench without a restart. It has now done its first real cook: a little over an hour without a restart, including 28 minutes at a 400°F
> setpoint that averaged 402°F (97% of readings within 10°F) on the default fan tuning. That is one cook on one grill. Not yet tested in a cook:
> meat probes, long low-and-slow cooks, and other grill models. FreeFall's own warning still applies:
> don't expose the grill to the internet, and you flash at your own risk.

**[Download the Android app and Gravity 800 firmware](../../releases)**, with install steps.

## Why

Stock FreeFall trusts the local network completely:

- **Anyone on your Wi-Fi can control the grill and install firmware on it.** The `/api/` has no authentication.
- **The backup hotspot uses a published password.** When the grill loses home Wi-Fi for 60 seconds (a router reboot, a power cut), it opens its own hotspot,
  `freefall_800_XXXXXX`. The password is in the README, and the hotspot stays up until the grill restarts. Anyone nearby can join it, control the grill,
  and flash their own firmware. That firmware could read your home Wi-Fi password from the grill's flash, where it is not encrypted.

## What EmberChute adds

| Feature | What it does | Default |
|---|---|---|
| **API password** | When set, every `/api/` request needs `Authorization: Bearer <password>`, including firmware updates. Wrong or missing passwords get `401` after a 400 ms delay. The comparison is constant-time. The grill's own web page asks for the password once. | Off |
| **Private hotspot password** | The backup hotspot uses your own WPA2 password instead of the published one. | Published default |
| **Hotspot off switch** | Never open a backup hotspot. The grill keeps retrying home Wi-Fi instead. | Hotspot on |
| **Back home on its own** | From the backup hotspot, the grill retries home Wi-Fi after 5 minutes, once nobody has used the hotspot for 3 minutes and no phone has joined it for 10. Stock FreeFall stays on the hotspot until it restarts. | Always on |
| **Recovery build** | A special image that erases a forgotten API password on boot (flash over USB). | n/a |

Until you set these, EmberChute behaves exactly like FreeFall 0.3.2. Its settings, network name (`freefall800.local`) and hotspot name are
unchanged, so the [Home Assistant FreeFall integration](https://gitlab.com/prbs23/freefall_800_ha_integration) and existing apps keep working.
(The Home Assistant integration can't send an API password yet, so leave the API password off if you use it.)

The new settings are fields on `GET`/`POST /api/config`. See [doc/api.md](doc/api.md#emberchute-additions).

## The app

<img src="docs/brand/logo-512.png" alt="EmberChute app icon" width="96" align="right">

[`app/`](app) is an Android app that talks to the grill directly over Wi-Fi, or from away from home over a VPN such as Tailscale. It works with
**both** stock FreeFall and EmberChute firmware:

- Live pit and probe temperatures, set temperature, timer, fan pause and power.
- Cook logging that keeps running in the background with the screen off. Alerts for probe targets, pit drift, the timer and a lost connection.
- Finds the grill on the network by itself.
- Grill settings: door switch, display, which sensor the fan follows, and fan tuning (PID).
- On EmberChute firmware: Settings to set the grill's API password and the backup hotspot's password or off switch.
- **Grill rescue (experimental, not working yet on the phones tested)**: when the grill is off your Wi-Fi (new router, new password, outage), the app joins the grill's hotspot itself and lets you pick a network. Phone browsers often can't reach the hotspot page, because Android keeps traffic on mobile data when a Wi-Fi network has no internet. Needs Android 10 or newer. An always-on VPN set to block connections without the VPN stops it (and any browser) reaching the hotspot: turn the VPN off for a minute.

### Screenshots

Android and iPhone use the same screens. These were taken in a browser at phone size, with a simulated grill and a made-up cook.

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/grill.png" alt="Live pit temperature, fan, timer and probes" width="250"><br>Live view</td>
    <td align="center"><img src="docs/screenshots/probes-graph.png" alt="Probe targets with time estimates, and the temperature graph" width="250"><br>Probes and graph</td>
    <td align="center"><img src="docs/screenshots/cook-detail.png" alt="A saved cook with its graph, stats and rating" width="250"><br>Finished cook</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/cooks.png" alt="List of saved cooks" width="250"><br>Cook log</td>
    <td align="center"><img src="docs/screenshots/settings.png" alt="Grill settings: door switch, display and units" width="250"><br>Grill settings</td>
    <td align="center"><img src="docs/screenshots/temperature-control.png" alt="Sensor source and fan tuning" width="250"><br>Temperature control</td>
  </tr>
</table>

### Get the app

Download the APK from [Releases](../../releases), or build it with [`app/build-android.sh`](app/build-android.sh). An iPhone version is in progress: [`app/ios/`](app/ios) (`EC_MAC=user@your-mac app/ios/build.sh`) runs and connects on an iPhone, but cook logging, alerts and Grill rescue aren't tested there yet. On iPhone, cook logging and alerts only run while the app is open (iOS pauses apps in the background), so the screen stays on during a cook. [`app/mock/mockgrill.py`](app/mock/mockgrill.py) is a fake grill for testing without one.

## Install the firmware

EmberChute installs like any FreeFall update. Settings, calibration and Wi-Fi are kept.

1. If your grill already runs FreeFall, open its web page → **Firmware** and upload `emberchute_gravity_800.ota.bin` from [Releases](../../releases) (Gravity 800 only), or run `./ota.sh <grill-address>`.
2. If it still runs Masterbuilt's firmware, follow FreeFall's USB flashing steps in [README-FreeFall.md](README-FreeFall.md#flashing-firmware).
3. Then set your passwords, from the app or with `POST /api/config`.

After an update over Wi-Fi, FreeFall waits up to 30 seconds for a pit temperature and a network connection, and **rolls back by itself**
if it doesn't get them. On a bench controller with no thermocouple connected, every update will therefore roll back after 30 seconds. That's expected.

To go back to stock, install any FreeFall image the same way.

## Build

```bash
./build-docker.sh gravity_800
```

This builds inside `espressif/idf-rust:esp32_1.95.0.0`, the image FreeFall's CI uses, with the committed `Cargo.lock`, which pins crate versions to
what FreeFall 0.3.2 was released with. **Please don't build with a newer toolchain or `cargo update`.** A build made that way
boot-looped on real hardware before it got far enough to roll back. Recovering took a USB reflash.

Tests run in the simulator:

```bash
cargo sim-test
```

## Credits and license

- Firmware: [FreeFall 800](https://gitlab.com/prbs23/freefall_800) © prbs23 and contributors ([CONTRIBUTORS.md](CONTRIBUTORS.md)).
  Hardware reverse engineering: [prbs23's write-up](https://www.prbs23.com/blog/posts/reverse-engineering-gravity-800/).
- EmberChute changes are listed in [NOTICE.md](NOTICE.md).
- License: **GPL-3.0**, the same as FreeFall ([LICENSE](LICENSE)). The Montserrat font in `docs/brand/fonts` is under the SIL Open Font License.

## AI use

Following FreeFall's policy: the EmberChute changes were written with an AI assistant (Claude). They were reviewed and tested on real hardware by the
maintainer, who takes responsibility for them.
