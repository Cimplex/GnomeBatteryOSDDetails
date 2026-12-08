import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {
    Extension,
    InjectionManager,
} from 'resource:///org/gnome/shell/extensions/extension.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as OsdWindow from 'resource:///org/gnome/shell/ui/osdWindow.js';


const DEBUG = false;

const UPOWER_BUS_NAME = 'org.freedesktop.UPower';
const UPOWER_DISPLAY_DEVICE_PATH =
    '/org/freedesktop/UPower/devices/DisplayDevice';

const UPOWER_DEVICE_XML = `
<node>
  <interface name="org.freedesktop.UPower.Device">
    <property name="Type" type="u" access="read"/>
    <property name="State" type="u" access="read"/>
    <property name="Percentage" type="d" access="read"/>
    <property name="TimeToEmpty" type="x" access="read"/>
    <property name="TimeToFull" type="x" access="read"/>
    <property name="IsPresent" type="b" access="read"/>
    <property name="IconName" type="s" access="read"/>
  </interface>
</node>
`;

const UPowerDeviceProxy =
    Gio.DBusProxy.makeProxyWrapper(UPOWER_DEVICE_XML);


/**
 * org.freedesktop.UPower.Device.State
 *
 * https://upower.freedesktop.org/docs/Device.html
 */
const BatteryState = Object.freeze({
    UNKNOWN: 0,
    CHARGING: 1,
    DISCHARGING: 2,
    EMPTY: 3,
    FULLY_CHARGED: 4,
    PENDING_CHARGE: 5,
    PENDING_DISCHARGE: 6,
});


function logDebug(message) {
    if (DEBUG)
        console.debug(`Battery OSD Details: ${message}`);
}


function toSafeNumber(value) {
    /*
     * Depending on the GJS and GLib versions, D-Bus int64 values may be
     * represented as either JavaScript numbers or bigints.
     */
    if (typeof value === 'bigint') {
        if (value <= 0n)
            return 0;

        const maximum = BigInt(Number.MAX_SAFE_INTEGER);

        return Number(value > maximum ? maximum : value);
    }

    const number = Number(value);

    if (!Number.isFinite(number) || number < 0)
        return 0;

    return number;
}


function formatDuration(totalSeconds) {
    const seconds = toSafeNumber(totalSeconds);

    /*
     * UPower uses zero when no time estimate is currently available.
     */
    if (seconds < 60)
        return null;

    const totalMinutes = Math.round(seconds / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    if (hours === 0)
        return `${minutes} min`;

    if (minutes === 0)
        return `${hours} h`;

    return `${hours} h ${minutes} min`;
}


function getIconNames(icon) {
    if (!icon)
        return [];

    const names = [];

    /*
     * Gio.ThemedIcon exposes get_names(). Avoid instanceof checks against
     * Gio.Icon because Gio.Icon is an interface rather than a normal JS
     * constructor on some GJS versions.
     */
    try {
        if (typeof icon.get_names === 'function') {
            const themedIconNames = icon.get_names();

            if (themedIconNames) {
                for (const name of themedIconNames)
                    names.push(String(name).toLowerCase());
            }
        }
    } catch (error) {
        logDebug(`Could not read themed icon names: ${error}`);
    }

    /*
     * Other Gio.Icon implementations may only provide to_string().
     */
    try {
        if (typeof icon.to_string === 'function') {
            const serialized = icon.to_string();

            if (serialized)
                names.push(String(serialized).toLowerCase());
        }
    } catch (error) {
        logDebug(`Could not serialize icon: ${error}`);
    }

    return names;
}


function looksLikeIcon(value) {
    return value !== null &&
        typeof value === 'object' &&
        (
            typeof value.get_names === 'function' ||
            typeof value.to_string === 'function'
        );
}


function isBatteryIcon(icon) {
    const names = getIconNames(icon);

    return names.some(name =>
        name.includes('battery') ||
        name.includes('power-profile')
    );
}


function describeArgument(argument, index) {
    try {
        if (argument === null)
            return `${index}=null`;

        if (argument === undefined)
            return `${index}=undefined`;

        if (typeof argument?.to_string === 'function')
            return `${index}=${argument.to_string()}`;

        return `${index}=${String(argument)}`;
    } catch {
        return `${index}=<unprintable>`;
    }
}


class BatteryModel {
    constructor() {
        this._proxy = null;
        this._ready = false;
        this._destroyed = false;

        this._proxy = new UPowerDeviceProxy(
            Gio.DBus.system,
            UPOWER_BUS_NAME,
            UPOWER_DISPLAY_DEVICE_PATH,
            (proxy, error) => {
                if (this._destroyed)
                    return;

                if (error) {
                    console.error(
                        `Battery OSD Details: UPower proxy failed: ${error}`
                    );
                    return;
                }

                this._ready = true;
                logDebug('UPower proxy is ready');
            }
        );
    }

    getLabel() {
        if (this._destroyed || !this._ready || !this._proxy)
            return null;

        if (!this._proxy.IsPresent)
            return null;

        const rawPercentage = Number(this._proxy.Percentage);

        if (!Number.isFinite(rawPercentage))
            return null;

        const percentage = Math.round(
            Math.max(0, Math.min(100, rawPercentage))
        );

        const state = Number(this._proxy.State);

        switch (state) {
        case BatteryState.CHARGING:
        case BatteryState.PENDING_CHARGE: {
            const remaining = formatDuration(this._proxy.TimeToFull);

            return remaining
                ? `${percentage}% · ${remaining} until full`
                : `${percentage}% · Charging`;
        }

        case BatteryState.DISCHARGING:
        case BatteryState.PENDING_DISCHARGE: {
            const remaining = formatDuration(this._proxy.TimeToEmpty);

            return remaining
                ? `${percentage}% · ${remaining} remaining`
                : `${percentage}%`;
        }

        case BatteryState.FULLY_CHARGED:
            return `${percentage}% · Fully charged`;

        case BatteryState.EMPTY:
            return `${percentage}% · Empty`;

        case BatteryState.UNKNOWN:
        default:
            return `${percentage}%`;
        }
    }

    destroy() {
        this._destroyed = true;
        this._ready = false;

        if (this._proxy) {
            try {
                this._proxy.run_dispose();
            } catch (error) {
                logDebug(`Could not dispose UPower proxy: ${error}`);
            }
        }

        this._proxy = null;
    }
}


// Read on each battery OSD opening so reconnects and changing HID++ device
// numbers are handled without polling or depending on a Bluetooth address.
function getMx4Battery(rootPath = '/sys/class/power_supply') {
    let entries;
    try {
        entries = Gio.File.new_for_path(rootPath).enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NONE, null
        );
        let entry;
        while ((entry = entries.next_file(null))) {
            try {
                const path = GLib.build_filenamev([
                    rootPath, entry.get_name(), 'uevent',
                ]);
                const [ok, bytes] = GLib.file_get_contents(path);
                if (!ok)
                    continue;

                const properties = Object.fromEntries(
                    new TextDecoder().decode(bytes).trim().split('\n')
                        .map(line => {
                            const separator = line.indexOf('=');
                            return [line.slice(0, separator), line.slice(separator + 1)];
                        })
                );
                const model = properties.POWER_SUPPLY_MODEL_NAME ?? '';
                if (!/^MX Master 4(?: .+)?$/i.test(model.trim()) ||
                    properties.POWER_SUPPLY_ONLINE === '0' ||
                    properties.POWER_SUPPLY_PRESENT === '0')
                    continue;

                const capacity = properties.POWER_SUPPLY_CAPACITY;
                if (capacity === undefined || capacity.trim() === '')
                    continue;
                const percentage = Number(capacity);
                if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100)
                    continue;

                return {percentage: Math.round(percentage)};
            } catch (error) {
                // A mouse may disconnect between enumeration and reading.
                logDebug(`Could not read mouse battery: ${error}`);
            }
        }
    } catch (error) {
        logDebug(`Could not enumerate power supplies: ${error}`);
    } finally {
        entries?.close(null);
    }
    return null;
}


class MouseBatteryModel {
    constructor(helperPath, onChanged) {
        this._helperPath = helperPath;
        this._onChanged = onChanged;
        this._battery = null;
        this._lastRefresh = -Infinity;
        this._lastReading = -Infinity;
        this._process = null;
        this._timeoutId = 0;
        this._destroyed = false;
        this.refresh();
        this._pollId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    getBattery() {
        const battery = getMx4Battery();
        if (battery)
            return battery;
        this.refresh();
        return GLib.get_monotonic_time() - this._lastReading < 35 * 1000000
            ? this._battery : null;
    }

    refresh() {
        const now = GLib.get_monotonic_time();
        if (this._destroyed || this._process || now - this._lastRefresh < 5 * 1000000)
            return;
        this._lastRefresh = now;
        try {
            this._process = Gio.Subprocess.new(
                ['python3', this._helperPath],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
            this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 10, () => {
                this._timeoutId = 0;
                this._process?.force_exit();
                return GLib.SOURCE_REMOVE;
            });
            this._process.communicate_utf8_async(null, null, (process, result) => {
                let battery = null;
                try {
                    const [ok, output] = process.communicate_utf8_finish(result);
                    if (ok && process.get_successful()) {
                        const value = JSON.parse(output);
                        if (typeof value?.percentage === 'number' &&
                            Number.isFinite(value.percentage) &&
                            value.percentage >= 0 && value.percentage <= 100)
                            battery = {percentage: Math.round(value.percentage)};
                    }
                } catch (error) {
                    logDebug(`Receiver battery query failed: ${error}`);
                }
                if (this._destroyed)
                    return;
                if (this._timeoutId)
                    GLib.source_remove(this._timeoutId);
                this._timeoutId = 0;
                this._process = null;
                this._battery = battery;
                this._lastReading = GLib.get_monotonic_time();
                this._onChanged();
            });
        } catch (error) {
            this._battery = null;
            logDebug(`Could not start receiver battery helper: ${error}`);
        }
    }

    destroy() {
        this._destroyed = true;
        GLib.source_remove(this._pollId);
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = 0;
        this._process?.force_exit();
        this._process = null;
        this._onChanged = null;
    }
}


class MouseBatterySections {
    constructor(icon, model) {
        this._icon = icon;
        this._model = model;
        this._windows = new Map();
    }

    update(window) {
        const battery = isBatteryIcon(window._icon?.gicon)
            ? this._model.getBattery() : null;
        let sections = this._windows.get(window);
        if (!battery) {
            if (sections)
                this._restore(window, sections);
            return;
        }

        // Fail safely if a future Shell version changes the OSD hierarchy.
        if (!window._hbox || (!sections && window._hbox.get_parent() !== window))
            return;

        if (!sections) {
            const stack = new St.BoxLayout({
                style: 'spacing: 8px;',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
            });
            const row = new St.BoxLayout({
                style_class: 'osd-window',
                // Keep the PC frame's native bottom margin below the stack.
                style: 'margin-bottom: 0;',
                x_expand: true,
            });
            row.add_child(new St.Icon({
                gicon: this._icon,
                icon_size: 32,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const label = new St.Label({
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.add_child(label);
            window.remove_child(window._hbox);
            stack.add_child(row);
            stack.add_child(window._hbox);
            window.add_child(stack);
            const destroyId = window.connect('destroy', () => {
                this._windows.delete(window);
            });
            sections = {stack, row, label, destroyId};
            this._windows.set(window, sections);
        }

        sections.label.text = `${battery.percentage}% · MX Master 4`;
        sections.row.show();
    }

    _restore(window, {stack, destroyId}) {
        window.disconnect(destroyId);
        stack.remove_child(window._hbox);
        window.remove_child(stack);
        window.add_child(window._hbox);
        stack.destroy();
        this._windows.delete(window);
    }

    destroy() {
        for (const [window, sections] of this._windows)
            this._restore(window, sections);
    }
}


export default class BatteryOsdDetailsExtension extends Extension {
    enable() {
        this._battery = new BatteryModel();
        this._injections = new InjectionManager();
        this._mouseBattery = new MouseBatteryModel(
            this.dir.get_child('mouse-battery.py').get_path(), () => {
                for (const window of Main.osdWindowManager?._osdWindows ?? []) {
                    if (window?.visible)
                        this._mouseSections?.update(window);
                }
            }
        );
        this._mouseSections = new MouseBatterySections(
            new Gio.FileIcon({file: this.dir.get_child('mx-master-4-symbolic.svg')}),
            this._mouseBattery
        );
        const extension = this;
        this._injections.overrideMethod(
            OsdWindow.OsdWindow.prototype, 'show', originalMethod => {
                return function (...args) {
                    try {
                        extension._mouseSections.update(this);
                    } catch (error) {
                        console.error(`Battery OSD Details: mouse section failed: ${error}`);
                    }
                    return originalMethod.call(this, ...args);
                };
            }
        );

        const manager = Main.osdWindowManager;

        if (!manager) {
            console.error(
                'Battery OSD Details: Main.osdWindowManager is unavailable'
            );
            return;
        }

        const prototype = Object.getPrototypeOf(manager);

        /*
         * GNOME versions expose different combinations of these methods.
         * Patch every available entry point rather than selecting one based
         * on a hard-coded Shell version.
         */
        const candidateMethods = [
            'show',
            'showOne',
            'showAll',
        ];

        let patchedMethodCount = 0;

        for (const methodName of candidateMethods) {
            if (typeof prototype[methodName] !== 'function')
                continue;

            this._patchShowMethod(prototype, methodName);
            patchedMethodCount++;

            logDebug(`Patched OsdWindowManager.${methodName}()`);
        }

        if (patchedMethodCount === 0) {
            console.error(
                'Battery OSD Details: no supported OSD methods were found'
            );
        }
    }

    _patchShowMethod(prototype, methodName) {
        const extension = this;

        this._injections.overrideMethod(
            prototype,
            methodName,
            originalMethod => {
                return function (...args) {
                    if (DEBUG) {
                        logDebug(
                            `${methodName}(${args
                                .map(describeArgument)
                                .join(', ')})`
                        );
                    }

                    const modifiedArgs =
                        extension._replaceBatteryLabel(methodName, args);

                    return originalMethod.call(this, ...modifiedArgs);
                };
            }
        );
    }

    _replaceBatteryLabel(methodName, originalArgs) {
        /*
         * Do not mutate the argument array received from GNOME Shell.
         */
        const args = [...originalArgs];

        /*
         * The icon argument index differs between OSD methods and GNOME
         * releases. Locate it structurally rather than relying on a fixed
         * argument position.
         */
        const iconIndex = args.findIndex(argument =>
            looksLikeIcon(argument) && isBatteryIcon(argument)
        );

        if (iconIndex < 0)
            return args;

        const label = this._battery?.getLabel();

        if (!label)
            return args;

        /*
         * Current GNOME OSD signatures place the label immediately after
         * the icon:
         *
         *   show(monitorIndex, icon, label, level, maxLevel)   (48-50)
         *   show(icon, label, levels)                          (51+)
         *   showOne(monitorIndex, icon, label, level, maxLevel)
         *   showAll(icon, label, level, maxLevel)
         *
         * Check the observed value before replacing it so an unexpected
         * future signature fails safely.
         */
        const labelIndex = iconIndex + 1;

        if (labelIndex >= args.length) {
            console.warn(
                `Battery OSD Details: ${methodName}() has no label argument ` +
                'after its battery icon'
            );

            return args;
        }

        const existingLabel = args[labelIndex];

        if (
            existingLabel !== null &&
            existingLabel !== undefined &&
            typeof existingLabel !== 'string'
        ) {
            console.warn(
                `Battery OSD Details: unexpected ${methodName}() OSD ` +
                `signature; argument ${labelIndex} is ` +
                `${typeof existingLabel}`
            );

            return args;
        }

        logDebug(
            `${methodName}(): replacing battery label with "${label}"`
        );

        args[labelIndex] = label;

        return args;
    }

    disable() {
        this._injections?.clear();
        this._injections = null;

        this._mouseSections?.destroy();
        this._mouseSections = null;

        this._mouseBattery?.destroy();
        this._mouseBattery = null;

        this._battery?.destroy();
        this._battery = null;
    }
}

