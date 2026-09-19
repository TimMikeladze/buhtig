import { toast } from "sonner";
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

interface CloneBoxProps {
  owner: string;
  repo: string;
  className?: string;
}

/** Segmented clone field: label cell, URL (ellipsis), copy action. */
export function CloneBox({ owner, repo, className }: CloneBoxProps) {
  const url = cloneUrl(owner, repo);
  return (
    <div className={cn("flex h-[22px] min-w-0 overflow-hidden rounded-[3px] border border-[var(--bd)] bg-[var(--pn)]", className)}>
      <span className="border-r border-[var(--bd)] bg-[var(--hd)] px-2 leading-[20px] text-[var(--mu)]">HTTP</span>
      <code className="min-w-0 flex-1 select-all overflow-hidden text-ellipsis whitespace-nowrap px-2 leading-[20px]" title={url}>
        {url}
      </code>
      <button
        type="button"
        onClick={() => void copyText(url, "Clone URL copied")}
        className="border-l border-[var(--bd)] px-2 leading-[20px] text-[var(--mu)] hover:text-[var(--tx)]"
      >
        copy
      </button>
    </div>
  );
}
