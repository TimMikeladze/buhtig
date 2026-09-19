import type { ReactNode } from "react";

interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  className?: string;
}

/** Page context header with title, description and actions. */
export function PageHeader({ title, description, actions, className = "" }: PageHeaderProps) {
  return (
    <div className={`border-b border-[var(--bd)] bg-[var(--pn)] px-3.5 py-2.5 ${className}`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-sm font-semibold text-[var(--tx)]">{title}</h1>
          {description && <p className="text-xs text-[var(--mu)] mt-1">{description}</p>}
        </div>
        {actions && <div className="flex gap-2 items-center">{actions}</div>}
      </div>
    </div>
  );
}
