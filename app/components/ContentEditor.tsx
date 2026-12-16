"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CopyButton } from "./CopyButton";
import { primaryButtonClass, secondaryButtonClass } from "./controlStyles";
import { useAssetUrls } from "./NoteImage";
import { useNoteSession } from "./NoteSession";
import { ToolbarTooltip } from "./ToolbarButton";

const noSubscribe = () => () => {};
/** Apple keyboards save with ⌘S; everything else with Ctrl+S. */
const isApple = () => /Mac|iPhone|iPad|iPod/.test(navigator.platform);

interface ContentEditorProps {
  content: string;
  onChange: (content: string) => void;
  onSave: () => void;
  onCancel: () => void;
  isSaving: boolean;
  saveError: string | null;
  isNew: boolean;
  /** Whether this deployment can store images. */
  imagesEnabled?: boolean;
}

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Alt text from a file name: no extension, no markdown-significant brackets. */
function altFromName(name: string): string {
  return name.replace(/\.[^.]+$/, "").replace(/[[\]\\\n\r]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

function imageFiles(list: FileList | null | undefined): File[] {
  return Array.from(list ?? []).filter(file => file.type.startsWith("image/"));
}

function isValidUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function ContentEditor({
  content,
  onChange,
  onSave,
  onCancel,
  isSaving,
  saveError,
  isNew,
  imagesEnabled = false,
}: ContentEditorProps) {
  const { noteFetch } = useNoteSession();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef(content);
  const [uploads, setUploads] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const { register } = useAssetUrls() ?? {};
  const uploading = uploads > 0;
  const apple = useSyncExternalStore(noSubscribe, isApple, () => false);

  useEffect(() => {
    contentRef.current = content;
  }, [content]);

  function replaceContent(next: string) {
    contentRef.current = next;
    onChange(next);
  }

  /** Inserts as its own paragraph at the caret, so the image renders as a block. */
  function insertAtCaret(snippet: string) {
    const current = contentRef.current;
    const textarea = textareaRef.current;
    const start = textarea && document.activeElement === textarea ? textarea.selectionStart : current.length;
    const end = textarea && document.activeElement === textarea ? textarea.selectionEnd : current.length;
    const before = current.slice(0, start);
    const after = current.slice(end);
    const lead = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
    const trail = after === "" ? "\n" : after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
    replaceContent(before + lead + snippet + trail + after);
    const caret = before.length + lead.length + snippet.length + trail.length;
    setTimeout(() => {
      textarea?.setSelectionRange(caret, caret);
      textarea?.focus();
    }, 0);
  }

  async function uploadImage(file: File) {
    if (!IMAGE_TYPES.includes(file.type)) {
      setUploadError("Images must be PNG, JPEG, GIF, or WebP.");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setUploadError("Images are limited to 5 MB.");
      return;
    }
    if (isNew) {
      setUploadError("Save this note first, then add images.");
      return;
    }
    setUploadError(null);
    setUploads(count => count + 1);
    let snippet: string | null = null;
    try {
      const res = await noteFetch("/api/assets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content_type: file.type, size: file.size }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 404) throw new Error("Save this note first, then add images.");
      if (!res.ok) throw new Error(data.error || "Couldn't add image. Try again.");
      snippet = `![${altFromName(file.name)}](marker-asset:${data.asset_id})`;
      insertAtCaret(snippet);
      const put = await fetch(data.upload_url, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
      if (!put.ok) throw new Error("Upload failed. Try again.");
      register?.(data.asset_id, data.url);
    } catch (err) {
      if (snippet) {
        const current = contentRef.current;
        const at = current.indexOf(snippet);
        if (at >= 0) replaceContent(current.slice(0, at) + current.slice(at + snippet.length).replace(/^\n/, ""));
      }
      setUploadError(err instanceof Error && err.message !== "Failed to fetch" ? err.message : "Upload failed. Try again.");
    } finally {
      setUploads(count => count - 1);
    }
  }

  function uploadAll(files: File[]) {
    for (const file of files) void uploadImage(file);
  }
  const lastEscPressRef = useRef<number | null>(null);
  const [showEscHint, setShowEscHint] = useState(false);
  const escTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        // Holding Save through a conflict must never confirm the overwrite.
        if (!e.repeat && !isSaving && !uploading) {
          onSave();
        }
        return;
      }

      if (e.key === "Escape") {
        if (e.repeat) return;
        const now = Date.now();
        const lastPress = lastEscPressRef.current;

        if (lastPress !== null && now - lastPress < 500) {
          e.preventDefault();
          if (!isSaving) {
            onCancel();
          }
          lastEscPressRef.current = null;
          setShowEscHint(false);
          if (escTimeoutRef.current) {
            clearTimeout(escTimeoutRef.current);
            escTimeoutRef.current = null;
          }
        } else {
          lastEscPressRef.current = now;
          setShowEscHint(true);
          if (escTimeoutRef.current) {
            clearTimeout(escTimeoutRef.current);
          }
          escTimeoutRef.current = setTimeout(() => {
            setShowEscHint(false);
            lastEscPressRef.current = null;
            escTimeoutRef.current = null;
          }, 500);
        }
      } else {
        lastEscPressRef.current = null;
        setShowEscHint(false);
        if (escTimeoutRef.current) {
          clearTimeout(escTimeoutRef.current);
          escTimeoutRef.current = null;
        }
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      if (escTimeoutRef.current) {
        clearTimeout(escTimeoutRef.current);
      }
    };
  }, [onSave, onCancel, isSaving, uploading]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const pastedImages = imagesEnabled ? imageFiles(e.clipboardData.files) : [];
    if (pastedImages.length > 0) {
      e.preventDefault();
      uploadAll(pastedImages);
      return;
    }

    const selectionStart = textarea.selectionStart;
    const selectionEnd = textarea.selectionEnd;
    const hasSelection = selectionStart !== selectionEnd;

    if (!hasSelection) return;

    const pastedText = e.clipboardData.getData("text/plain").trim();
    if (!isValidUrl(pastedText)) return;

    e.preventDefault();

    const selectedText = content.substring(selectionStart, selectionEnd);
    const linkMarkdown = `[${selectedText}](${pastedText})`;

    const newContent =
      content.substring(0, selectionStart) +
      linkMarkdown +
      content.substring(selectionEnd);

    onChange(newContent);

    // Set cursor position after the inserted link
    setTimeout(() => {
      const newPosition = selectionStart + linkMarkdown.length;
      textarea.setSelectionRange(newPosition, newPosition);
      textarea.focus();
    }, 0);
  }

  return (
    <div className="fixed inset-0 bg-background z-50 flex flex-col">
      <div className="note-shell mt-6 shrink-0">
        <div role="group" aria-label="Editor actions" className="editor-toolbar">
          <div className="flex flex-wrap items-center gap-2">
            {imagesEnabled && <>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isSaving}
                className={secondaryButtonClass()}
              >
                {uploading ? "Uploading…" : "Insert image"}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept={IMAGE_TYPES.join(",")}
                multiple
                hidden
                aria-label="Choose images"
                onChange={(e) => {
                  uploadAll(imageFiles(e.target.files));
                  e.target.value = "";
                }}
              />
            </>}
            <CopyButton text={content} disabled={isSaving} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={onCancel}
              disabled={isSaving}
              className={secondaryButtonClass()}
            >
              {showEscHint ? "Esc again to cancel" : "Cancel"}
            </button>
            <button
              onClick={onSave}
              disabled={isSaving || uploading}
              aria-keyshortcuts={apple ? "Meta+S" : "Control+S"}
              className={`group relative ${primaryButtonClass()}`}
            >
              {isSaving ? "Saving…" : "Save"}
              <ToolbarTooltip label={apple ? "⌘S" : "Ctrl+S"} align="end" />
            </button>
          </div>
        </div>
      </div>
      <div className="note-shell flex min-h-0 flex-1 flex-col py-4">
        {saveError && <div role="alert" className="banner-error mb-2">{saveError}</div>}
        {uploadError && (
          <p role="alert" className="mb-2 text-sm text-danger">{uploadError}</p>
        )}
        <textarea
          ref={textareaRef}
          value={content}
          onChange={(e) => onChange(e.target.value)}
          onPaste={handlePaste}
          onDragOver={(e) => {
            if (imagesEnabled && e.dataTransfer.types.includes("Files")) e.preventDefault();
          }}
          onDrop={(e) => {
            const dropped = imagesEnabled ? imageFiles(e.dataTransfer.files) : [];
            if (dropped.length === 0) return;
            e.preventDefault();
            uploadAll(dropped);
          }}
          placeholder="Write markdown…"
          aria-label="Note content"
          disabled={isSaving}
          className="min-h-0 flex-1 resize-none bg-background font-mono text-base leading-(--prose-line) text-foreground placeholder-muted outline-none"
        />
      </div>
    </div>
  );
}
