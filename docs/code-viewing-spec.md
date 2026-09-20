# buhtig — code viewing (v1)

Rebuild file browsing, file viewing and diff viewing on two libraries from
Pierre:

- **[`@pierre/trees`](https://trees.software)** — path-first file tree in a
  shadow root: virtualized rows, search, git status, icons, keyboard nav.
- **[`@pierre/diffs`](https://diffs.com)** — Shiki-backed file and diff
  rendering: split/unified, inline word diffs, line selection, annotations,
  hunk expansion, virtualization, worker highlighting.

Goal: the best code navigator on the web. Everything here replaces
`web/src/lib/highlight.ts`, `web/src/lib/diff.ts`,
`components/repo/code-viewer.tsx` and the hand-rolled diff renderer.

## What changes

| Before | After |
| --- | --- |
| highlight.js per-line HTML, `dangerouslySetInnerHTML` | Shiki via `@pierre/diffs`, rendered in a shadow root |
| hand-written unified diff renderer, unified only | `CodeView` from `@pierre/diffs/react`: split or unified, inline change highlighting, hunk expansion |
| one directory listing per page load, no repo-wide tree | persistent `@pierre/trees` sidebar with the whole ref's paths, fuzzy search, `⌘/Ctrl+P` jump |
| no per-file nav on diffs | changed-file tree beside a diff, with git status colours |

The directory listing (`TreeView`) stays: it is the "what is in this folder,
who touched it last" page. The new tree is navigation, not a listing.

## Server

One new endpoint, because the tree needs every path at a ref in one shot:

```
GET /api/v1/repos/:owner/:repo/paths/<ref>
→ { ref, commit, truncated: boolean, paths: string[] }
```

`git ls-tree -r --name-only --full-tree <commit>`, capped at `MAX_TREE_PATHS`
(50 000) with `truncated: true` past the cap. `@pierre/trees` sorts them
itself (git's own order is not the tree's).

## Client modules

**`web/src/lib/pierre.ts` is the only module that imports `@pierre/diffs`.**
It pulls Shiki, so everything else imports this module. It owns:

- `useCodeTheme()` — the app theme as `themeType` for both libraries
  (`@pierre/diffs` defaults to the `pierre-light` / `pierre-dark` themes).
- `useCodePref(key, fallback)` — a viewer preference in `localStorage`.
- `toPatch(files)` — rebuilds a git-format patch from our API's per-file hunk
  text (our `DiffFile.patch` carries hunks only, no `diff --git` header).
- `toFileDiffs(files)` — `toPatch` + `processPatch`, returning
  `FileDiffMetadata[]` aligned with the input files. Files with no patch
  (binary, pure rename, too large) yield `null` and render as a note.
- `gitStatusFor(file)` / `diffNote(file)` — changed-file tree status and the
  note shown for a file with no hunks.

Pure functions live in `web/src/lib/pierre-patch.ts` so they can be unit
tested without loading Shiki.

## Components

- `components/repo/code-panel.tsx` — `<File>` from `@pierre/diffs/react` for a
  blob: sticky header off (we draw our own), line numbers on, wrap toggle,
  `#L5-L9` selection bound to `selectedLines` and the URL hash.
- `components/repo/diff-viewer.tsx` — rewritten on `<CodeView>` with one item
  per file, keeping its current props (`files`, `blob`, `className`). Adds a
  toolbar: split/unified, wrap, whitespace-style indicators, expand-unchanged.
  `loadDiffFiles` fetches both sides from `/raw` so unchanged context expands
  to the full file.
- `components/repo/file-tree.tsx` — `@pierre/trees` sidebar. Two uses:
  - repo browsing: all paths at the ref; selecting a file navigates to
    `/:owner/:repo/blob/:ref/:path`; search opens with `⌘/Ctrl+P`.
  - diffs: only the changed paths, with `gitStatus` set from file status;
    selecting scrolls the `CodeView` to that file.

Both render inside a shadow root, so app CSS cannot leak in; theme colours are
passed through each library's own theming options, not Tailwind classes.

## Preferences

Layout (`split` | `unified`), `wrap` and inline word diffs persist in
`localStorage` under `buhtig.code.*`, read once on mount, and are shared by
every code surface.

## Non-goals (v1)

Edit mode, merge-conflict resolution and comment annotations are supported by
the library but not wired up here; the annotation hooks are left in place so
PR review comments can land on top later.
