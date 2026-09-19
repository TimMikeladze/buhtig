import { cn } from "@/lib/utils";

interface AvatarProps {
  username: string;
  className?: string;
}

/** User avatar with initials. Colors from design system fixed extras. */
export function Avatar({ username, className }: AvatarProps) {
  if (!username) return null;

  const initials = username.charAt(0).toUpperCase();
  const colorIndex = username.charCodeAt(0) % 4;
  const colors = ["var(--ac)", "#5b8def", "#3aa676", "#c75fa8"];
  const bgColor = colors[colorIndex];

  return (
    <div
      className={cn("inline-flex items-center justify-center rounded text-xs font-semibold text-[var(--bg)]", className)}
      style={{
        backgroundColor: bgColor,
        borderRadius: "3px",
      }}
    >
      {initials}
    </div>
  );
}
