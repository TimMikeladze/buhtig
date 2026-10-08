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
      <PopoverContent align={align} className="w-[280px] overflow-hidden rounded-lg border-[var(--bd2)] shadow-[var(--shadow-pop)]">
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={filterLabel}
          aria-label={filterLabel}
          className="h-10 w-full border-b border-[var(--bd)] bg-transparent px-3 text-[13px] text-[var(--tx)] outline-none placeholder:text-[var(--mu)]"
        />
        <div className="max-h-[300px] overflow-y-auto p-1">
          {rows.map((o) => {
            const on = selected.includes(o.key);
            return (
              <button
                key={o.key}
                type="button"
                aria-pressed={on}
                onClick={() => onSelect(o.key)}
                className={cn("flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-[var(--hv)]", on && "font-medium")}
              >
                <span className="flex size-3.5 shrink-0 items-center justify-center text-[var(--ac)]">{on && <Check size={14} strokeWidth={2.25} />}</span>
                {o.swatch && <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: o.swatch }} />}
                <span className="min-w-0 flex-1 truncate text-[var(--tx)]">{o.label}</span>
                {o.meta && <span className="max-w-[45%] truncate text-[11px] text-[var(--mu)]">{o.meta}</span>}
              </button>
            );
          })}
          {rows.length === 0 && <p className="px-2 py-2 text-[var(--mu)]">Nothing matches.</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** One section of the sidebar column: small muted heading, optional gear picker, then the content. */
export function SideSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="border-b border-[var(--bd)] py-3.5 first:pt-0 last:border-b-0">
      <h4 className="mb-2 flex min-h-6 items-center justify-between text-xs font-semibold text-[var(--mu)]">
        {title}
        {action}
      </h4>
      <div className="text-[13px]">{children}</div>
    </div>
  );
}

/** The gear that opens a sidebar picker. */
export function GearIcon() {
  return <Settings size={15} strokeWidth={1.75} />;
}

export const gearButton =
  "inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[var(--mu)] transition-colors hover:bg-[var(--hv)] hover:text-[var(--tx)] focus-visible:outline-2 focus-visible:outline-[var(--ring)] data-[state=open]:bg-[var(--hv)] data-[state=open]:text-[var(--tx)]";
