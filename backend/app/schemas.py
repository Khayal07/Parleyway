import re
import uuid
from datetime import UTC, date, datetime, timedelta

from pydantic import BaseModel, EmailStr, Field, field_validator, model_validator

MAX_TRIP_DAYS = 7
MAX_DAYS_AHEAD = 731
# A drag can put every stop of a trip on one day
MAX_ITEMS_PER_EDIT_DAY = 50
MAX_PASSWORD_BYTES = 72
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
# Postgres cannot store NUL at all, and none of these belong in a place name
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]")
# Rows written before the reason became a short phrase still hold the provider's own error text
OLD_FALLBACK_RE = re.compile(r"(OpenRouter fallback .*?\))\. (?:Reason|Səbəb): .*", re.DOTALL)


def _one_line(text: str) -> str:
    return " ".join(CONTROL_RE.sub(" ", text).split())


def _names(raw: list[str]) -> list[str]:
    return [name[:80] for name in map(_one_line, raw) if name]


def public_content(agent: str, content: str) -> str:
    """Message text as it may be shown: old fallback notes lose the raw provider error."""
    return OLD_FALLBACK_RE.sub(r"\1.", content) if agent == "system" else content


class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8)

    @field_validator("password")
    @classmethod
    def check_length(cls, v):
        # bcrypt ignores everything after 72 bytes: refuse instead of cutting silently
        if len(v.encode()) > MAX_PASSWORD_BYTES:
            raise ValueError("invalid_password")
        return v


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(max_length=200)


class TokenOut(BaseModel):
    token: str
    email: str


class TripCreate(BaseModel):
    city: str = Field(min_length=2, max_length=100)
    start_date: date
    end_date: date
    budget: float = Field(gt=0, le=10_000_000)
    currency: str = Field(default="USD", pattern="^[A-Z]{3}$")
    travelers: int = Field(default=1, ge=1, le=20)
    interests: list[str] = Field(default_factory=list, max_length=10)
    must_visit: list[str] = Field(default_factory=list, max_length=5)
    avoid: list[str] = Field(default_factory=list, max_length=5)
    pace: str = Field(default="normal", pattern="^(relaxed|normal|intense)$")
    language: str = Field(default="en", pattern="^(az|en)$")
    # Local flight times, "HH:MM"; optional
    arrival_time: str | None = None
    departure_time: str | None = None

    @field_validator("arrival_time", "departure_time", mode="before")
    @classmethod
    def check_time(cls, v):
        if v is None or (isinstance(v, str) and not v.strip()):
            return None
        if not isinstance(v, str) or not TIME_RE.match(v.strip()):
            raise ValueError("invalid_time")
        return v.strip()

    @model_validator(mode="after")
    def check_dates(self):
        if self.end_date < self.start_date:
            raise ValueError("end_before_start")
        if (self.end_date - self.start_date).days + 1 > MAX_TRIP_DAYS:
            raise ValueError("trip_too_long")
        # Yesterday in UTC is still today somewhere on Earth
        today = datetime.now(UTC).date()
        if self.start_date < today - timedelta(days=1):
            raise ValueError("trip_in_past")
        if self.end_date > today + timedelta(days=MAX_DAYS_AHEAD):
            raise ValueError("trip_too_far")
        # Same-day trip: you can't fly out before you land ("HH:MM" compares as text)
        if (
            self.start_date == self.end_date
            and self.arrival_time and self.departure_time
            and self.arrival_time >= self.departure_time
        ):
            raise ValueError("arrival_after_departure")
        # Yer/maraq siyahıları: boşları at, hər adı 80 simvola kəs (POI kateqoriya axtarışı client
        # təmizliyindən asılı qalmasın)
        # Whitespace (newlines, tabs) collapses to single spaces: these strings go into LLM prompts
        self.city = _one_line(self.city)
        if len(self.city) < 2:
            raise ValueError("invalid_input")
        self.must_visit = _names(self.must_visit)
        self.avoid = _names(self.avoid)
        self.interests = _names(self.interests)
        return self


class AgentMessageOut(BaseModel):
    id: int
    agent: str
    round: int
    role: str
    content: str
    payload: dict | None = None
    created_at: datetime

    model_config = {"from_attributes": True}

    @model_validator(mode="after")
    def hide_provider_errors(self):
        self.content = public_content(self.agent, self.content)
        return self


class ItineraryDayUpdate(BaseModel):
    day: int = Field(ge=1)
    items: list[str] = Field(max_length=MAX_ITEMS_PER_EDIT_DAY)

    @model_validator(mode="after")
    def check_names(self):
        if any(len(name) > 200 for name in self.items):
            raise ValueError("invalid_input")
        return self


class ItineraryUpdate(BaseModel):
    days: list[ItineraryDayUpdate] = Field(min_length=1, max_length=10)


class ItineraryOut(BaseModel):
    days: list
    total_cost: float
    lodging: dict | None = None

    model_config = {"from_attributes": True}


class TripOut(BaseModel):
    id: uuid.UUID
    city: str
    start_date: date
    end_date: date
    budget: float
    currency: str
    travelers: int
    interests: list
    must_visit: list | None = None
    avoid: list | None = None
    pace: str = "normal"
    arrival_time: str | None = None
    departure_time: str | None = None
    language: str
    status: str
    created_at: datetime

    model_config = {"from_attributes": True}


class TripListItem(TripOut):
    # Summary of the finished plan for the trips list (None while planning or after a failure)
    total_cost: float | None = None
    stops: int | None = None


class ShareOut(BaseModel):
    token: str


class StreamTicketOut(BaseModel):
    ticket: str


class TripDetail(TripOut):
    messages: list[AgentMessageOut] = []
    itinerary: ItineraryOut | None = None
    # Owner view only: whether a public share link is currently on
    shared: bool = False
