import type { ReactNode } from "react";
import { container } from "@/components/repo/repo-bar";
import { CollapsibleHeader, CompactBar, CompactTitle } from "@/components/sticky-toolbar";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

/** Page title band for screens outside a repo; scrolled away, the title and actions stay in the sticky toolbar. */
export function PageHeader({ title, description, actions, className }: PageHeaderProps) {
  return (
    <CollapsibleHeader compact={<CompactBar actions={actions}><CompactTitle>{title}</CompactTitle></CompactBar>} className={cn("border-b border-[var(--bd)] bg-[var(--pn)]", className)}>
      <div className={cn(container, "flex flex-wrap items-end justify-between gap-3 py-5")}>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-[-0.01em] text-[var(--tx)]">{title}</h1>
          {description && <p className="mt-1 text-[13px] text-[var(--mu)]">{description}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
    </CollapsibleHeader>
  );
}
