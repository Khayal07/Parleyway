import re
import uuid
from datetime import date, datetime

from pydantic import BaseModel, EmailStr, Field, field_validator, model_validator

MAX_TRIP_DAYS = 7
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def _one_line(text: str) -> str:
    return " ".join(text.split())


class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=100)


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(max_length=200)


class TokenOut(BaseModel):
    token: str
    email: str


class UserOut(BaseModel):
    id: uuid.UUID
    email: str
    created_at: datetime

    model_config = {"from_attributes": True}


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
        self.must_visit = [_one_line(s)[:80] for s in self.must_visit if s and s.strip()]
        self.avoid = [_one_line(s)[:80] for s in self.avoid if s and s.strip()]
        self.interests = [_one_line(s)[:80] for s in self.interests if s and s.strip()]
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


class ItineraryDayUpdate(BaseModel):
    day: int = Field(ge=1)
    items: list[str] = Field(max_length=10)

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
