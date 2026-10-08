import { useState } from "react";
import type { ReactNode } from "react";
import { Check, Eye, GitMerge, MoreHorizontal, Pencil, Trash2, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { btn, btnPrimary } from "@/components/controls";
import { Markdown } from "@/components/markdown";
import { RelativeTime } from "@/components/relative-time";
import { Pill } from "@/components/repo/bits";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { MarkdownEditor } from "./editor";

/**
 * Conversation column: a 48px avatar gutter (from sm) with a vertical rail behind the cards; events hang off the rail.
 * Shared by issues and pull requests. The rail sits 20px into the content column on every width.
 */
export function Timeline({ children, rail = true, className }: { children: ReactNode; rail?: boolean; className?: string }) {
  return (
    <div className={cn("relative sm:pl-12", rail && "before:absolute before:top-0 before:bottom-0 before:left-5 before:w-0.5 before:bg-[var(--bd)] sm:before:left-[68px]", className)}>
      {children}
    </div>
  );
}

/** Avatar placed in the timeline's gutter beside a card (hidden on phones, where the card header shows a small one). */
export function GutterAvatar({ username }: { username: string }) {
  return (
    <span className="absolute top-0 -left-12 hidden sm:block">
      <Avatar username={username} size={32} />
    </span>
  );
}

type Tone = "ok" | "warn" | "error" | "merged";

const TONE_ICON: Record<Tone, LucideIcon> = { ok: Check, warn: Eye, error: X, merged: GitMerge };
const TONE_CHIP: Record<Tone, string> = {
  ok: "bg-[var(--ok)] text-white",
  error: "bg-[var(--er)] text-white",
  merged: "bg-[var(--merged)] text-white",
  warn: "bg-[var(--hd)] text-[var(--mu)] border border-[var(--bd2)]",
};

/** One line on the rail: a round icon chip, then what happened. */
export function TimelineEvent({ tone = "warn", icon, children }: { tone?: Tone; icon?: LucideIcon; children: ReactNode }) {
  const Icon = icon ?? TONE_ICON[tone];
  return (
    <div className="relative flex min-h-10 items-center gap-2.5 py-1.5 pl-2 text-[13px] text-[var(--mu)]">
      <span className={cn("relative z-[1] inline-flex size-6 shrink-0 items-center justify-center rounded-full ring-4 ring-[var(--bg)]", TONE_CHIP[tone])}>
        <Icon size={13} strokeWidth={2.25} aria-hidden />
      </span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </div>
  );
}

/** Shared card frame: gutter avatar, bordered panel with a little caret pointing at the avatar. */
export function TimelineCard({ author, id, className, children }: { author: string; id?: string; className?: string; children: ReactNode }) {
  return (
    <div id={id} className="relative my-4 scroll-mt-16 first:mt-0">
      <GutterAvatar username={author} />
      <div
        className={cn(
          "relative rounded-lg border border-[var(--bd)] bg-[var(--pn)]",
          "sm:before:absolute sm:before:top-[11px] sm:before:-left-[6px] sm:before:size-2.5 sm:before:rotate-45 sm:before:border-b sm:before:border-l sm:before:border-[var(--bd)] sm:before:bg-[var(--hd)]",
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** Header strip of a timeline card: author, what they did, when; actions to the right. */
export function CardHeader({ author, children, right }: { author: string; children?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex min-h-10 items-center gap-1.5 rounded-t-lg border-b border-[var(--bd)] bg-[var(--hd)] px-3 py-1.5 text-[13px] whitespace-nowrap text-[var(--mu)] sm:px-4">
      <span className="sm:hidden">
        <Avatar username={author} size={20} />
      </span>
      <b className="min-w-0 truncate font-semibold text-[var(--tx)]">{author}</b>
      {children}
      {right && <span className="ml-auto flex shrink-0 items-center gap-1.5">{right}</span>}
    </div>
  );
}

interface CommentCardProps {
  id?: string;
  author: string;
  createdAt: string;
  updatedAt?: string;
  body: string;
  /** Header note, e.g. "author". */
  badge?: string;
  canEdit?: boolean;
  onSave?: (body: string) => Promise<unknown>;
  onDelete?: () => Promise<unknown>;
  emptyText?: string;
}

/** A comment: avatar in the gutter, header strip (author, time, badge, ⋯ menu) over rendered markdown; edits in place. */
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
  const canSave = canEdit && onSave && !editing;
  const canDelete = canEdit && onDelete && !editing;

  return (
    <TimelineCard id={id} author={author}>
      <CardHeader
        author={author}
        right={
          <>
            {badge && <Pill className="hidden capitalize sm:inline-flex">{badge}</Pill>}
            {(canSave || canDelete) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label="Comment actions" className="inline-flex size-7 items-center justify-center rounded-md text-[var(--mu)] hover:bg-[var(--hv)] hover:text-[var(--tx)]">
                    <MoreHorizontal size={16} />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  {canSave && (
                    <DropdownMenuItem
                      onSelect={() => {
                        setDraft(body);
                        setEditing(true);
                      }}
                    >
                      <Pencil /> Edit
                    </DropdownMenuItem>
                  )}
                  {canDelete && (
                    <DropdownMenuItem variant="destructive" onSelect={() => setConfirming(true)}>
                      <Trash2 /> Delete
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
      >
        <span className="hidden sm:inline">commented</span>
        <RelativeTime date={createdAt} />
        {edited && <span className="hidden sm:inline">· edited</span>}
      </CardHeader>
      {confirming && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--bd)] bg-[color-mix(in_srgb,var(--er)_8%,transparent)] px-4 py-2 text-[13px]">
          <span className="text-[var(--tx)]">Delete this comment? This can't be undone.</span>
          <span className="ml-auto flex gap-2">
            <button type="button" className={btn} onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button type="button" disabled={busy} onClick={() => void run(onDelete!, () => setConfirming(false))} className={cn(btn, "border-[var(--er)] bg-[var(--er)] text-white hover:bg-[var(--er)] hover:opacity-90")}>
              Delete
            </button>
          </span>
        </div>
      )}
      {editing ? (
        <div className="p-3 sm:p-4">
          <MarkdownEditor label="Edit comment" value={draft} onChange={setDraft} disabled={busy} autoFocus />
          {error && <p className="mt-2 text-[var(--er)]">{error}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              className={btn}
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setError(null);
              }}
            >
              Cancel
            </button>
            <button type="button" className={btnPrimary} disabled={busy || !draft.trim()} onClick={() => void run(() => onSave!(draft), () => setEditing(false))}>
              Save
            </button>
          </div>
        </div>
      ) : (
        <div className={cn("px-3 py-3 sm:px-4", !body.trim() && "text-[var(--mu)]")}>
          {body.trim() ? <Markdown content={body} className="prose-md" /> : <em>{emptyText}</em>}
          {error && <p className="mt-2 text-[var(--er)]">{error}</p>}
        </div>
      )}
    </TimelineCard>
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

/** The "add a comment" block under a timeline: your avatar in the gutter, the editor, extra actions, and the primary submit. */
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
    <div className="relative mt-6 border-t-2 border-[var(--bd)] bg-[var(--bg)] pt-6">
      <span className="absolute top-6 -left-12 hidden sm:block">
        <Avatar username={author} size={32} />
      </span>
      <h2 className="mb-2 text-[14px] font-semibold text-[var(--tx)]">Add a comment</h2>
      <MarkdownEditor label="Comment" value={body} onChange={setBody} placeholder={placeholder} disabled={busy} onSubmit={() => void submit()} minRows={5} />
      {error && <p className="mt-2 text-[var(--er)]">{error}</p>}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {actions}
        <button type="button" className={btnPrimary} disabled={busy || !body.trim()} onClick={() => void submit()}>
          {submitLabel}
        </button>
      </div>
    </div>
  );
}
