# Battery OSD Details

A GNOME Shell extension that adds battery percentage and estimated remaining
time to the battery on-screen display. While charging, it shows the estimated
time until full. Estimates come from UPower and are shown when available.

Supports GNOME Shell 48, 49, and 50.

## Install

From this directory, package and install the extension:

```bash
gnome-extensions pack --force .
gnome-extensions install --force battery-osd-details@reuben.local.shell-extension.zip
```

Log out and back in, then enable it:

```bash
gnome-extensions enable battery-osd-details@reuben.local
```

To disable it:

```bash
gnome-extensions disable battery-osd-details@reuben.local
```
