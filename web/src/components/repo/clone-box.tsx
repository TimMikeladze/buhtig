import { Check, ChevronDown, Code2, Copy, Terminal } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { btnPrimary } from "@/components/controls";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** Where `git clone` points: this server, the repo's smart-HTTP path. */
export function cloneUrl(owner: string, repo: string, origin: string = window.location.origin): string {
  return `${origin}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`;
}

export async function copyText(text: string, what = "Copied"): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(what);
  } catch {
    toast.error("Could not copy: select the text and copy it yourself");
  }
}

/** Icon button that copies `text` and flips to a check for a moment. */
export function CopyButton({ text, what, label = "Copy", className }: { text: string; what?: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => {
        void copyText(text, what);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
      className={cn("inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--mu)] transition-colors hover:bg-[var(--hv)] hover:text-[var(--tx)]", className)}
    >
      {done ? <Check size={14} className="text-[var(--ok)]" /> : <Copy size={14} />}
    </button>
  );
}

interface CloneBoxProps {
  owner: string;
  repo: string;
  className?: string;
}

/** Clone field: the URL in a read-only mono input with a copy button. */
export function CloneBox({ owner, repo, className }: CloneBoxProps) {
  const url = cloneUrl(owner, repo);
  return (
    <div className={cn("flex h-8 min-w-0 items-center gap-1 rounded-md border border-[var(--bd2)] bg-[var(--bg)] pr-0.5 pl-2.5", className)}>
      <input
        readOnly
        value={url}
        aria-label="Clone URL"
        onFocus={(e) => e.currentTarget.select()}
        className="mono min-w-0 flex-1 truncate bg-transparent text-xs text-[var(--tx)] outline-none"
      />
      <CopyButton text={url} what="Clone URL copied" label="Copy clone URL" />
    </div>
  );
}

/** Primary "Code" button: a popover with the HTTPS clone URL and the clone command. */
export function CloneMenu({ owner, repo }: { owner: string; repo: string }) {
  const url = cloneUrl(owner, repo);
  const cmd = `git clone ${url}`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={btnPrimary}>
          <Code2 />
          Code
          <ChevronDown className="-mr-1" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[360px] rounded-lg border-[var(--bd2)] p-0 shadow-[var(--shadow-pop)]">
        <div className="flex items-center gap-2 border-b border-[var(--bd)] px-3.5 py-2.5 text-[13px] font-semibold">
          <Terminal size={14} className="text-[var(--mu)]" />
          Clone over HTTPS
        </div>
        <div className="space-y-2.5 p-3.5">
          <CloneBox owner={owner} repo={repo} />
          <div className="flex h-8 items-center gap-1 rounded-md bg-[var(--hd)] pr-0.5 pl-2.5">
            <code className="min-w-0 flex-1 truncate text-xs text-[var(--mu)]">
              <span className="text-[var(--ac)]">$</span> {cmd}
            </code>
            <CopyButton text={cmd} what="Clone command copied" label="Copy clone command" />
          </div>
          <p className="text-xs text-[var(--mu)]">Private repos: use a personal access token as the password.</p>
        </div>
      </PopoverContent>
    </Popover>
  );
}
