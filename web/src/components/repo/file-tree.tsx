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

  return <PierreFileTree model={model} header={header} className={className} style={style} />;
}
