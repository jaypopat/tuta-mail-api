# Security policy

## Trust model

`tuta-mail-api` decrypts your Tuta mailbox inside your own self-hosted container and keeps a short-lived in-memory cache of headers and rendered bodies. It is designed for **single-user, private-network self-hosting** (localhost, WireGuard/Tailscale, or an authenticated private HTTPS reverse proxy).

Do not expose this service directly to the public internet without HTTPS and a strong random `TUTA_API_TOKEN` (32+ characters).

## Built-in safeguards

- **Ciphertext integrity**: Setting `TUTA_SKIP_HMAC` refuses to start the server.
- **No upstream telemetry**: `tuta/telemetry.py` is deleted during the Docker build.
- **HTML sanitization**: All email HTML passes through `nh3` on the server with a strict tag and attribute allowlist. Remote images are rewritten to `data-blocked-src` by default until explicitly loaded per message.
- **Browser storage**: `localStorage` stores only folder and message IDs, pinned folder IDs, and view preferences. Decrypted subjects, senders, and message bodies are never written to browser storage. In standalone web mode, the API token lives in memory or tab-scoped `sessionStorage`.
- **Log hygiene**: Uvicorn access logs are disabled and the upstream `tuta` logger is clamped to `WARNING` so email addresses, subjects, folder names, and search terms do not appear in stdout.
- **HTTP security headers**: The bundled web UI is served with `Content-Security-Policy` (`script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`), `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and `X-Frame-Options: DENY`.

## Reporting a vulnerability

If you find a security issue, please open a private security advisory on GitHub rather than a public issue, and include reproduction steps and the commit SHA you tested.
