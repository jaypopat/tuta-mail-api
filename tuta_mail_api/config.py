import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path

MIN_TOKEN_LENGTH = 32
_FALSY = {"", "0", "false", "no", "off"}
DEFAULT_SECRETS_DIR = Path("/run/secrets")
DEFAULT_UI_DIR = Path(__file__).resolve().parent.parent / "web-dist"


class ConfigError(Exception):
    pass


@dataclass(frozen=True)
class Settings:
    api_token: str = field(repr=False)
    email: str
    password: str = field(repr=False)
    totp_secret: str | None = field(default=None, repr=False)
    port: int = 8767
    login_cooldown_seconds: float = 300
    folder_cache_ttl: float = 60.0
    header_cache_ttl: float = 300.0
    page_cache_ttl: float = 30.0
    index_cache_ttl: float = 300.0
    max_cached_pages: int = 64
    max_cached_headers: int = 4000
    max_cached_bodies: int = 100
    max_cached_attachments: int = 100
    max_attachment_bytes: int = 15 * 1024 * 1024
    default_max_body_bytes: int = 512 * 1024
    warmup_on_start: bool = False
    ui_dir: Path | None = None


def _read_key_values(path: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in Path(path).read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = _unquote(value.strip())
    return values


def _unquote(value: str) -> str:
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
        return value[1:-1]
    return value


def _read_token(env: Mapping[str, str], secrets_dir: Path = DEFAULT_SECRETS_DIR) -> str:
    token = env.get("TUTA_API_TOKEN")
    if not token:
        path = env.get("TUTA_API_TOKEN_FILE") or env.get("TUTA_MCP_TOKEN_FILE")
        if not path:
            default_token = secrets_dir / "token"
            if default_token.is_file():
                path = str(default_token)
        if not path:
            raise ConfigError("Set TUTA_API_TOKEN or TUTA_API_TOKEN_FILE.")
        try:
            token = Path(path).read_text()
        except OSError as error:
            raise ConfigError(f"Cannot read the API token file: {error}") from error
    token = token.strip()
    if len(token) < MIN_TOKEN_LENGTH:
        raise ConfigError(f"The API token must be at least {MIN_TOKEN_LENGTH} characters.")
    return token


def _resolve_ui_dir(env: Mapping[str, str], default_ui_dir: Path = DEFAULT_UI_DIR) -> Path | None:
    if env.get("TUTA_API_SERVE_UI", "1").strip().lower() in _FALSY:
        return None
    configured = env.get("TUTA_API_UI_DIR", "").strip()
    candidate = Path(configured) if configured else default_ui_dir
    if (candidate / "index.html").is_file():
        return candidate.resolve()
    return None


def load_settings(
    env: Mapping[str, str] | None = None,
    *,
    secrets_dir: Path = DEFAULT_SECRETS_DIR,
    default_ui_dir: Path = DEFAULT_UI_DIR,
) -> Settings:
    env = os.environ if env is None else env
    if env.get("TUTA_SKIP_HMAC", "").strip().lower() not in _FALSY:
        raise ConfigError("TUTA_SKIP_HMAC disables ciphertext integrity checks; refusing to start.")

    credentials = {key: env.get(key) for key in ("TUTA_EMAIL", "TUTA_PASSWORD", "TUTA_TOTP_SECRET")}
    credentials_file = env.get("TUTA_API_CREDENTIALS_FILE") or env.get("TUTAMCP_CREDENTIALS_FILE")
    if credentials_file:
        try:
            from_file = _read_key_values(credentials_file)
        except OSError as error:
            raise ConfigError(f"Cannot read the credentials file: {error}") from error
        credentials.update({key: from_file[key] for key in credentials if key in from_file})
    elif not (credentials["TUTA_EMAIL"] and credentials["TUTA_PASSWORD"]):
        default_creds = secrets_dir / "credentials.env"
        if default_creds.is_file():
            try:
                from_file = _read_key_values(str(default_creds))
            except OSError as error:
                raise ConfigError(f"Cannot read the credentials file: {error}") from error
            credentials.update({key: from_file[key] for key in credentials if key in from_file})
    if not credentials["TUTA_EMAIL"] or not credentials["TUTA_PASSWORD"]:
        raise ConfigError("Set TUTA_EMAIL and TUTA_PASSWORD, in the environment or the credentials file.")

    try:
        port = int(env.get("PORT", "8767"))
    except ValueError as error:
        raise ConfigError("PORT must be an integer.") from error

    return Settings(
        api_token=_read_token(env, secrets_dir=secrets_dir),
        email=credentials["TUTA_EMAIL"],
        password=credentials["TUTA_PASSWORD"],
        totp_secret=credentials["TUTA_TOTP_SECRET"] or None,
        port=port,
        warmup_on_start=env.get("TUTA_API_WARMUP_ON_START", "1").strip().lower() not in _FALSY,
        ui_dir=_resolve_ui_dir(env, default_ui_dir=default_ui_dir),
    )
