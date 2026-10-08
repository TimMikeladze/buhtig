import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

interface EmptyStateProps {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  icon?: LucideIcon;
}

/** Empty state for lists and pages with no content: icon, one line of what, one of why, and the next step. */
export function EmptyState({ title, description, action, icon: Icon }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      {Icon && (
        <span className="mb-1 inline-flex size-10 items-center justify-center rounded-full border border-[var(--bd)] bg-[var(--hd)] text-[var(--mu)]">
          <Icon size={18} strokeWidth={1.75} />
        </span>
      )}
      <h2 className="text-[15px] font-semibold text-[var(--tx)]">{title}</h2>
      {description && <p className="max-w-sm text-[13px] text-[var(--mu)]">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
