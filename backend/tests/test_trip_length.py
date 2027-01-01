from datetime import date, timedelta

import pytest
from pydantic import ValidationError

from app.schemas import MAX_TRIP_DAYS, TripCreate

START = date.today() + timedelta(days=30)


def _trip(days: int) -> TripCreate:
    return TripCreate(city="Rome", start_date=START, end_date=START + timedelta(days=days - 1), budget=500)


def test_longest_supported_trip_is_accepted():
    assert MAX_TRIP_DAYS == 7
    assert _trip(MAX_TRIP_DAYS).end_date == START + timedelta(days=6)


def test_one_day_over_the_limit_is_rejected():
    with pytest.raises(ValidationError):
        _trip(MAX_TRIP_DAYS + 1)
