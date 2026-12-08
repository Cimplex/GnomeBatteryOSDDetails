# Battery OSD Details

A GNOME Shell extension that adds battery percentage and estimated remaining
time to the battery on-screen display. While charging, it shows the estimated
time until full. Estimates come from UPower and are shown when available.

When an MX Master 4 is connected, a separate rounded mouse frame appears above
the computer battery, with an MX-style icon and `50% · MX Master 4`.
The two frames have a compact gap, with the PC battery frame at the bottom.
The percentage comes from the Linux HID++ power supply when available, using
model names rather than a Bluetooth address or receiver slot number.

For USB Bolt receivers without kernel battery support, install **Solaar**
(tested with 1.1.20) and its normal hidraw access rules. The bundled Python 3
helper uses Solaar's `logitech_receiver` module to query connectivity and battery
only; it does not change mouse settings or require Solaar's GUI to be running.
Receiver reads run outside GNOME Shell's main thread at startup, every 30 seconds,
and when the battery OSD opens (at most once per five seconds). They have a
10-second timeout. The last reading may remain visible until the next refresh;
failed reads hide the mouse row. Missing Solaar leaves sysfs support available.
No mouse time estimate is shown.

Supports GNOME Shell 48, 49, 50, and 51 (tested on 51.1 headless).

## Install

```bash
./install.sh
```

Run it as your normal user, without `sudo`. Log out and back in so GNOME Shell
finds the extension, then turn it on:

```bash
gnome-extensions enable battery-osd-details@reuben.local
```

To remove it, run `./uninstall.sh`.

## Build a zip

```bash
./pack.sh
```

This writes `dist/battery-osd-details@reuben.local.shell-extension.zip`.
Install it with `gnome-extensions install --force <zip>`.

## Test

```bash
./check.sh
```

Runs syntax checks and the unit tests in `tests/`.
