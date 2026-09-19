import { AppLink } from "@/components/app-link";
import { labelStyle } from "@/lib/issues";
import type { Label } from "@/lib/types";
import { cn } from "@/lib/utils";

/** A label as a small bordered chip tinted with the label's own color. Links to the filtered list when `href` is given. */
export function LabelChip({ label, href, className }: { label: Pick<Label, "name" | "color" | "description">; href?: string; className?: string }) {
  const cls = cn("inline-block max-w-full truncate rounded-[3px] border px-1.5 text-[10px] font-semibold leading-[16px]", className);
  if (href) {
    return (
      <AppLink href={href} title={label.description || label.name} style={labelStyle(label.color)} className={cls}>
        {label.name}
      </AppLink>
    );
  }
  return (
    <span title={label.description || label.name} style={labelStyle(label.color)} className={cls}>
      {label.name}
    </span>
  );
}
