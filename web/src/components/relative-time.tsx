interface RelativeTimeProps {
  date: string | Date;
  className?: string;
}

/** Display time relative to now (e.g., "2 hours ago"), with title showing exact time. */
export function RelativeTime({ date, className }: RelativeTimeProps) {
  try {
    const parsed = typeof date === "string" ? new Date(date) : date;
    if (isNaN(parsed.getTime())) {
      return <span className={className}>—</span>;
    }
    const now = new Date();
    const diffMs = now.getTime() - parsed.getTime();
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHour = Math.floor(diffMin / 60);
    const diffDay = Math.floor(diffHour / 24);

    let text: string;
    if (diffSec < 60) text = "just now";
    else if (diffMin < 60) text = `${diffMin}m ago`;
    else if (diffHour < 24) text = `${diffHour}h ago`;
    else if (diffDay < 7) text = `${diffDay}d ago`;
    else {
      const weeks = Math.floor(diffDay / 7);
      text = `${weeks}w ago`;
    }

    return (
      <time dateTime={parsed.toISOString()} title={parsed.toLocaleString()} className={className}>
        {text}
      </time>
    );
  } catch {
    return <span className={className}>—</span>;
  }
}
