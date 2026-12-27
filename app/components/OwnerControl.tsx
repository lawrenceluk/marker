"use client";

import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { useState } from "react";
import { primaryButtonClass, secondaryButtonClass, textInputClass } from "./controlStyles";

async function ceremony(action: string, data: Record<string, unknown> = {}) {
  const response = await fetch("/api/owner", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...data }),
    redirect: "error",
  });
  if (!response.ok) throw new Error("Unable to verify");
  return response.json();
}

type Props = {
  owner?: boolean;
  enroll?: boolean;
  enterFolder?: boolean;
  onError?: (message: string | null) => void;
};

export function OwnerControl({ owner = false, enroll = false, enterFolder = false, onError }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const report = onError ?? setError;

  async function submit(code?: string) {
    if (busy) return;
    setBusy(true);
    report(null);
    try {
      if (owner) {
        await ceremony("logout");
      } else if (enroll) {
        const optionsJSON = await ceremony("register-options", { code });
        const response = await startRegistration({ optionsJSON });
        await ceremony("register", { response });
      } else {
        const optionsJSON = await ceremony("login-options");
        const response = await startAuthentication({ optionsJSON });
        await ceremony("login", { response });
      }
      if (enroll) window.location.replace("/");
      else if (enterFolder) {
        const query = new URLSearchParams(window.location.search);
        query.delete("enter");
        window.location.replace(`/c/enter?${query}`);
      } else window.location.reload();
    } catch {
      report(owner ? "Couldn’t sign out. Try again." : enroll
        ? "Couldn’t create a passkey. Check your setup code and try again."
        : "Couldn’t sign in with a passkey. Try again or visit /owner to use your backup password.");
      setBusy(false);
    }
  }

  return <>
    {enroll ? (
      <form className="flex flex-col gap-4" onSubmit={event => {
        event.preventDefault();
        const field = event.currentTarget.querySelector("input")!;
        void submit(field.value.trim());
        field.value = "";
      }}>
        <input type="password" className={textInputClass("mono")} autoComplete="off"
          placeholder="One-time setup code" aria-label="One-time setup code" required disabled={busy} />
        <button className={primaryButtonClass("md")} disabled={busy} type="submit">
          {busy ? "Creating passkey…" : "Create passkey"}
        </button>
      </form>
    ) : (
      <button type="button" className={secondaryButtonClass()} disabled={busy} aria-busy={busy}
        onClick={() => void submit()}>{owner ? "Sign out" : "Sign in"}</button>
    )}
    {error && <p role="alert" className="banner-error">{error}</p>}
  </>;
}
