# buhtig web UI v2 ("workbench")

Supersedes the visual rules in `.ship/design.md` (design system v1). Routes,
data flow, security rules and `docs/ui-spec.md` behaviour are unchanged; this
is a visual and interaction rebuild.

## What was wrong with v1

Audit of the demo (`buhtig demo`, 1440×900 and 390×844, both themes):

1. **All-mono 12px type.** Titles, prose-ish metadata and code all looked the
   same; long titles were slow to scan and the hierarchy came only from bold.
2. **Full-bleed at any width.** On 1440px+ list rows stretched edge to edge,
   with timestamps 1200px away from the title they describe.
3. **State as coloured dots and words.** "failure"/"success", 7px dots for
   open/closed/merged: colour-only signals, weak at a glance and for
   colour-blind readers.
4. **Cramped chrome.** 22px controls, 14px avatars, tabs without icons, the
   repo's Star/Fork squeezed beside the branch count.
5. **shadcn `accent` mapped to the amber brand colour**, so every hovered menu
   item turned solid amber.
6. **Navigation is jump-box only.** No way to find a repo or a page without
   knowing its exact path.

## Direction

Keep the warm paper/ink palette and the amber accent (it is buhtig's identity),
make it calmer and more legible:

- **Type.** Geist (UI) at 13px/1.5 and Geist Mono for anything machine-ish:
  SHAs, refs, paths, clone URLs, code, counts in diffs, kbd. Both self-hosted
  via `@fontsource-variable/*` (CSP `default-src 'self'` allows them; they are
  embedded in the binary like every other `web/dist` file).
  Scale: 11 caption · 12 meta · 13 body · 14 emphasis · 16 section · 20 page
  title · 24 hero (dashboard greeting only).
- **Layout.** Content sits in a centred container, `max-w-[1280px]`, 16px
  gutter (24px ≥ md). The top bar and the repo header background span the
  full width; their contents align to the same container.
- **Surfaces.** `--bg` page, `--pn` panels, `--hd` subtle fills, `--bd`
  borders. Radius 6px controls / 8px panels. One soft shadow token for
  popovers and the palette only.
- **State is an icon + colour + word.** Lucide icons, one component:
  issue open `CircleDot` (green) / closed `CircleCheck` (purple); PR open
  `GitPullRequest` (green) / merged `GitMerge` (purple) / closed
  `GitPullRequestClosed` (red) / draft `GitPullRequestDraft` (muted); run
  success `CircleCheck` / failure `CircleX` / running `LoaderCircle` (spins,
  amber) / queued `CircleDashed` / skipped, cancelled `CircleSlash`.
  `--merged` becomes a real token instead of a hardcoded hex.
- **Controls.** Buttons 28px (`btn`, `btnPrimary`, new `btnGhost`,
  `btnDanger`), small 24px; inputs 28px; visible 2px focus ring in
  `--ring`. shadcn `--accent` is a neutral hover surface, not amber.

## Pieces

| Piece | File(s) |
| --- | --- |
| Tokens, fonts, base type, prose | `web/src/index.css`, `main.tsx` |
| Control classes | `components/controls.ts` |
| Box / Pill / Sha / Author / Container | `components/repo/bits.tsx`, `components/page-header.tsx`, `components/repo/repo-bar.tsx` |
| State icons and badges | `components/state-icon.tsx` (new); `issues/state-badge.tsx`, `pulls/pull-badge.tsx`, `actions/run-status.tsx` delegate to it |
| Avatar (sizes, stable hue from the whole name) | `components/avatar.tsx` |
| App shell: 48px bar, nav, ⌘K trigger, invitations bell, user menu | `components/app-shell.tsx` |
| Command palette (⌘K, Ctrl-K, `/`) | `components/command-palette.tsx` (new) |
| Sticky toolbar: headers collapse into it on scroll | `components/sticky-toolbar.tsx`, `lib/toolbar.ts` (new) |
| Repo header: icon breadcrumb, Star/Fork buttons, icon tabs | `components/repo/repo-header.tsx` |
| Conversation: avatar gutter + rail, event icons | `components/issues/timeline.tsx` |
| Dashboard: greeting, quick actions, work queues, repo filter | `routes/_authenticated/index.tsx` |
| Lists: issues, pulls, actions runs, owner repos | their route files |

## Command palette

A Radix dialog, no new dependency. Opens with ⌘K / Ctrl-K anywhere, or `/`
outside inputs (the old jump box shortcut). Sources, filtered by a
subsequence match on the typed text, ranked by match quality:

1. **Go to** — `owner/repo` typed literally (jump, as before), a bare name
   (user or org page).
2. **Repositories** — `/user/repos` (already cached by the dashboard).
3. **This repository** — when the URL is inside a repo: Code, Issues, Pull
   requests, Actions, Commits, Branches, Releases, Settings, New issue.
4. **Pages** — Dashboard, New repository, New organization, Search,
   Account, Tokens, Invitations, Admin (admins only).
5. **Search "…"** — always last when there is text; opens `/search?q=`.

Arrow keys move, Enter opens, Escape closes. The top-bar trigger looks like a
search field and shows the shortcut.

## Sticky toolbar (scroll-collapsing headers)

Scroll a header away and its compact form pins under the top bar, so where
you are and the next action never leave the screen.

- **One mechanism.** `components/sticky-toolbar.tsx`: `StickyToolbarProvider`
  (in the app shell, around `<main>`, the scroll container) owns a single
  48px bar. A header opts in by wrapping itself in
  `<CollapsibleHeader compact={…}>`; an IntersectionObserver on a sentinel
  under it reports when it has slid under the bar.
- **Nesting.** Headers nest (repo header, then a PR header inside it). The
  deepest off-screen header owns the bar (`lib/toolbar.ts`, tested), so the
  bar goes repo, then PR, as you scroll further.
- **Compact content** renders through a portal from the owning component, so
  it keeps that page's state and router context. Layout: `CompactBar`
  (identity left, truncating; actions right) and `CompactTitle` (click to
  scroll back to the top). Inside the bar `useInCompactBar()` is true, so
  shared pieces like the owner/org `Tab` render their pill form.
- **Who opts in:** repo header (name, tabs, Star), PR header (state, title,
  refs, Conversation/Commits/Files), issue header (state, title, comments),
  owner/org header (avatar, name, tabs), every `PageHeader` (title, actions),
  workflow run (status, title, job, Cancel/Re-run), commit (title, SHA,
  Browse files) and file view (ref, path, Raw, Copy).
- **Behaviour.** The bar overlays content (zero-height sticky anchor), so
  nothing reflows when it appears; it slides and fades in 200ms, instantly
  under `prefers-reduced-motion`; `<main>` has `scroll-padding-top` so
  `#anchors` land below it.

## Out of scope

No route, API or data changes. Code and diff rendering stay with
`@pierre/diffs` / `@pierre/trees`; only their containers are restyled.

## Verification

`bun run typecheck`, `bun test`, `bun run build:web`, then the demo at
1440×900 and 390×844 in light and dark: dashboard, repo home, blob, issues
list + detail, PR conversation + files, actions list + run, org page, palette.
