import { useCallback, useMemo, useState, type FormEvent } from "react";
import { Lock, LogOut } from "lucide-react";
import { App } from "../../executor-app/ui/App.js";
import { Button } from "../../executor-app/ui/components/ui/button.js";
import { Input } from "../../executor-app/ui/components/ui/input.js";
import { createHttpTransport } from "./http-transport.js";

const SESSION_KEY = "tuta-mail:api-token";

function readSessionToken(): string {
  try {
    return window.sessionStorage.getItem(SESSION_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeSessionToken(token: string | null): void {
  try {
    if (token) window.sessionStorage.setItem(SESSION_KEY, token);
    else window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export function StandaloneApp() {
  const [token, setToken] = useState<string>(() => readSessionToken());
  const [draft, setDraft] = useState("");
  const [rememberInTab, setRememberInTab] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signOut = useCallback((reason?: string) => {
    writeSessionToken(null);
    setToken("");
    setDraft("");
    setError(reason ?? null);
  }, []);

  const transport = useMemo(() => {
    if (!token) return null;
    return createHttpTransport({
      token,
      onUnauthorized: () => signOut("Session token was rejected. Enter your API token to reconnect."),
    });
  }, [token, signOut]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const candidate = draft.trim();
    if (candidate.length < 32) {
      setError("Enter the bearer token configured in TUTA_API_TOKEN (at least 32 characters).");
      return;
    }
    setChecking(true);
    setError(null);
    try {
      const response = await fetch("/v1/folders", {
        headers: { Authorization: `Bearer ${candidate}`, Accept: "application/json" },
      });
      if (response.status === 401 || response.status === 403) {
        setError("That bearer token was rejected by the server.");
        return;
      }
      if (!response.ok) {
        setError(`Server returned HTTP ${response.status}. Check the container logs and try again.`);
        return;
      }
      if (rememberInTab) writeSessionToken(candidate);
      else writeSessionToken(null);
      setToken(candidate);
    } catch {
      setError("Could not reach the Tuta Mail API server.");
    } finally {
      setChecking(false);
    }
  }

  if (transport) {
    return (
      <div className="relative h-full w-full">
        <App transport={transport} />
        <button
          type="button"
          onClick={() => signOut()}
          title="Lock session"
          aria-label="Lock session"
          className="fixed bottom-3 right-3 z-40 inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-card/85 text-muted-foreground backdrop-blur transition-colors hover:bg-secondary hover:text-foreground"
        >
          <LogOut className="size-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full items-center justify-center bg-background p-6 text-foreground">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm rounded-xl border border-border bg-card p-6 shadow-2xl"
      >
        <div className="mb-5 flex items-center gap-3">
          <div className="flex size-9 items-center justify-center rounded-lg border border-border bg-secondary text-primary">
            <Lock className="size-4" />
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-tight text-foreground">Tuta Mail</h1>
            <p className="text-xs text-muted-foreground">Enter your self-hosted API bearer token</p>
          </div>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">API token</span>
          <Input
            type="password"
            autoComplete="current-password"
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="TUTA_API_TOKEN"
            className="h-9 bg-background font-mono text-xs"
            disabled={checking}
          />
        </label>

        <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={rememberInTab}
            onChange={(event) => setRememberInTab(event.target.checked)}
            className="size-3.5 rounded border-border accent-primary"
          />
          Keep unlocked in this browser tab
        </label>

        {error && (
          <p role="alert" className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}

        <Button type="submit" disabled={checking} className="mt-4 w-full">
          {checking ? "Connecting…" : "Open mailbox"}
        </Button>

        <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
          The token stays in memory or tab session storage only. Mail content is never written to browser storage.
        </p>
      </form>
    </div>
  );
}
