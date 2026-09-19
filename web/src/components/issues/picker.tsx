import { Check, Settings } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface PickerOption {
  key: string;
  label: string;
  /** Right-aligned muted text. */
  meta?: string;
  /** Leading swatch color (labels). */
  swatch?: string;
}

interface PickerProps {
  options: PickerOption[];
  selected: string[];
  onSelect: (key: string) => void;
  /** The trigger's content. */
  children: ReactNode;
  filterLabel: string;
  triggerLabel: string;
  triggerClassName?: string;
  align?: "start" | "center" | "end";
}

/** Popover menu with a filter row and selectable rows (selected rows get the accent background and a check). */
export function Picker({ options, selected, onSelect, children, filterLabel, triggerLabel, triggerClassName, align = "start" }: PickerProps) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const rows = options.filter((o) => o.label.toLowerCase().includes(needle));
  return (
    <Popover onOpenChange={(open) => !open && setQ("")}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={triggerLabel} className={triggerClassName}>
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent align={align}>
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={filterLabel}
          aria-label={filterLabel}
          className="w-full border-b border-[var(--bd)] bg-transparent px-2.5 py-1 text-xs text-[var(--tx)] outline-none placeholder:text-[var(--mu)]"
        />
        <div className="max-h-[300px] overflow-y-auto">
          {rows.map((o) => {
            const on = selected.includes(o.key);
            return (
              <button
                key={o.key}
                type="button"
                aria-pressed={on}
                onClick={() => onSelect(o.key)}
                className={cn("flex w-full items-center gap-[6px] border-b border-[var(--bd)] px-2.5 py-[3px] text-left last:border-b-0 hover:bg-[var(--hd)]", on && "bg-[var(--acb)]")}
              >
                <span className="flex size-3 shrink-0 items-center justify-center text-[var(--ac)]">{on && <Check size={11} strokeWidth={2} />}</span>
                {o.swatch && <span className="size-[9px] shrink-0 rounded-[2px]" style={{ backgroundColor: o.swatch }} />}
                <span className="min-w-0 flex-1 truncate text-[var(--tx)]">{o.label}</span>
                {o.meta && <span className="max-w-[45%] truncate text-[10px] text-[var(--mu)]">{o.meta}</span>}
              </button>
            );
          })}
          {rows.length === 0 && <p className="px-2.5 py-1.5 text-[var(--mu)]">Nothing matches.</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** One section of the sidebar column: uppercase label, optional gear picker, then the content. */
export function SideSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="border-b border-[var(--bd)] px-2.5 py-1.5 last:border-b-0">
      <h4 className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--mu)]">
        {title}
        {action}
      </h4>
      {children}
    </div>
  );
}

/** The gear that opens a sidebar picker. */
export function GearIcon() {
  return <Settings size={12} strokeWidth={1.5} />;
}

export const gearButton = "inline-flex size-4 items-center justify-center rounded-[3px] text-[var(--mu)] hover:bg-[var(--hd)] hover:text-[var(--tx)]";
