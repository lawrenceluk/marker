"use client";

import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { useState, useSyncExternalStore } from "react";
import { OwnerControl } from "./OwnerControl";
import { primaryButtonClass, secondaryButtonClass, textInputClass } from "./controlStyles";

const subscribeHydration = () => () => {};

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
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [passwordConfigured, setPasswordConfigured] = useState(hasPassword);

  const disabled = !hydrated || busy !== null;

  async function loginWithPasskey() {
    if (disabled) return;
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

  async function loginWithPassword(form: HTMLFormElement) {
    if (disabled) return;
    const field = form.elements.namedItem("password") as HTMLInputElement;
    const password = field.value;
    setBusy("password-login");
    setError(null);
    setSaved(null);
    try {
      await ownerRequest("password-login", { password });
      field.value = "";
      window.location.replace("/");
    } catch (err) {
      field.value = "";
      setError(err instanceof Error && err.message ? err.message : "Couldn’t sign in. Check your password and try again.");
      setBusy(null);
    }
  }

  async function registerPasskey(form: HTMLFormElement) {
    if (disabled) return;
    const field = form.elements.namedItem("code") as HTMLInputElement;
    const code = field.value.trim();
    setBusy("passkey-register");
    setError(null);
    setSaved(null);
    try {
      const optionsJSON = await ownerRequest("register-options", { code });
      const response = await startRegistration({ optionsJSON: optionsJSON as Parameters<typeof startRegistration>[0]["optionsJSON"] });
      await ownerRequest("register", { response });
      field.value = "";
      window.location.replace("/");
    } catch {
      field.value = "";
      setError("Couldn’t create a passkey. Check your setup code and try again.");
      setBusy(null);
    }
  }

  async function setPassword(form: HTMLFormElement) {
    if (disabled) return;
    const passwordField = form.elements.namedItem("password") as HTMLInputElement;
    const currentField = form.elements.namedItem("currentPassword") as HTMLInputElement | null;
    const password = passwordField.value;
    const currentPassword = currentField?.value ?? "";
    setBusy("password-set");
    setError(null);
    setSaved(null);
    try {
      if (passwordConfigured && currentPassword.length > 0) {
        await ownerRequest("password-set", { password, currentPassword });
      } else {
        const optionsJSON = await ownerRequest("password-set-options");
        const response = await startAuthentication({ optionsJSON: optionsJSON as Parameters<typeof startAuthentication>[0]["optionsJSON"] });
        await ownerRequest("password-set", { password, response });
      }
      passwordField.value = "";
      if (currentField) currentField.value = "";
      setPasswordConfigured(true);
      setSaved("Backup password saved. Other sessions were signed out.");
      setBusy(null);
    } catch (err) {
      passwordField.value = "";
      if (currentField) currentField.value = "";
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
                ? "Replace your backup password (minimum 12 characters). Confirm with your current password or your passkey. Saving signs out other devices."
                : "Set a backup password (minimum 12 characters) for devices without your passkey. You’ll confirm with your passkey; saving signs out other devices."}
            </p>
          </div>
          <form method="post" className="flex flex-col gap-4" onSubmit={event => {
            event.preventDefault();
            void setPassword(event.currentTarget);
          }}>
            <input type="text" name="username" autoComplete="username" value="owner" readOnly tabIndex={-1} className="sr-only" />
            {passwordConfigured && (
              <input
                type="password"
                name="currentPassword"
                className={textInputClass()}
                autoComplete="current-password"
                placeholder="Current backup password (or leave blank for passkey)"
                aria-label="Current backup password"
                disabled={disabled}
              />
            )}
            <input
              type="password"
              name="password"
              className={textInputClass()}
              autoComplete="new-password"
              minLength={12}
              placeholder="New backup password (12+ characters)"
              aria-label="New backup password"
              required
              disabled={disabled}
            />
            <div>
              <button className={primaryButtonClass("md")} disabled={disabled} type="submit">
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
            disabled={disabled}
            aria-busy={busy === "passkey-login"}
            onClick={() => void loginWithPasskey()}
          >
            {busy === "passkey-login" ? "Signing in…" : "Sign in with passkey"}
          </button>
        </div>
        <form method="post" className="flex flex-col gap-4" onSubmit={event => {
          event.preventDefault();
          void loginWithPassword(event.currentTarget);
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
            disabled={disabled}
          />
          <div>
            <button className={primaryButtonClass("md")} disabled={disabled} type="submit">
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

        <form method="post" className="flex flex-col gap-4" onSubmit={event => {
          event.preventDefault();
          void registerPasskey(event.currentTarget);
        }}>
          <input
            type="password"
            name="code"
            className={textInputClass("mono")}
            autoComplete="off"
            placeholder="One-time setup code"
            aria-label="One-time setup code"
            required
            disabled={disabled}
          />
          <div>
            <button className={secondaryButtonClass("md")} disabled={disabled} type="submit">
              {busy === "passkey-register" ? "Creating passkey…" : "Create passkey"}
            </button>
          </div>
        </form>
      </section>

      {error && <p role="alert" className="banner-error">{error}</p>}
    </div>
  );
}
