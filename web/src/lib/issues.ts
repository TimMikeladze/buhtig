import type { Issue, Label, UserRef } from "./types.ts";

export type IssueState = "open" | "closed";

/** The list screen's URL state: `?state=closed&labels=bug,ui&assignee=ana&milestone=2`. */
export interface IssueSearch {
  state?: IssueState | "all";
  labels?: string;
  assignee?: string;
  milestone?: string;
}

export function parseIssueSearch(search: Record<string, unknown>): IssueSearch {
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return {
    state: search.state === "closed" ? "closed" : search.state === "all" ? "all" : undefined,
    labels: str(search.labels),
    assignee: str(search.assignee),
    milestone: str(search.milestone),
  };
}

export const labelNames = (labels: string | undefined): string[] => (labels ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** `state` is omitted for "open" (the default) so the plain list URL stays clean. */
export function issueSearch(state: IssueState | "all", labels: string[], assignee: string | undefined, milestone?: string): IssueSearch {
  return {
    state: state === "open" ? undefined : state,
    labels: labels.length ? labels.join(",") : undefined,
    assignee: assignee || undefined,
    milestone: milestone || undefined,
  };
}

export function toggle<T>(list: T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

/** A label's `#rrggbb`; the API stores six hex digits, with or without the `#`. */
export function labelHex(color: string): string {
  return /^#?[0-9a-fA-F]{6}$/.test(color) ? `#${color.replace("#", "")}` : "#8d877a";
}

export function isHexColor(value: string): boolean {
  return /^#?[0-9a-fA-F]{6}$/.test(value.trim());
}

/** Chip colors from the label's own hex: text pulled toward the theme text color so it stays readable in both themes. */
export function labelStyle(color: string): { color: string; borderColor: string; backgroundColor: string } {
  const hex = labelHex(color);
  return {
    color: `color-mix(in srgb, ${hex} 55%, var(--tx))`,
    borderColor: `color-mix(in srgb, ${hex} 55%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${hex} 14%, transparent)`,
  };
}

const PRESETS = ["b60205", "d93f0b", "fbca04", "0e8a16", "006b75", "1d76db", "5319e7", "ededed"];

/** A starting color for a new label: cycles through presets by how many labels exist. */
export function presetColor(existing: number): string {
  return PRESETS[existing % PRESETS.length]!;
}

/** Usernames that may be assigned: everyone we know of, current assignees included, unique and sorted. */
export function assignableUsers(...groups: (UserRef[] | undefined)[]): UserRef[] {
  const byName = new Map<string, UserRef>();
  for (const g of groups) for (const u of g ?? []) if (!byName.has(u.username)) byName.set(u.username, u);
  return [...byName.values()].sort((a, b) => a.username.localeCompare(b.username));
}

/** Whether `user` may edit the text of something authored by `author`: the author or anyone with write. */
export function canEditText(user: string, author: string, permission: string | undefined): boolean {
  return user === author || permission === "write" || permission === "admin";
}

export const canTriage = (permission: string | undefined): boolean => permission === "write" || permission === "admin";

export function issueCountLabel(n: number, cap = 100): string {
  return n >= cap ? `${cap}+` : String(n);
}

export const isPull = (i: Pick<Issue, "kind">): boolean => i.kind === "pull";

export function sameLabelSet(a: Label[], b: Label[]): boolean {
  return a.length === b.length && a.every((l) => b.some((m) => m.id === l.id));
}
