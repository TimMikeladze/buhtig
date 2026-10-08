import { cn } from "@/lib/utils";

/** Hues that read on both the light and dark canvas with white initials. */
const COLORS = ["#b45309", "#2f6fdb", "#2f8f5b", "#b2479a", "#7c5cd6", "#0f8a8a", "#c2410c", "#4d6a2f"];

/** FNV-1a: spreads short, similar names across the palette. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

interface AvatarProps {
  username: string;
  /** Pixel size; the initial scales with it. */
  size?: number;
  /** Org avatars are squarer than people's. */
  square?: boolean;
  className?: string;
}

/** Initial-letter avatar with a stable colour per name. */
export function Avatar({ username, size = 20, square = false, className }: AvatarProps) {
  if (!username) return null;
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 select-none items-center justify-center font-semibold text-white", square ? "rounded-[22%]" : "rounded-full", className)}
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.45)), backgroundColor: COLORS[hash(username) % COLORS.length] }}
    >
      {username.charAt(0).toUpperCase()}
    </span>
  );
}
