import { AppLink } from "@/components/app-link";
import { labelStyle } from "@/lib/issues";
import type { Label } from "@/lib/types";
import { cn } from "@/lib/utils";

/** A label as a small pill tinted with the label's own color. Links to the filtered list when `href` is given. */
export function LabelChip({ label, href, className }: { label: Pick<Label, "name" | "color" | "description">; href?: string; className?: string }) {
  const cls = cn("inline-block max-w-full truncate rounded-full border px-2 text-xs font-medium leading-[18px]", className);
  if (href) {
    return (
      <AppLink href={href} title={label.description || label.name} style={labelStyle(label.color)} className={cn(cls, "hover:brightness-95")}>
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
