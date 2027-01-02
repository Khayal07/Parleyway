"""Reads the common part of OpenStreetMap's opening_hours: "24/7", "Mo-Fr 08:00-20:00; Sa,Su off"."""

import re

DAYS = ("Mo", "Tu", "We", "Th", "Fr", "Sa", "Su")
_RULE = re.compile(r"^(?P<days>(?:(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)[-, ]*)*)(?P<times>.*)$")
_SPAN = re.compile(r"^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$")
_MONTH = re.compile(r"^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\d{4})\b")
DAY = 24 * 60


def _weekdays(spec: str) -> set[int]:
    days: set[int] = set()
    for part in filter(None, re.split(r"[, ]+", spec.strip())):
        first, _, last = part.partition("-")
        if first not in DAYS:
            continue  # holidays
        a, b = DAYS.index(first), DAYS.index(last) if last in DAYS else DAYS.index(first)
        days |= {(a + n) % 7 for n in range((b - a) % 7 + 1)}
    return days


def open_during(hours: str | None, weekday: int, start: int, end: int) -> bool | None:
    """Whether a place is open from `start` to `end` (minutes of that day; Monday is 0). None when the
    hours are not known or written in a way this does not read."""
    text = (hours or "").strip()
    if not text:
        return None
    if text == "24/7":
        return True
    if re.search(r"sunset|dusk", text):
        return False  # asked only about the evening
    answer: bool | None = None
    for rule in filter(None, (r.strip() for r in re.split(r"[;|]", text))):
        if _MONTH.match(rule):
            continue  # holidays and seasons: the plain rule is right on nearly every day
        found = _RULE.match(rule)
        days, times = _weekdays(found["days"]), found["times"].strip()
        if found["days"].strip() and weekday not in days:
            continue
        if times in ("off", "closed"):
            answer = False
            continue
        spans = [_SPAN.match(t.strip()) for t in times.split(",")]
        if not times or None in spans:
            return None
        answer = False
        for s in spans:
            a, b = int(s[1]) * 60 + int(s[2]), int(s[3]) * 60 + int(s[4])
            if a <= start and end <= (b if b > a else b + DAY):
                answer = True
    # Rules that say nothing about this day mean that it is closed
    return False if answer is None else answer
