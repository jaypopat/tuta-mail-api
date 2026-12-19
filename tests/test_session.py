import asyncio
import os

import aiohttp
import pytest

from tuta_mail_api.errors import (
    InvalidInputError,
    NotFoundError,
    RateLimitedError,
    SessionCooldownError,
    UpstreamClientOutdatedError,
    UpstreamUnavailableError,
)
from tuta_mail_api.session import SessionState, TutaSession

from .support import FakeTutaClient, Mailbox, UpstreamError, make_settings


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


@pytest.fixture
def clients():
    return []


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def session(clients, clock):
    def factory():
        client = FakeTutaClient(Mailbox())
        clients.append(client)
        return client

    return TutaSession(make_settings(login_cooldown_seconds=300), client_factory=factory, clock=clock)


async def whoami(client, tuta_session, mgk):
    return client, tuta_session.access_token, mgk


async def test_logs_in_once_and_reuses_the_session(session, clients):
    assert session.state == SessionState.IDLE
    first = await session.run(whoami)
    second = await session.run(whoami)
    assert first == second
    assert first[1:] == ("tok", b"mgk")
    assert len(clients) == 1 and clients[0].count("login") == 1
    assert (session.state, session.generation) == (SessionState.CONNECTED, 1)


@pytest.mark.parametrize("status", [401, 440])
async def test_expired_session_logs_in_again_once(session, clients, status):
    attempts = []

    async def op(client, tuta_session, mgk):
        attempts.append(client)
        if len(attempts) == 1:
            raise UpstreamError(status)
        return "ok"

    await session.run(whoami)
    assert await session.run(op) == "ok"
    assert len(clients) == 2
    assert attempts == [clients[0], clients[1]]
    assert clients[0].closed and clients[0].count("logout") == 0
    assert session.generation == 2


async def test_second_expiry_in_a_row_is_reported(session, clients):
    async def always_expired(client, tuta_session, mgk):
        raise UpstreamError(401)

    with pytest.raises(UpstreamUnavailableError):
        await session.run(always_expired)
    assert len(clients) == 2


@pytest.mark.parametrize(
    "error, expected",
    [
        (UpstreamError(404), NotFoundError),
        (UpstreamError(429), RateLimitedError),
        (UpstreamError(474), UpstreamClientOutdatedError),
        (UpstreamError(400), InvalidInputError),
        (UpstreamError(500), UpstreamUnavailableError),
        (UpstreamError(0), UpstreamUnavailableError),
        (aiohttp.ClientConnectionError("down"), UpstreamUnavailableError),
        (TimeoutError(), UpstreamUnavailableError),
    ],
)
async def test_upstream_errors_are_translated(session, error, expected):
    async def op(client, tuta_session, mgk):
        raise error

    with pytest.raises(expected):
        await session.run(op)


async def test_api_errors_and_bugs_pass_through(session):
    async def not_found(client, tuta_session, mgk):
        raise NotFoundError("no attachment 3")

    async def bug(client, tuta_session, mgk):
        raise KeyError("x")

    with pytest.raises(NotFoundError, match="no attachment 3"):
        await session.run(not_found)
    with pytest.raises(KeyError):
        await session.run(bug)


async def test_rejected_login_starts_a_cooldown(clients, clock):
    def factory():
        client = FakeTutaClient(Mailbox())
        client.fail_next("login", UpstreamError(401))
        clients.append(client)
        return client

    session = TutaSession(make_settings(login_cooldown_seconds=300), client_factory=factory, clock=clock)
    with pytest.raises(SessionCooldownError):
        await session.run(whoami)
    assert clients[0].closed
    assert session.state == SessionState.COOLDOWN

    clock.now = 299
    with pytest.raises(SessionCooldownError, match="2s"):
        await session.run(whoami)
    assert len(clients) == 1

    clock.now = 300
    with pytest.raises(SessionCooldownError):
        await session.run(whoami)
    assert len(clients) == 2


async def test_unreachable_login_does_not_start_a_cooldown(clients, clock):
    def factory():
        client = FakeTutaClient(Mailbox())
        if not clients:
            client.fail_next("login", aiohttp.ClientConnectionError("dns"))
        clients.append(client)
        return client

    session = TutaSession(make_settings(), client_factory=factory, clock=clock)
    with pytest.raises(UpstreamUnavailableError):
        await session.run(whoami)
    assert session.state == SessionState.IDLE
    assert (await session.run(whoami))[1] == "tok"


async def test_close_logs_out_and_resets(session, clients):
    await session.run(whoami)
    await session.close()
    assert clients[0].count("logout") == 1 and clients[0].closed
    assert session.state == SessionState.IDLE
    await session.close()
    assert clients[0].count("logout") == 1


async def test_totp_secret_is_exported_for_tuta_login(clients, clock, monkeypatch):
    monkeypatch.delenv("TUTA_TOTP_SECRET", raising=False)
    session = TutaSession(make_settings(totp_secret="JBSWY3DP"), client_factory=lambda: FakeTutaClient(Mailbox()), clock=clock)
    await session.run(whoami)
    assert os.environ["TUTA_TOTP_SECRET"] == "JBSWY3DP"


async def test_expiry_does_not_close_a_client_another_request_is_using(session, clients):
    await session.run(whoami)
    slow_started, renewed = asyncio.Event(), asyncio.Event()

    async def slow(client, tuta_session, mgk):
        slow_started.set()
        await renewed.wait()
        return client, client.closed

    async def expires_on_first_client(client, tuta_session, mgk):
        if client is clients[0]:
            raise UpstreamError(401)
        return client

    slow_call = asyncio.create_task(session.run(slow))
    await slow_started.wait()
    assert await session.run(expires_on_first_client) is clients[1]
    assert not clients[0].closed
    renewed.set()
    assert await slow_call == (clients[0], False)
    assert clients[0].closed and not clients[1].closed
    assert session.generation == 2


async def test_call_failing_on_a_replaced_client_retries_on_the_new_one(session, clients):
    await session.run(whoami)
    slow_started, renewed = asyncio.Event(), asyncio.Event()

    async def fails_after_replacement(client, tuta_session, mgk):
        if client is clients[0]:
            slow_started.set()
            await renewed.wait()
            raise RuntimeError("Session is closed")
        return client

    async def expires_on_first_client(client, tuta_session, mgk):
        if client is clients[0]:
            raise UpstreamError(401)
        return client

    slow_call = asyncio.create_task(session.run(fails_after_replacement))
    await slow_started.wait()
    await session.run(expires_on_first_client)
    renewed.set()
    assert await slow_call is clients[1]
    assert len(clients) == 2


async def test_runtime_error_on_a_live_session_is_not_retried(session, clients):
    async def bug(client, tuta_session, mgk):
        raise RuntimeError("bug")

    with pytest.raises(RuntimeError):
        await session.run(bug)
    assert len(clients) == 1 and clients[0].count("login") == 1


@pytest.mark.parametrize("status, expected", [(474, UpstreamClientOutdatedError), (503, UpstreamUnavailableError)])
async def test_login_failures_that_are_not_rejections_skip_the_cooldown(clients, clock, status, expected):
    def factory():
        client = FakeTutaClient(Mailbox())
        if not clients:
            client.fail_next("login", UpstreamError(status))
        clients.append(client)
        return client

    session = TutaSession(make_settings(login_cooldown_seconds=300), client_factory=factory, clock=clock)
    with pytest.raises(expected):
        await session.run(whoami)
    assert clients[0].closed
    assert session.state == SessionState.IDLE
    assert (await session.run(whoami))[1] == "tok"


@pytest.mark.parametrize("status", [403, 429])
async def test_forbidden_or_rate_limited_login_starts_a_cooldown(clients, clock, status):
    def factory():
        client = FakeTutaClient(Mailbox())
        client.fail_next("login", UpstreamError(status))
        clients.append(client)
        return client

    session = TutaSession(make_settings(login_cooldown_seconds=300), client_factory=factory, clock=clock)
    with pytest.raises(SessionCooldownError):
        await session.run(whoami)
    assert session.state == SessionState.COOLDOWN
