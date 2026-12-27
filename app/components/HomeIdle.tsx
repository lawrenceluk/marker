"use client";

import { OwnerControl } from "./OwnerControl";
import { CopyButton } from "./CopyButton";
import { KeyInput } from "./KeyInput";
import { secondaryButtonClass } from "./controlStyles";
import { HOME_AGENT_PROMPT } from "../lib/agentPrompt";
import type { FolderSummary } from "../lib/folders";
import { RememberedFolders } from "./RememberedFolders";
import { PreviewTag } from "./Preview";

interface HomeIdleProps {
  onSubmit: (key: string) => void;
  owner: boolean;
  onRandomize?: () => void;
  isLoading: boolean;
  isRandomizing?: boolean;
  folders?: FolderSummary[];
}

export function HomeIdle({
  owner,
  onSubmit,
  onRandomize,
  isLoading,
  isRandomizing = false,
  folders,
}: HomeIdleProps) {
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-center justify-end gap-3">
        <PreviewTag />
        <OwnerControl owner={owner} />
      </div>
      <div className="home-intro flex flex-col gap-4">
        <div className="space-y-2">
          <h1 className="page-title">
            Marker
          </h1>
          <p className="text-sm leading-relaxed text-muted">
            Markdown notes you can share with a link. Anyone with the key can read a note.
            Sign in to create or edit one. Agents can find the API instructions at{" "}
            <a href="/llms.txt" className="underline underline-offset-2">/llms.txt</a>.
          </p>
        </div>
        <CopyButton
          text={HOME_AGENT_PROMPT}
          label="Copy agent prompt"
          copiedLabel="Copied agent prompt"
          className={`w-full ${secondaryButtonClass("md")}`}
        />
      </div>
      <KeyInput
        onSubmit={onSubmit}
        onRandomize={onRandomize}
        isLoading={isLoading}
        isRandomizing={isRandomizing}
      />
      {owner && <RememberedFolders initial={folders} />}
    </div>
  );
}
