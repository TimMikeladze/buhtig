/**
 * The one module that imports `@pierre/diffs`. It pulls in Shiki, so every
 * other module goes through here rather than importing the library directly.
 */
import { processPatch, type FileDiffMetadata } from "@pierre/diffs";
import { useEffect, useState } from "react";
import { useTheme } from "@/components/theme-provider";
import { patchable, toPatch } from "./pierre-patch";
import type { DiffFile } from "./types";

export type { FileDiffMetadata };
export type DiffLayout = "split" | "unified";

/** Parsed diffs aligned with `files`: null where the file has no hunks to draw. */
export function toFileDiffs(files: DiffFile[], cacheKeyPrefix?: string): (FileDiffMetadata | null)[] {
  const out: (FileDiffMetadata | null)[] = files.map(() => null);
  const inputs = patchable(files);
  if (inputs.length === 0) return out;
  const parsed = processPatch(toPatch(files), cacheKeyPrefix);
  inputs.forEach(({ index }, i) => {
    out[index] = parsed.files[i] ?? null;
  });
  return out;
}

/** What `@pierre/diffs` and `@pierre/trees` should render as, following the app theme. */
export function useCodeTheme(): "light" | "dark" {
  return useTheme().resolved;
}

const PREFIX = "buhtig.code.";

/** A viewer preference kept in `localStorage`, shared by every code surface. */
export function useCodePref<T extends string | boolean>(key: string, fallback: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) return fallback;
    return (typeof fallback === "boolean" ? raw === "true" : raw) as T;
  });
  useEffect(() => {
    localStorage.setItem(PREFIX + key, String(value));
  }, [key, value]);
  return [value, setValue];
}
