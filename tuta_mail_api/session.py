import asyncio
import contextlib
import logging
import os
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, TypeVar

import aiohttp

from .config import Settings
from .errors import (
    ApiError,
    InvalidInputError,
    NotFoundError,
    RateLimitedError,
    SessionCooldownError,
    UpstreamClientOutdatedError,
    UpstreamUnavailableError,
    upstream_status,
)

log = logging.getLogger(__name__)

T = TypeVar("T")
ClientFactory = Callable[[], contextlib.AbstractAsyncContextManager[Any]]
Operation = Callable[[Any, Any, bytes], Awaitable[T]]

SESSION_EXPIRED = (401, 440)
LOGIN_REJECTED = (401, 403, 429)
_ERROR_BY_STATUS: dict[int, type[ApiError]] = {
    400: InvalidInputError,
    404: NotFoundError,
    429: RateLimitedError,
    474: UpstreamClientOutdatedError,
}
_NETWORK_ERRORS = (aiohttp.ClientError, TimeoutError, OSError)
_CLOSED_CLIENT_ERRORS = (RuntimeError, aiohttp.ClientError)


class SessionState(StrEnum):
    IDLE = "idle"
    CONNECTED = "connected"
    COOLDOWN = "cooldown"


def _default_client_factory() -> contextlib.AbstractAsyncContextManager[Any]:
    from tuta.api import TutaClient

    return TutaClient()


def translate_upstream(error: BaseException) -> ApiError:
    status = upstream_status(error)
    if status is None:
        return UpstreamUnavailableError(f"Tuta is unreachable: {type(error).__name__}")
    return _ERROR_BY_STATUS.get(status, UpstreamUnavailableError)(f"Tuta answered HTTP {status}.")


@dataclass(eq=False)
class _Active:
    client: Any
    session: Any
    mail_group_key: bytes
    generation: int
    exits: contextlib.AsyncExitStack
    in_flight: int = 0
    retired: bool = False

    async def release(self) -> None:
        self.in_flight -= 1
        await self.close_if_unused()

    async def close_if_unused(self) -> None:
        if self.retired and self.in_flight == 0:
            await self.exits.aclose()


class TutaSession:
    def __init__(
        self,
        settings: Settings,
        client_factory: ClientFactory = _default_client_factory,
        clock: Callable[[], float] = time.monotonic,
    ):
        self._settings = settings
        self._client_factory = client_factory
        self._clock = clock
        self._lock = asyncio.Lock()
        self._active: _Active | None = None
        self._blocked_until = 0.0
        self.generation = 0

    @property
    def state(self) -> SessionState:
        if self._active is not None:
            return SessionState.CONNECTED
        if self._blocked_until > self._clock():
            return SessionState.COOLDOWN
        return SessionState.IDLE

    async def run(self, fn: Operation[T]) -> T:
        for attempt in range(2):
            active = await self._acquire()
            try:
                return await fn(active.client, active.session, active.mail_group_key)
            except ApiError:
                raise
            except Exception as error:
                status = upstream_status(error)
                if status in SESSION_EXPIRED and attempt == 0:
                    log.info("Tuta session expired (HTTP %s); logging in again", status)
                    await self._invalidate(active)
                    continue
                if status is None and active.retired and attempt == 0 and isinstance(error, _CLOSED_CLIENT_ERRORS):
                    log.info("Tuta call failed on a replaced session (%s); retrying", type(error).__name__)
                    continue
                if status is None and not isinstance(error, _NETWORK_ERRORS):
                    raise
                raise translate_upstream(error) from error
            finally:
                await active.release()
        raise AssertionError("unreachable")

    async def _acquire(self) -> _Active:
        async with self._lock:
            if self._active is None:
                wait = self._blocked_until - self._clock()
                if wait > 0:
                    raise SessionCooldownError(f"Tuta login failed recently; next attempt allowed in {int(wait) + 1}s.")
                self._active = await self._login()
            self._active.in_flight += 1
            return self._active

    async def _login(self) -> _Active:
        if self._settings.totp_secret:
            # tuta.api reads the TOTP secret from the environment during 2FA.
            os.environ["TUTA_TOTP_SECRET"] = self._settings.totp_secret
        exits = contextlib.AsyncExitStack()
        try:
            client = await exits.enter_async_context(self._client_factory())
            session = await client.login(self._settings.email, self._settings.password)
            mail_group_key = await client.get_mail_group_key(session)
        except BaseException as error:
            await exits.aclose()
            status = upstream_status(error)
            if status in LOGIN_REJECTED:
                self._blocked_until = self._clock() + self._settings.login_cooldown_seconds
                raise SessionCooldownError(f"Tuta rejected the login (HTTP {status}).") from error
            if status is not None or isinstance(error, _NETWORK_ERRORS):
                raise translate_upstream(error) from error
            raise
        self.generation += 1
        return _Active(client, session, mail_group_key, self.generation, exits)

    async def _invalidate(self, active: _Active) -> None:
        async with self._lock:
            if self._active is active:
                self._active = None
                active.retired = True
                await active.close_if_unused()

    async def close(self) -> None:
        async with self._lock:
            active, self._active = self._active, None
            self._blocked_until = 0.0
            if active is None:
                return
            active.retired = True
            try:
                await active.client.logout(active.session)
            except Exception as error:
                log.warning("Tuta logout failed: %s", type(error).__name__)
            await active.close_if_unused()
