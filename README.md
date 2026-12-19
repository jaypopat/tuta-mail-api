# tuta-mail-api

A fast, self-hosted web client and FastAPI OpenAPI server for one Tuta mailbox.

Built for a folder-first, keyboard-driven workflow with a dark Nightmail-inspired interface, instant client-side search across your mailbox via `Cmd/Ctrl+K`, sanitized HTML reading with remote images blocked by default, and full folder/message management.

Run it standalone with `docker compose up` (API and bundled web UI in one container) or deploy `executor-app/` to an Executor host.

> **Unofficial client.** This project is not affiliated with or endorsed by Tuta (Tutao GmbH). It talks to Tuta's private REST and WebSocket endpoints through a pinned commit of [`peix2/tutaproxy-public`](https://github.com/peix2/tutaproxy-public). Upstream protocol changes can break login or requests until the pinned client is updated. Self-host privately for your own mailbox.

## Features

- **Instant client-side navigation and search**: Hydrates your decrypted folder tree and message headers once into memory via `GET /v1/index` so switching folders, filtering unread mail, and searching every folder in `Cmd/Ctrl+K` run locally with zero network wait.
- **Folder-first workflow**: Opens your last visited folder (or the first populated custom folder if Inbox is empty), supports nested folders and pinned favorites, and lets you create a new folder inline while moving a message.
- **Fast reading**: Prefetches adjacent messages in the background, keeps remote images blocked until you click **Load images**, renders HTML mail on a readable paper card with a dark-canvas toggle, and loads attachment metadata and conversation threads on demand.
- **Everyday mail actions**: Move to folder (`m`), archive (`e`), mark read/unread (`u`, plus auto-mark-read on open), delete to Trash (`#` / `Delete`), permanent delete inside Trash, inline folder creation, and 5-second undo (`z`).
- **Two deployment modes**: One container serves both the REST/OpenAPI API (`/v1/*`) and the standalone React UI (`/`), or you can deploy `executor-app/` separately to Executor.
- **Privacy and safety defaults**: Server-side `nh3` HTML sanitization, strict CSP, `Referrer-Policy: no-referrer`, no plaintext mail in `localStorage`, no access logs in stdout, and upstream telemetry removed at build time.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Cmd/Ctrl + K` | Command palette (search all cached mail, jump to folder, run actions) |
| `Cmd/Ctrl + B` | Toggle folder sidebar |
| `j` / `k` | Next / previous message |
| `e` | Archive selected message |
| `m` | Move selected message to folder (or create a new folder inline) |
| `u` | Toggle read / unread |
| `#` or `Delete` | Move to Trash (or permanently delete in Trash) |
| `z` | Undo last move, archive, delete, or read toggle |
| `/` | Filter current folder |
| `r` | Refresh mailbox index |
| `t` | Toggle conversation thread panel |
| `a` | Toggle attachments panel |
| `?` | Open shortcuts dialog |

## Quick start (Standalone Docker)

1. Copy the example configuration and fill in your credentials and a random bearer token:

   ```bash
   cp .env.example .env
   cp docker-compose.example.yml docker-compose.yml
   openssl rand -hex 32   # paste into TUTA_API_TOKEN in .env
   ```

2. Build and start the container:

   ```bash
   docker compose up -d --build
   ```

3. Open `http://127.0.0.1:8767` in your browser and paste your `TUTA_API_TOKEN` to unlock the mailbox.

The container binds to `127.0.0.1:8767` by default. Put it behind Tailscale, a VPN, or an authenticated HTTPS reverse proxy before accessing it from other devices. Set `TUTA_API_SERVE_UI=0` if you want the API without the web UI.

## Executor deployment (optional)

`executor-app/` contains an Executor app using `liveOpenapiRouter` against `/openapi.json` and the exact same React UI under `executor-app/ui/`.

1. Edit `executor-app/openapi.ts` and set `origin` to the private HTTPS URL of your running `tuta-mail-api` container.
2. Deploy `executor-app/` to your Executor workspace.
3. Connect the `Tuta Mail API` provider account in Executor with your `TUTA_API_TOKEN`.

## API endpoints

All `/v1/*` endpoints require `Authorization: Bearer <TUTA_API_TOKEN>`. `/health` and `/openapi.json` stay unauthenticated without triggering a Tuta login so health checks and OpenAPI clients can read them.

| Method & route | Operation ID | Behavior |
|---|---|---|
| `GET /health` | — | Process health and session state (`idle`, `connected`, `cooldown`) |
| `GET /openapi.json` | — | OpenAPI 3.1 schema with `bearerAuth` and `_tag` error responses |
| `GET /v1/folders` | `listFolders` | Folder hierarchy (`parent_id`, `path`, `depth`), labels, and unread counts |
| `POST /v1/folders` | `createFolder` | Create a custom folder (root or nested under `parent_folder_id`) |
| `GET /v1/index` | `getMailboxIndex` | Full decrypted mailbox header index across folders (cached in RAM) |
| `GET /v1/folders/{folder_id}/messages` | `listMessages` | Newest-first cursor-paged summaries (`limit` 1..100, `unread_only`, `refresh`) |
| `GET /v1/folders/{folder_id}/search` | `searchMessages` | Bounded header scan (`q`, `sender`, `subject`, `unread`, `has_attachments`, `after`, `before`) |
| `GET /v1/messages/{message_id}` | `getMessage` | Sanitized HTML and plain text, remote images blocked by default, deferred attachments |
| `GET /v1/messages/{message_id}/attachments` | `listAttachments` | On-demand attachment metadata without downloading file blobs |
| `GET /v1/messages/{message_id}/attachments/{index}` | `downloadAttachment` | Single decrypted attachment (`application/octet-stream`, `X-Attachment-Mime-Type`, 15 MiB cap) |
| `GET /v1/messages/{message_id}/thread` | `getThread` | Conversation messages ordered oldest first, from the newest 500 entries |
| `POST /v1/messages/{message_id}/move` | `moveMessage` | Move a message to another folder (by folder id or system name like `archive`) |
| `DELETE /v1/messages/{message_id}` | `deleteMessage` | Move a message to Trash, or permanently delete when `permanent=true` |
| `POST /v1/messages/{message_id}/unread` | `setMessageUnread` | Mark a message read (`unread: false`) or unread (`unread: true`) |

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `TUTA_API_TOKEN` | unset | Bearer token, minimum 32 characters. Takes precedence over token files |
| `TUTA_API_TOKEN_FILE` | `/run/secrets/token` (if present) | File holding the bearer token when `TUTA_API_TOKEN` is unset. Falls back to `TUTA_MCP_TOKEN_FILE` |
| `TUTA_EMAIL` | unset | Tuta account email address |
| `TUTA_PASSWORD` | unset | Tuta account password |
| `TUTA_TOTP_SECRET` | unset | Optional base32 TOTP secret for 2FA |
| `TUTA_API_CREDENTIALS_FILE` | `/run/secrets/credentials.env` (if present) | Optional `KEY=VALUE` file for `TUTA_EMAIL`, `TUTA_PASSWORD`, and `TUTA_TOTP_SECRET`. Falls back to `TUTAMCP_CREDENTIALS_FILE` |
| `TUTA_API_WARMUP_ON_START` | `1` | Pre-warm `/v1/index` in memory on startup (`0` to disable) |
| `TUTA_API_SERVE_UI` | `1` | Serve the bundled web UI at `/` when present (`0` for API-only) |
| `TUTA_API_UI_DIR` | `/app/web-dist` | Override directory containing the built static UI |
| `PORT` | `8767` | HTTP listen port |

Setting `TUTA_SKIP_HMAC` to any truthy value stops the server at startup. If Tuta responds with HTTP `474`, the API returns `502 UpstreamClientOutdated`, which means the pinned `TUTAPROXY_REF` in `Dockerfile` needs an update.

## Development and testing

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for full local setup, backend pytest commands, Vitest UI tests, and standalone Vite dev server instructions.

## License and acknowledgments

Licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)**. See [`LICENSE`](LICENSE).

- Tuta protocol and encryption client from [`peix2/tutaproxy-public`](https://github.com/peix2/tutaproxy-public) (AGPL-3.0), pinned by commit in `Dockerfile` with `telemetry.py` removed.
- UI primitives built with [`@base-ui/react`](https://base-ui.com/), [`shadcn/ui`](https://ui.shadcn.com/) patterns, [`lucide-react`](https://lucide.dev/), [`motion`](https://motion.dev/), and [Tailwind CSS](https://tailwindcss.com/).
- Dark UI palette inspired by [`anomalyco/nightmail`](https://github.com/anomalyco/nightmail).
