"""The sunset of a city and the opening hours of OpenStreetMap."""

from datetime import date

import pytest

from app.services.hours import open_during
from app.services.sun import sunset

FRIDAY, SUNDAY = 4, 6
EVENING = (18 * 60, 19 * 60)


# Times from Open-Meteo for 8 January 2027 and the published ones for midsummer
@pytest.mark.parametrize("lat, lon, zone, day, expected", [
    (41.8933, 12.4829, "Europe/Rome", date(2027, 1, 8), "16:55"),
    (40.3755, 49.8328, "Asia/Baku", date(2027, 1, 8), "17:31"),
    (35.6769, 139.7639, "Asia/Tokyo", date(2027, 1, 8), "16:43"),
    (34.05, -118.24, "America/Los_Angeles", date(2027, 1, 8), "17:00"),
    (-36.85, 174.76, "Pacific/Auckland", date(2027, 1, 8), "20:43"),
    (41.8933, 12.4829, "Europe/Rome", date(2027, 6, 21), "20:48"),  # summer time
])
def test_sunset(lat, lon, zone, day, expected):
    h, m = map(int, expected.split(":"))
    assert abs(sunset(lat, lon, day, zone) - (h * 60 + m)) <= 2


def test_no_sunset_to_tell():
    assert sunset(69.65, 18.96, date(2027, 6, 21), "Europe/Oslo") is None  # midnight sun
    assert sunset(69.65, 18.96, date(2027, 12, 21), "Europe/Oslo") is None  # polar night
    assert sunset(41.9, 12.5, date(2027, 1, 8), None) is None
    assert sunset(41.9, 12.5, date(2027, 1, 8), "Nowhere/City") is None


@pytest.mark.parametrize("hours, weekday, answer", [
    ("24/7", FRIDAY, True),
    ("Mo-Su 07:00-18:00", FRIDAY, False),
    ("Mo-Su 07:00-22:00", FRIDAY, True),
    ("08:00-20:00", FRIDAY, True),
    ("Mo-Fr 08:00-20:00", SUNDAY, False),
    ("Mo-Sa 08:00-20:00; Su off", SUNDAY, False),
    ("Mo,Fr 10:00-12:00,17:00-23:00", FRIDAY, True),
    ("Fr-Mo 17:00-02:00", SUNDAY, True),
    ("sunrise-sunset", FRIDAY, False),
    ("Mo-Su 09:30-19:30; Dec 24,31 09:30-14:00; Jan 01 off", FRIDAY, True),
    ("Day and Night", FRIDAY, None),
    ("", FRIDAY, None),
    (None, FRIDAY, None),
])
def test_opening_hours(hours, weekday, answer):
    assert open_during(hours, weekday, *EVENING) is answer
