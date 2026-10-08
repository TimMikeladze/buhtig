> **Superseded by `docs/ui-v2-spec.md` (UI v2).** Kept for history; the token names carry over.

<!-- design system v1, from T4's pick (/Users/tim/workspace/bunhub/.taste/rounds/code/20260919-064903-3c1fff/candidates/c3.html) -->

# bunhub Design System

Dense, developer-tool, monospace-first UI. Warm neutral greys (paper in light, near-black in dark), a single amber accent, thin 1px borders, almost no shadows, tight 22px rows. Light and dark are both first-class and use identical structure.

## Palette (CSS variables; define on `:root` and `.dark`)

| Token | Light | Dark | Use |
|---|---|---|---|
| --bg | #faf9f5 | #0f0e0c | page background |
| --pn (panel/card) | #ffffff | #151411 | cards, boxes, repo header, buttons |
| --hd (header/subtle) | #f3f1ea | #1b1a16 | top bar, box headers, hover row, code chips, kbd |
| --bd (border) | #e2dfd4 | #2b2924 | all borders and dividers |
| --tx (text) | #1d1b16 | #e6e2d6 | primary text |
| --mu (muted) | #736e61 | #8d877a | secondary text, icons, metadata, line numbers |
| --ac (accent) | #b45309 | #f5b556 | active tab underline, primary button, commit hashes, folder icons, highlight bar |
| --acb (accent bg) | #fdf0dc | #2a2114 | highlighted line, selected menu item |
| --lk (link) | #0b5cad | #6cb0ff | links, folder names |
| --ok (positive) | #2a9d4a | #4cc26e | additions, success dots |
| --wn (warning) | #d98a00 | #f0b429 | warning dot |
| --er (negative) | #d23b30 | #ff6b5e | deletions, error dot |
| --ad / --adw | #e7f6e9 / #c6ebcd | #0f2617 / #17442a | added diff line / emphasised added |
| --de / --dew | #fdeceb / #f7cbc6 | #2c1413 / #4e1f1c | removed diff line / emphasised removed |

Syntax: keyword --kw #b0306b / #ff7eb0; string --st #2a7a3b / #8fd18f; number --nu #b45309 / #f5b556; comment --cm #8b8677 / #6c675c (italic); function --fn #1f5fbf / #7db4ff; type --ty #7a4bb8 / #c3a3ff.
Fixed extras: merged/purple dot #8a5cf6; avatar colors #b45309-accent (default), #5b8def, #3aa676, #c75fa8; language bar segments #3b82f6, #f5b556, #8d877a. Page canvas behind frames is #26241f (presentation only).

## Typography
- Mono (default for all UI chrome, code, metadata): `ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace`.
- Sans (rendered markdown/prose only): `-apple-system, "Segoe UI", system-ui, sans-serif`, 13px/1.55.
- Scale (mono unless noted):
  - Display (markdown h1, sans): 20px, 600, bottom border 1px --bd, 6px padding
  - Title (repo name row): 15px, name 600; mobile 14px. Markdown h2: 15px sans. Brand name / commit title: 13px 600
  - Body: 12px / 1.4, weight 400
  - Label (section label): 10px uppercase, letter-spacing .06em, 600, --mu. Group/box labels 11px uppercase .04em
  - Caption: 11px (stats, diff file headers); 10px (pills, count badges, kbd)
  - Code: 12px/18px; mobile 11px
- Emphasis via weight 600 (active tab, names) or 700 (primary button). Never above 700.

## Spacing
Base unit 2px; used values: 2, 3, 4, 5, 6, 8, 10, 12, 14, 20. Page gutter 14px (mobile 10px). Gap between controls 8px; between header items 14px; box bottom margin 12px. Grid: main column + 280px sidebar, 14px gap. Row heights: top bar 32px, buttons/clone box 22px, tree rows 22px, commit rows 24px, file-stat rows 20px.

## Radii
2px (kbd, inline code), 3px (buttons, inputs, clone box, avatars, pre), 4px (boxes/cards, popovers), 8–9px (count badges, pills), 50% (status dots). Avatars 14px squares with 3px radius.

## Components
- **Box/card**: 1px --bd, --pn bg, 4px radius, overflow hidden. Header strip (.bh): --hd bg, 4px 10px padding, bottom border, muted text, bold --tx title, right-aligned actions with 10px gap.
- **Primary button**: 22px high, --ac bg and border, text --bg, weight 700, 3px radius, 2px 8px padding.
- **Secondary button**: 22px, --pn bg, 1px --bd, --tx text, 3px radius; icons 13px stroke 1.5. Dropdown carets ▾.
- **Input/search**: 1px --bd, --bg fill, 3px radius, muted placeholder, trailing `kbd` hint.
- **Clone/copy field**: segmented box, 22px: muted label cell (--hd) | code (ellipsis) | muted "copy" action, dividers 1px --bd.
- **List rows**: grid columns, 0 10px padding, 1px bottom divider (none on last), hover --hd, nowrap with ellipsis on the message column; hashes in --ac, times right-aligned --mu. Grouped lists use a box-header strip per group.
- **Sidebar sections**: rows padded 6px 10px separated by borders; label h4 (10px uppercase); key/value grid (muted keys, 12px column gap).
- **Pills/badges**: 1px --bd border, 9px radius, 10px muted text; count badge on tabs uses --hd bg.
- **Status dot**: 7px circle: ok/warn/error/merged colors.
- **Navigation header**: 32px --hd bar, bottom border; brand icon 18px + bold name, text links, centered-ish search (max 340px), right cluster (muted actions, avatar+username). Mobile: brand + search glyph + avatar only.
- **Context header (sub-header)**: --pn bg, 10px 14px padding, breadcrumb `owner / name` (link / muted slash / bold), pill, muted description, right-aligned muted stats.
- **Tabs**: below context header, 5px 10px padding, muted; active = --tx, 600, 2px --ac bottom border; trailing spacer pushes last tab right; horizontally scroll/clip on mobile with shortened labels.
- **Popover/menu**: 250px, --pn, 1px --bd, 4px radius, shadow `0 8px 24px #0004`; filter input row first, rows 3px 10px with border dividers, selected row --acb bg, right-aligned muted meta.
- **Code viewer**: gutter 44px (30px mobile) right-aligned muted numbers with right border; code padding-left 12px; highlighted line = --acb bg + 3px --ac left border. Horizontal scroll, never wrap.
- **Diff**: two 38px number gutters (24px mobile), added/removed line backgrounds, hunk header row in --hd muted; file rows show +green/−red counts and a 5-square change bar (7px squares, 1px gap; ok/er/--bd).
- **Charts/bars**: 6px tall segmented bar, 3px radius, fixed color segments, with key/value legend below.
- **Prose (markdown)**: sans 13px; inline code --hd bg 2px radius; pre --hd bg, 1px border, 3px radius, 8px 10px padding.
- **Tab bar (bottom)**: mockup shows none; on mobile the top tabs remain the navigation. If one is needed, use --hd bg, top 1px --bd, 32px high, muted 11px labels, active --tx with 2px --ac top border, no shadow.

## Rules
- Never use colors outside the token set; always support both themes via variables.
- Never use rounded corners above 4px on containers, or shadows other than on popovers.
- Never use font sizes above 20px or below 10px; no weights above 700.
- Never use sans-serif outside rendered markdown.
- Never use filled/colored backgrounds for chrome; amber accent is reserved for active state, primary action, hashes, and highlights.
- Never add padding to inflate rows: keep density (20–24px rows).
- Green/red only for added/removed, ok/error meaning.
- Always ellipsis-truncate single-line rows rather than wrapping; code scrolls horizontally.
- Links are ununderlined --lk.

