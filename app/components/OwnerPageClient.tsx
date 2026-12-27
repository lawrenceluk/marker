"use client";

import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { useState } from "react";
import { OwnerControl } from "./OwnerControl";
import { primaryButtonClass, secondaryButtonClass, textInputClass } from "./controlStyles";

async function ownerRequest(action: string, data: Record<string, unknown> = {}) {
  const response = await fetch("/api/owner", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...data }),
    redirect: "error",
  });
  const payload = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) {
    throw new Error(payload?.error || "Unable to verify");
  }
  return payload;
}

type Props = {
  owner: boolean;
  hasPassword: boolean;
};

export function OwnerPageClient({ owner, hasPassword }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [passwordConfigured, setPasswordConfigured] = useState(hasPassword);

  async function loginWithPasskey() {
    if (busy) return;
    setBusy("passkey-login");
    setError(null);
    setSaved(null);
    try {
      const optionsJSON = await ownerRequest("login-options");
      const response = await startAuthentication({ optionsJSON: optionsJSON as Parameters<typeof startAuthentication>[0]["optionsJSON"] });
      await ownerRequest("login", { response });
      window.location.replace("/");
    } catch {
      setError("Couldn’t sign in with a passkey. Try again or use your backup password.");
      setBusy(null);
    }
  }

  async function loginWithPassword(password: string) {
    if (busy) return;
    setBusy("password-login");
    setError(null);
    setSaved(null);
    try {
      await ownerRequest("password-login", { password });
      window.location.replace("/");
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Couldn’t sign in. Check your password and try again.");
      setBusy(null);
    }
  }

  async function registerPasskey(code: string) {
    if (busy) return;
    setBusy("passkey-register");
    setError(null);
    setSaved(null);
    try {
      const optionsJSON = await ownerRequest("register-options", { code });
      const response = await startRegistration({ optionsJSON: optionsJSON as Parameters<typeof startRegistration>[0]["optionsJSON"] });
      await ownerRequest("register", { response });
      window.location.replace("/");
    } catch {
      setError("Couldn’t create a passkey. Check your setup code and try again.");
      setBusy(null);
    }
  }

  async function setPassword(password: string) {
    if (busy) return;
    setBusy("password-set");
    setError(null);
    setSaved(null);
    try {
      await ownerRequest("password-set", { password });
      setPasswordConfigured(true);
      setSaved("Backup password saved.");
      setBusy(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Couldn’t save backup password.");
      setBusy(null);
    }
  }

  if (owner) {
    return (
      <div className="flex flex-col gap-8">
        <div>
          <OwnerControl owner onError={setError} />
        </div>

        <section className="flex flex-col gap-4 border-t border-hairline pt-6">
          <div className="space-y-1">
            <h2 className="text-base font-medium text-foreground">Backup password</h2>
            <p className="text-sm text-muted">
              {passwordConfigured
                ? "Replace your backup password for signing in on devices without your passkey. Minimum 12 characters."
                : "Set a backup password for signing in on devices without your passkey. Minimum 12 characters."}
            </p>
          </div>
          <form className="flex flex-col gap-4" onSubmit={event => {
            event.preventDefault();
            const field = event.currentTarget.elements.namedItem("password") as HTMLInputElement;
            const value = field.value;
            field.value = "";
            void setPassword(value);
          }}>
            <input type="text" name="username" autoComplete="username" value="owner" readOnly tabIndex={-1} className="sr-only" />
            <input
              type="password"
              name="password"
              className={textInputClass()}
              autoComplete="new-password"
              minLength={12}
              placeholder="New backup password (12+ characters)"
              aria-label="New backup password"
              required
              disabled={busy !== null}
            />
            <div>
              <button className={primaryButtonClass("md")} disabled={busy !== null} type="submit">
                {busy === "password-set"
                  ? "Saving…"
                  : passwordConfigured ? "Change backup password" : "Set backup password"}
              </button>
            </div>
          </form>
        </section>

        {saved && <p role="status" className="text-sm text-foreground">{saved}</p>}
        {error && <p role="alert" className="banner-error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-medium text-foreground">Sign in</h2>
          <p className="text-sm text-muted">Use your passkey or backup password.</p>
        </div>
        <div>
          <button
            type="button"
            className={secondaryButtonClass("md")}
            disabled={busy !== null}
            aria-busy={busy === "passkey-login"}
            onClick={() => void loginWithPasskey()}
          >
            {busy === "passkey-login" ? "Signing in…" : "Sign in with passkey"}
          </button>
        </div>
        <form className="flex flex-col gap-4" onSubmit={event => {
          event.preventDefault();
          const field = event.currentTarget.elements.namedItem("password") as HTMLInputElement;
          const value = field.value;
          field.value = "";
          void loginWithPassword(value);
        }}>
          <input type="text" name="username" autoComplete="username" value="owner" readOnly tabIndex={-1} className="sr-only" />
          <input
            type="password"
            name="password"
            className={textInputClass()}
            autoComplete="current-password"
            placeholder="Backup password"
            aria-label="Backup password"
            required
            disabled={busy !== null}
          />
          <div>
            <button className={primaryButtonClass("md")} disabled={busy !== null} type="submit">
              {busy === "password-login" ? "Signing in…" : "Sign in with password"}
            </button>
          </div>
        </form>
      </section>

      <section className="flex flex-col gap-4 border-t border-hairline pt-6">
        <div className="space-y-1">
          <h2 className="text-base font-medium text-foreground">First-time passkey setup</h2>
          <p className="text-sm text-muted">
            Enter your one-time setup code to create a passkey. Once signed in, you can set a backup password here.
          </p>
        </div>

        <form className="flex flex-col gap-4" onSubmit={event => {
          event.preventDefault();
          const field = event.currentTarget.elements.namedItem("code") as HTMLInputElement;
          const value = field.value.trim();
          field.value = "";
          void registerPasskey(value);
        }}>
          <input
            type="password"
            name="code"
            className={textInputClass("mono")}
            autoComplete="off"
            placeholder="One-time setup code"
            aria-label="One-time setup code"
            required
            disabled={busy !== null}
          />
          <div>
            <button className={secondaryButtonClass("md")} disabled={busy !== null} type="submit">
              {busy === "passkey-register" ? "Creating passkey…" : "Create passkey"}
            </button>
          </div>
        </form>
      </section>

      {error && <p role="alert" className="banner-error">{error}</p>}
    </div>
  );
}
