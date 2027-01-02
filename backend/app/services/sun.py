"""Sunset of a place and a day in its own clock time (NOAA's formula, good to about a minute)."""

import math
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

# The upper edge of the sun touches the horizon, seen through the air
SUNSET_ZENITH = math.radians(90.833)


def sunset(lat: float, lon: float, day: date, zone: str | None) -> int | None:
    """Minutes after local midnight; None without a time zone or where the sun does not set that day."""
    if not zone:
        return None
    try:
        tz = ZoneInfo(zone)
    except (KeyError, ValueError, OSError):  # a name this machine has no data for
        return None

    # Fraction of the year, in radians, around 18:00 local solar time
    year_days = 366 if day.year % 4 == 0 and (day.year % 100 != 0 or day.year % 400 == 0) else 365
    g = 2 * math.pi / year_days * (day.timetuple().tm_yday - 1 + (18 - lon / 15 - 12) / 24)
    equation = 229.18 * (
        0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g)
        - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g)
    )
    tilt = (
        0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g) - 0.006758 * math.cos(2 * g)
        + 0.000907 * math.sin(2 * g) - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g)
    )
    phi = math.radians(lat)
    cos_hour = math.cos(SUNSET_ZENITH) / (math.cos(phi) * math.cos(tilt)) - math.tan(phi) * math.tan(tilt)
    if not -1 <= cos_hour <= 1:
        return None
    utc_minutes = 720 - 4 * (lon - math.degrees(math.acos(cos_hour))) - equation
    local = (datetime(day.year, day.month, day.day, tzinfo=UTC) + timedelta(minutes=utc_minutes)).astimezone(tz)
    # Near the date line and far north the sunset of this day can fall just after midnight
    return round((local.replace(tzinfo=None) - datetime(day.year, day.month, day.day)).total_seconds() / 60)
