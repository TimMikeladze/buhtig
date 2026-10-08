import { FileTree as PierreFileTree, useFileTree } from "@pierre/trees/react";
import { prepareFileTreeInput, type GitStatusEntry } from "@pierre/trees";
import { useEffect, useMemo, useRef, type CSSProperties, type ReactNode } from "react";

export interface FileTreeProps {
  /** Every path the tree should show, in git order (already sorted). */
  paths: string[];
  /** Path to select and scroll to; the tree follows it as the route changes. */
  selectedPath?: string | null;
  /** Called when a file (never a directory) is chosen. */
  onSelect?: (path: string) => void;
  gitStatus?: GitStatusEntry[];
  header?: ReactNode;
  /** Open every directory on first render. Off for big repos, on for a diff's changed files. */
  expanded?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** App fonts and colours for `@pierre/trees` (custom properties inherit into its shadow root). */
const treeVars = {
  "--trees-bg-override": "var(--pn)",
  "--trees-fg-override": "var(--tx)",
  "--trees-fg-muted-override": "var(--mu)",
  "--trees-bg-muted-override": "var(--hv)",
  "--trees-border-color-override": "var(--bd)",
  "--trees-selected-bg-override": "var(--acb)",
  "--trees-selected-fg-override": "var(--tx)",
  "--trees-selected-focused-border-color-override": "var(--ac)",
  "--trees-accent-override": "var(--ac)",
  "--trees-focus-ring-color-override": "var(--ac)",
  "--trees-font-family-override": "var(--font-sans)",
  "--trees-font-size-override": "13px",
  "--trees-search-bg-override": "var(--bg)",
  "--trees-input-bg-override": "var(--bg)",
  "--trees-padding-inline-override": "6px",
  "--trees-border-radius-override": "6px",
  "--trees-status-added-override": "var(--ok)",
  "--trees-status-deleted-override": "var(--er)",
  "--trees-status-modified-override": "var(--wn)",
  "--trees-status-renamed-override": "var(--merged)",
  "--trees-git-added-color-override": "var(--ok)",
  "--trees-git-deleted-color-override": "var(--er)",
  "--trees-git-modified-color-override": "var(--wn)",
  "--trees-git-renamed-color-override": "var(--merged)",
} as CSSProperties;

/**
 * The repo file tree, from `@pierre/trees`: virtualized rows, fuzzy search
 * (`⌘/Ctrl+P` or `/`), git status colours, keyboard navigation. It renders in
 * a shadow root, so app CSS cannot reach inside it.
 */
export function FileTree({ paths, selectedPath, onSelect, gitStatus, header, expanded = false, className, style }: FileTreeProps) {
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const selectedRef = useRef(selectedPath);
  selectedRef.current = selectedPath;

  // Prepared input parses and sorts the list once, and is what the library wants for lists this size.
  const preparedInput = useMemo(() => prepareFileTreeInput(paths), [paths]);

  const { model } = useFileTree({
    preparedInput,
    flattenEmptyDirectories: true,
    initialExpansion: expanded ? "open" : 1,
    search: true,
    gitStatus,
    onSelectionChange: (selected) => {
      const path = selected[0];
      // Directories toggle open; only files are a navigation.
      if (!path || path === selectedRef.current || model.getItem(path)?.isDirectory()) return;
      onSelectRef.current?.(path);
    },
  });

  useEffect(() => {
    model.resetPaths({ preparedInput });
  }, [model, preparedInput]);

  useEffect(() => {
    model.setGitStatus(gitStatus);
  }, [model, gitStatus]);

  useEffect(() => {
    if (!selectedPath) return;
    const item = model.getItem(selectedPath);
    if (!item || item.isSelected()) return;
    item.select();
    model.scrollToPath(selectedPath, { offset: "nearest" });
  }, [model, selectedPath, preparedInput]);

  // ⌘/Ctrl+P opens the tree's own search, wherever focus is on the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "p" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      e.preventDefault();
      model.openSearch();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [model]);

  return <PierreFileTree model={model} header={header} className={className} style={{ ...treeVars, ...style }} />;
}
