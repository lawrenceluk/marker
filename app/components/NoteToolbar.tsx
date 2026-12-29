"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { CheckCircle2, CopyPlus, Ellipsis, Home, KeyRound, Pencil, Search, Send, Share2, Smartphone, Tags } from "lucide-react";
import { buildOpenInAppUrl, canShowOpenInApp } from "../lib/openInApp";

const NOTES_IN_MENU_LABEL = "Hand back to Point One";

const noopSubscribe = () => () => {};
function getShowOpenInApp(): boolean {
  if (typeof window === "undefined") return false;
  const webkit = (window as unknown as { webkit?: { messageHandlers?: { markerBridge?: unknown } } }).webkit;
  return canShowOpenInApp({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    inNativeApp: Boolean(webkit?.messageHandlers?.markerBridge),
  });
}
import { CopyButton } from "./CopyButton";
import { DeleteButton } from "./DeleteButton";
import { ToolbarButton } from "./ToolbarButton";
import { ToolbarMenu, closeMenu } from "./ToolbarMenu";
import { PreviewTag } from "./Preview";

interface NoteToolbarProps {
  commentsButton?: ReactNode;
  onHome: () => void;
  persist?: boolean;
  shareUrl?: string | null;
  onPersistToggle?: () => void;
  persistDisabled?: boolean;
  onRename?: () => void;
  onChangeKey?: () => void;
  onDuplicate?: () => void;
  duplicateDisabled?: boolean;
  content?: string;
  onEdit?: () => void;
  editDisabled?: boolean;
  onDelete?: () => void | Promise<void>;
  deleteDisabled?: boolean;
  /** Present only when the viewer holds this note's creator id. */
  onEditTags?: () => void;
  /** Present when signed in as owner to signal Point One that notes are ready. */
  onNotesIn?: () => void;
  notesInDisabled?: boolean;
  notesInSent?: boolean;
}

export function NoteToolbar({
  commentsButton, onHome, persist = false, shareUrl = null,
  onPersistToggle, persistDisabled = false, onRename, onChangeKey, onDuplicate, duplicateDisabled = false, content = "",
  onEdit, editDisabled = false, onDelete, deleteDisabled = false, onEditTags,
  onNotesIn, notesInDisabled = false, notesInSent = false,
}: NoteToolbarProps) {
  const showOpenInApp = useSyncExternalStore(noopSubscribe, getShowOpenInApp, () => false);
  const openInAppUrl = buildOpenInAppUrl(shareUrl);

  return <nav aria-label="Note actions" className="note-toolbar">
    <ToolbarButton label="Home" onClick={onHome} tooltipAlign="start"><Home size={18} /></ToolbarButton>
    <ToolbarMenu label="Share" icon={<Share2 size={18} />}>
      <CopyButton text={shareUrl ?? ""} label="Copy link" disabled={!shareUrl} className="toolbar-menu-item" />
      <button type="button" role="switch" aria-label="Persistent link" aria-checked={persist} aria-disabled={persistDisabled} onClick={() => { if (!persistDisabled) onPersistToggle?.(); }} className="toolbar-menu-item justify-between">
        Persistent link<span className="switch" data-on={persist ? "true" : "false"} aria-hidden="true" />
      </button>
      <p className="px-4 py-2 text-xs text-muted">Anyone with the link can read the note, comments, quoted text and image markup.</p>
    </ToolbarMenu>
    {commentsButton}
    {onEdit && <ToolbarButton label="Edit" onClick={onEdit} disabled={editDisabled}><Pencil size={18} /></ToolbarButton>}
    <PreviewTag />
    <ToolbarMenu label="More" icon={<Ellipsis size={18} />} tooltipAlign="end">
      {onNotesIn && (
        <button
          type="button"
          className="toolbar-menu-item"
          disabled={notesInDisabled}
          onClick={event => {
            closeMenu(event.currentTarget);
            onNotesIn();
          }}
        >
          {notesInSent
            ? <CheckCircle2 size={18} aria-hidden="true" />
            : <Send size={18} aria-hidden="true" />}
          {NOTES_IN_MENU_LABEL}
        </button>
      )}
      {showOpenInApp && openInAppUrl && (
        <button
          type="button"
          className="toolbar-menu-item"
          onClick={event => {
            closeMenu(event.currentTarget);
            // Hand off to the native app; if not installed, stay gracefully on this note.
            window.location.assign(openInAppUrl);
          }}
        >
          <Smartphone size={18} aria-hidden="true" />Open in app
        </button>
      )}
      <button type="button" className="toolbar-menu-item" onClick={event => { closeMenu(event.currentTarget); onChangeKey?.(); }}><Search size={18} aria-hidden="true" />Open another note</button>
      <CopyButton text={content} label="Copy text" icon="with-label" className="toolbar-menu-item" />
      {onDuplicate && <button type="button" className="toolbar-menu-item" disabled={duplicateDisabled} onClick={event => { closeMenu(event.currentTarget); onDuplicate(); }}><CopyPlus size={18} aria-hidden="true" />Duplicate note</button>}
      {onRename && <button type="button" className="toolbar-menu-item" onClick={event => { closeMenu(event.currentTarget); onRename(); }}><KeyRound size={18} aria-hidden="true" />Change key</button>}
      {onEditTags && <button type="button" className="toolbar-menu-item" onClick={event => { closeMenu(event.currentTarget); onEditTags(); }}><Tags size={18} aria-hidden="true" />Edit tags</button>}
      {onDelete && <><hr className="toolbar-menu-rule" /><DeleteButton onDelete={onDelete} disabled={deleteDisabled} menu /></>}
    </ToolbarMenu>
  </nav>;
}
