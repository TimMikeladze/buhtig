import { useId, useState } from "react";
import { Markdown } from "@/components/markdown";
import { segment, segmented } from "@/components/controls";
import { cn } from "@/lib/utils";

interface EditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Called on Cmd/Ctrl+Enter. */
  onSubmit?: () => void;
  label: string;
  autoFocus?: boolean;
  minRows?: number;
}

/** Markdown editor with Write and Preview tabs in one bordered unit. Preview goes through the same safe renderer as posted content. */
export function MarkdownEditor({ value, onChange, placeholder, disabled, onSubmit, label, autoFocus, minRows = 5 }: EditorProps) {
  const [tab, setTab] = useState<"write" | "preview">("write");
  const id = useId();
  const tabBtn = (t: "write" | "preview", text: string) => (
    <button type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn(segment, "aria-selected:bg-[var(--pn)] aria-selected:text-[var(--tx)] aria-selected:shadow-[0_1px_2px_rgb(0_0_0/0.08)]")}>
      {text}
    </button>
  );
  return (
    <div className="overflow-hidden rounded-lg border border-[var(--bd2)] bg-[var(--pn)] transition-shadow focus-within:border-[var(--ac)] focus-within:ring-2 focus-within:ring-[color-mix(in_srgb,var(--ac)_22%,transparent)]">
      <div className="flex items-center gap-2 border-b border-[var(--bd)] bg-[var(--hd)] px-2 py-1.5">
        <div role="tablist" className={cn(segmented, "h-7")}>
          {tabBtn("write", "Write")}
          {tabBtn("preview", "Preview")}
        </div>
        <span className="ml-auto hidden text-[11px] text-[var(--mu)] sm:inline">
          Markdown supported{onSubmit ? " · ⌘↵ to submit" : ""}
        </span>
      </div>
      {tab === "write" ? (
        <textarea
          id={id}
          aria-label={label}
          value={value}
          rows={minRows}
          autoFocus={autoFocus}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (onSubmit && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              onSubmit();
            }
          }}
          className="block min-h-[96px] w-full resize-y bg-transparent px-3 py-2.5 text-[13px] leading-relaxed text-[var(--tx)] outline-none placeholder:text-[var(--mu)] disabled:opacity-60"
        />
      ) : (
        <div className="min-h-[96px] px-3 py-2.5">
          {value.trim() ? <Markdown content={value} className="prose-md" /> : <p className="text-[var(--mu)]">Nothing to preview</p>}
        </div>
      )}
    </div>
  );
}
