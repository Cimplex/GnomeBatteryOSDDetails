"""Read MX Master 4 batteries through Solaar when the kernel lacks Bolt support.

Only queries device identity, connectivity and battery; never changes settings.
Run in a subprocess because HID++ requests may block or time out.
"""

import json
import logging
import re


def read_battery():
    from logitech_receiver import base, hidpp20, receiver
    from logitech_receiver.hidpp20_constants import SupportedFeature

    for info in base.receivers():
        connection = None
        try:
            connection = receiver.create_receiver(base, info)
            if connection is None:
                continue
            for device in connection:
                if not re.fullmatch(r"MX Master 4(?: .+)?", device.name, re.I):
                    continue
                if not device.ping():
                    continue
                result = hidpp20.Hidpp20().get_battery(
                    device, SupportedFeature.UNIFIED_BATTERY
                )
                if not isinstance(result, tuple):
                    continue
                level = result[1].level
                if isinstance(level, (int, float)) and 0 <= level <= 100:
                    return {"percentage": round(level)}
        except Exception as error:
            logging.debug("Could not read receiver battery: %s", error)
        finally:
            if connection is not None:
                connection.close()
    return None


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    try:
        print(json.dumps(read_battery()))
    except ImportError:
        print("null")
