import { useId, useState } from "react";
import { Markdown } from "@/components/markdown";
import { textarea } from "@/components/controls";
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

/** Markdown editor with Write and Preview tabs. Preview goes through the same safe renderer as posted content. */
export function MarkdownEditor({ value, onChange, placeholder, disabled, onSubmit, label, autoFocus, minRows = 5 }: EditorProps) {
  const [tab, setTab] = useState<"write" | "preview">("write");
  const id = useId();
  const tabBtn = (id: "write" | "preview", text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      onClick={() => setTab(id)}
      className={cn("border-b-2 border-transparent px-2.5 py-[3px] text-[var(--mu)] hover:text-[var(--tx)]", tab === id && "border-[var(--ac)] font-semibold text-[var(--tx)]")}
    >
      {text}
    </button>
  );
  return (
    <div>
      <div role="tablist" className="-mb-px flex items-end">
        {tabBtn("write", "Write")}
        {tabBtn("preview", "Preview")}
        <span className="ml-auto pb-[3px] text-[10px] text-[var(--mu)]">Markdown · raw HTML off</span>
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
          className={textarea}
        />
      ) : (
        <div className="min-h-[84px] rounded-[3px] border border-[var(--bd)] bg-[var(--bg)] px-2 py-1">
          {value.trim() ? <Markdown content={value} className="prose-md" /> : <p className="text-[var(--mu)]">Nothing to preview</p>}
        </div>
      )}
    </div>
  );
}
