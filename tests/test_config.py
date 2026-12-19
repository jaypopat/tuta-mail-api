import pytest

from tuta_mail_api.config import ConfigError, load_settings

TOKEN = "k" * 32
BASE = {"TUTA_API_TOKEN": TOKEN, "TUTA_EMAIL": "me@example.com", "TUTA_PASSWORD": "pw"}


def test_loads_from_environment_with_defaults():
    settings = load_settings(BASE)
    assert (settings.api_token, settings.email, settings.totp_secret, settings.port) == (TOKEN, "me@example.com", None, 8767)
    assert settings.max_attachment_bytes == 15 * 1024 * 1024
    assert TOKEN not in repr(settings) and "pw" not in repr(settings)


def test_token_file_and_legacy_fallbacks(tmp_path):
    token_file = tmp_path / "token"
    token_file.write_text(TOKEN + "\n")
    env = {"TUTA_MCP_TOKEN_FILE": str(token_file), "TUTA_EMAIL": "a@b.c", "TUTA_PASSWORD": "p"}
    assert load_settings(env).api_token == TOKEN


def test_credentials_file_overrides_environment(tmp_path):
    creds = tmp_path / "credentials.env"
    creds.write_text("# comment\nTUTA_EMAIL=file@example.com\nTUTA_PASSWORD='secret'\nTUTA_TOTP_SECRET=ABC\n")
    settings = load_settings({**BASE, "TUTAMCP_CREDENTIALS_FILE": str(creds), "PORT": "9000"})
    assert (settings.email, settings.password, settings.totp_secret, settings.port) == ("file@example.com", "secret", "ABC", 9000)


@pytest.mark.parametrize(
    "written, password",
    [("'secret'", "secret"), ('"secret"', "secret"), ("'secret", "'secret"), ('secret"', 'secret"'), ("'secret\"", "'secret\""), ("'", "'")],
)
def test_credentials_file_strips_only_matching_quotes(tmp_path, written, password):
    creds = tmp_path / "credentials.env"
    creds.write_text(f"TUTA_PASSWORD={written}\n")
    assert load_settings({**BASE, "TUTA_API_CREDENTIALS_FILE": str(creds)}).password == password


@pytest.mark.parametrize(
    "env",
    [
        {**BASE, "TUTA_API_TOKEN": "short"},
        {key: value for key, value in BASE.items() if key != "TUTA_API_TOKEN"},
        {**BASE, "TUTA_PASSWORD": ""},
        {**BASE, "TUTA_SKIP_HMAC": "1"},
        {**BASE, "TUTA_SKIP_HMAC": "yes"},
        {**BASE, "TUTA_API_TOKEN_FILE": "/nonexistent", "TUTA_API_TOKEN": ""},
    ],
)
def test_refuses_unsafe_or_incomplete_config(env):
    with pytest.raises(ConfigError):
        load_settings(env)


def test_falsy_skip_hmac_is_allowed():
    assert load_settings({**BASE, "TUTA_SKIP_HMAC": "0"}).email == "me@example.com"


def test_default_secrets_dir_fallback_and_env_only_mode(tmp_path):
    empty_secrets = tmp_path / "empty"
    empty_secrets.mkdir()
    # Env-only startup succeeds without any files in /run/secrets.
    env_only = load_settings(BASE, secrets_dir=empty_secrets, default_ui_dir=tmp_path / "missing-ui")
    assert env_only.api_token == TOKEN
    assert env_only.ui_dir is None

    # Mounted secret files work even when *_FILE env vars are unset.
    mounted = tmp_path / "secrets"
    mounted.mkdir()
    (mounted / "token").write_text(TOKEN + "\n")
    (mounted / "credentials.env").write_text("TUTA_EMAIL=mounted@example.com\nTUTA_PASSWORD=secret\n")
    from_mounts = load_settings({}, secrets_dir=mounted, default_ui_dir=tmp_path / "missing-ui")
    assert (from_mounts.api_token, from_mounts.email, from_mounts.password) == (TOKEN, "mounted@example.com", "secret")


def test_ui_dir_detection_and_opt_out(tmp_path):
    ui = tmp_path / "web-dist"
    ui.mkdir()
    (ui / "index.html").write_text("<!doctype html>")
    enabled = load_settings(BASE, default_ui_dir=ui)
    assert enabled.ui_dir == ui.resolve()
    disabled = load_settings({**BASE, "TUTA_API_SERVE_UI": "0"}, default_ui_dir=ui)
    assert disabled.ui_dir is None
