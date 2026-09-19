import { useState } from "react";
import type { ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { btn, btnPrimary } from "@/components/controls";
import { Markdown } from "@/components/markdown";
import { RelativeTime } from "@/components/relative-time";
import { Dot } from "@/components/repo/bits";
import { cn } from "@/lib/utils";
import { MarkdownEditor } from "./editor";

/** Vertical rail with events hanging off it; comment cards sit over the rail at full width. Shared by issues and pull requests. */
export function Timeline({ children, rail = true }: { children: ReactNode; rail?: boolean }) {
  return <div className={cn("relative pl-5", rail && "before:absolute before:bottom-0 before:left-[7px] before:top-0 before:w-px before:bg-[var(--bd)]")}>{children}</div>;
}

/** One line on the rail: a dot, then what happened. */
export function TimelineEvent({ tone = "warn", children }: { tone?: "ok" | "warn" | "error" | "merged"; children: ReactNode }) {
  return (
    <div className="relative flex items-center gap-1.5 py-[3px] text-[11px] text-[var(--mu)]">
      <Dot tone={tone} className="absolute -left-[17px] top-[9px] ring-2 ring-[var(--bg)]" />
      {children}
    </div>
  );
}

interface CommentCardProps {
  id?: string;
  author: string;
  createdAt: string;
  updatedAt?: string;
  body: string;
  /** Right-aligned header note, e.g. "author". */
  badge?: string;
  canEdit?: boolean;
  onSave?: (body: string) => Promise<unknown>;
  onDelete?: () => Promise<unknown>;
  emptyText?: string;
}

/** A comment: header strip (avatar, author, time, badge, actions) over rendered markdown; edits in place with the composer's editor. */
export function CommentCard({ id, author, createdAt, updatedAt, body, badge, canEdit, onSave, onDelete, emptyText = "No description provided." }: CommentCardProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const run = async (fn: () => Promise<unknown>, done?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      done?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };
  const edited = updatedAt && updatedAt !== createdAt;

  return (
    <div id={id} className="relative -ml-5 my-1.5 scroll-mt-10 overflow-hidden rounded border border-[var(--bd)] bg-[var(--pn)]">
      <div className="flex items-center gap-1.5 border-b border-[var(--bd)] bg-[var(--hd)] px-2.5 py-[3px] whitespace-nowrap text-[var(--mu)]">
        <Avatar username={author} className="size-[14px] shrink-0 text-[9px]" />
        <b className="min-w-0 truncate font-semibold text-[var(--tx)]">{author}</b>
        <span className="hidden sm:inline">commented</span>
        <RelativeTime date={createdAt} />
        {edited && <span className="hidden sm:inline">· edited</span>}
        <span className="ml-auto flex shrink-0 items-center gap-2.5 text-[10px]">
          {badge && <span>{badge}</span>}
          {canEdit && onSave && !editing && (
            <button type="button" onClick={() => { setDraft(body); setEditing(true); }} className="text-[var(--mu)] hover:text-[var(--tx)]">
              edit
            </button>
          )}
          {canEdit && onDelete && !editing &&
            (confirming ? (
              <>
                <button type="button" disabled={busy} onClick={() => void run(onDelete, () => setConfirming(false))} className="text-[var(--er)] hover:underline">
                  confirm delete
                </button>
                <button type="button" onClick={() => setConfirming(false)} className="text-[var(--mu)] hover:text-[var(--tx)]">
                  cancel
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirming(true)} className="text-[var(--mu)] hover:text-[var(--er)]">
                delete
              </button>
            ))}
        </span>
      </div>
      {editing ? (
        <div className="p-2.5">
          <MarkdownEditor label="Edit comment" value={draft} onChange={setDraft} disabled={busy} autoFocus />
          {error && <p className="mt-1.5 text-[var(--er)]">{error}</p>}
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className={btn} disabled={busy} onClick={() => { setEditing(false); setError(null); }}>
              Cancel
            </button>
            <button type="button" className={btnPrimary} disabled={busy || !draft.trim()} onClick={() => void run(() => onSave!(draft), () => setEditing(false))}>
              Save
            </button>
          </div>
        </div>
      ) : (
        <div className={cn("px-2.5 py-1.5", !body.trim() && "text-[var(--mu)]")}>
          {body.trim() ? <Markdown content={body} className="prose-md" /> : <em>{emptyText}</em>}
          {error && <p className="mt-1.5 text-[var(--er)]">{error}</p>}
        </div>
      )}
    </div>
  );
}

interface ComposerProps {
  author: string;
  placeholder?: string;
  onSubmit: (body: string) => Promise<unknown>;
  /** Extra actions beside the submit button, e.g. Close issue. */
  actions?: ReactNode;
  submitLabel?: string;
}

/** The "leave a comment" box under a timeline: editor with preview, extra actions, and the primary submit. */
export function Composer({ author, placeholder = "Leave a comment…", onSubmit, actions, submitLabel = "Comment" }: ComposerProps) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!body.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(body);
      setBody("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative -ml-5 my-1.5 overflow-hidden rounded border border-[var(--bd)] bg-[var(--pn)]">
      <div className="flex items-center gap-1.5 border-b border-[var(--bd)] bg-[var(--hd)] px-2.5 py-[3px] text-[var(--mu)]">
        <Avatar username={author} className="size-[14px] shrink-0 text-[9px]" />
        <b className="font-semibold text-[var(--tx)]">{author}</b>
        <span>· new comment</span>
      </div>
      <div className="p-2.5">
        <MarkdownEditor label="Comment" value={body} onChange={setBody} placeholder={placeholder} disabled={busy} onSubmit={() => void submit()} minRows={4} />
        {error && <p className="mt-1.5 text-[var(--er)]">{error}</p>}
        <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
          {actions}
          <button type="button" className={btnPrimary} disabled={busy || !body.trim()} onClick={() => void submit()}>
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
