# Contributing

Contributions are welcome. Keep changes focused, preserve the security invariants in `SECURITY.md`, and run all verification checks before opening a pull request.

## Repository layout

- `tuta_mail_api/`: FastAPI server, Tuta transport adapter, HTML sanitizer, and in-memory cache.
- `tests/`: Backend pytest suite running against a fake Tuta client and fake crypto layer.
- `executor-app/`: Shared React UI (`executor-app/ui/`) and Executor app entrypoint (`index.ts`, `openapi.ts`). Keep this directory free of lockfiles, test files, and build configs so Executor can bundle it cleanly.
- `web/`: Standalone Vite web build wrapping `executor-app/ui/` with an HTTP Bearer-token transport.
- `ui-tests/`: Vitest and Testing Library suite covering UI flows, store reducers, schemas, and both transports.

## Local checks

```bash
# Backend tests (must pass with zero warnings)
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt pytest pytest-asyncio httpx
.venv/bin/pytest -q -W error

# UI typecheck and tests
npm --prefix ui-tests ci
npm --prefix ui-tests run typecheck
npm --prefix ui-tests test

# Standalone web build
npm --prefix web ci
npm --prefix web run typecheck
npm --prefix web run build

# Executor app typecheck
npm --prefix executor-app install --no-package-lock
npx --prefix ui-tests tsc --noEmit --strict --jsx react-jsx --module nodenext --moduleResolution nodenext --target es2022 --skipLibCheck executor-app/index.ts executor-app/openapi.ts executor-app/ui/main.tsx
```

## Updating upstream `tutaproxy`

`Dockerfile` pins `peix2/tutaproxy-public` by commit SHA (`TUTAPROXY_REF`). If Tuta begins returning HTTP `474` (`UpstreamClientOutdated`), review the upstream diff carefully before bumping the SHA and verify `tuta/telemetry.py` removal still applies.
