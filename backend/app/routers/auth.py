import asyncio

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import burn_password_check, create_token, hash_password, verify_password
from ..db import get_session
from ..models import User
from ..ratelimit import limit_auth, limit_signup
from ..schemas import LoginIn, RegisterIn, TokenOut

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post("/register", response_model=TokenOut, status_code=201, dependencies=[Depends(limit_auth)])
async def register(data: RegisterIn, request: Request, session: AsyncSession = Depends(get_session)):
    # Counted here, not as a dependency: a mistyped form must not use up the daily sign-ups.
    # Before the lookup, because it also limits how many emails one IP can probe.
    await limit_signup(request, session)
    email = data.email.lower().strip()
    existing = await session.execute(select(User).where(User.email == email))
    if existing.scalar_one_or_none() is not None:
        raise HTTPException(status_code=409, detail="email_taken")
    # bcrypt needs a few hundred ms of CPU: in a thread, so live streams do not freeze meanwhile
    user = User(email=email, password_hash=await asyncio.to_thread(hash_password, data.password))
    session.add(user)
    try:
        await session.commit()
    except IntegrityError:  # the same email signed up a moment ago
        raise HTTPException(status_code=409, detail="email_taken")
    return TokenOut(token=create_token(user.id), email=user.email)


@router.post("/login", response_model=TokenOut, dependencies=[Depends(limit_auth)])
async def login(data: LoginIn, session: AsyncSession = Depends(get_session)):
    email = data.email.lower().strip()
    result = await session.execute(select(User).where(User.email == email))
    user = result.scalar_one_or_none()
    if user is None:
        await asyncio.to_thread(burn_password_check, data.password)
        raise HTTPException(status_code=401, detail="invalid_credentials")
    if not await asyncio.to_thread(verify_password, data.password, user.password_hash):
        raise HTTPException(status_code=401, detail="invalid_credentials")
    return TokenOut(token=create_token(user.id), email=user.email)
