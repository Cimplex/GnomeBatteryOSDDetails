import Gio from 'gi://Gio';

import {
    Extension,
    InjectionManager,
} from 'resource:///org/gnome/shell/extensions/extension.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';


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


export default class BatteryOsdDetailsExtension extends Extension {
    enable() {
        this._battery = new BatteryModel();
        this._injections = new InjectionManager();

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
         *   show(monitorIndex, icon, label, level, maxLevel)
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

        this._battery?.destroy();
        this._battery = null;
    }
}

