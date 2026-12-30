---
name: hibiki
description: A quiet anime and manga client — the interface recedes, the cover art carries the color.
colors:
  accent: "#ec4899"
  accent-fg: "#1d0c15"
  accent-dark: "#f472b6"
  bg-light: "#fafafb"
  bg-dark: "#0c0c0f"
  surface-light: "#ffffff"
  surface-dark: "#141418"
  border-light: "#e4e4e7"
  border-dark: "#27272d"
  text-light: "#18181b"
  text-dark: "#f4f4f5"
  muted-light: "#71717a"
  muted-dark: "#a1a1aa"
  positive: "#16a34a"
  negative: "#dc2626"
typography:
  body:
    fontFamily: "Inter, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "1.5"
  label:
    fontFamily: "Inter, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "12px"
    fontWeight: 400
  label-meta:
    fontFamily: "Inter, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "11px"
    fontWeight: 400
rounded:
  badge: "4px"
  control: "8px"
  card: "14px"
  sheet: "16px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  xxl: "32px"
components:
  poster-card:
    backgroundColor: "{colors.surface-dark}"
    rounded: "{rounded.card}"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-fg}"
    rounded: "{rounded.control}"
  button-quiet:
    backgroundColor: "rgb(var(--color-text) / 0.08)"
    textColor: "{colors.text-dark}"
    rounded: "{rounded.control}"
---

# Design System: hibiki

**Visitor mode: Operate.** People come here to find a title and watch or read it, often for
hours, often in a dark room. Scanability, consistency and calm beat expression; the patterns
visitors already know earn their place. (impeccable: apps are Operate surfaces.)

## Overview

hibiki is a personal media client: anime, manga, a library, downloads, a player, a reader.
The product's own material is poster art — saturated, emotional, colorful — so the interface
around it stays deliberately quiet. Chrome is neutral; content is loud. One accent (the user's
chosen color, pink by default) marks the primary action, the selection, and the one number
that matters, and covers only a few percent of any screen.

Dark is the primary theme (the Android build boots dark); light is its equal, not an
afterthought. Depth on dark comes from surface steps and hairlines, not shadows.

**Key characteristics:**

- Quiet chrome, loud content — cover art supplies the color
- One accent, used rarely; three text roles (primary / secondary / muted)
- A 4px spacing grid; same things get the same size everywhere
- Motion answers the hand (120–250ms), never loops decoratively, respects reduced-motion
- The phone layout is a first-class citizen, not a squeezed desktop

## Colors

Semantic tokens live in `src/renderer/src/styles/globals.css` as RGB triplets
(`--color-bg`, `--color-surface`, `--color-border`, `--color-text`, `--color-muted`,
`--color-accent` + the `accent-fg` / `accent-text` / `accent-solid` family) and are mapped in
`tailwind.config.js` — components use `bg-bg`, `text-muted`, `bg-accent`…, never raw hex.

- **Primary (text):** near-black on light, near-white on dark. Body copy and headings.
- **Secondary (muted):** meta, captions, labels on controls.
- **Accent:** the user's pick (default `#ec4899` light / `#f472b6` dark). Primary actions,
  active tabs, selections, key figures. `accent-fg` is recomputed against the accent's
  lightness so text on a solid accent fill always contrasts.
- **Series (charts only):** `--series-1/2/3` — blue, orange, green; each series means
  something (watch time, read time, downloads); never decoration.
- **Semantic:** positive/negative, toned to sit in the ramp. `emerald` marks download
  completeness; `rose` marks danger.

**The Cover-Art Rule.** Poster and fanart images supply the color of a screen. If a screen
with content feels colorless, the fix is better use of its artwork, never a colored surface.

**The One-Accent Rule.** One accent per screen, a few percent of its area. A second hue
appears only when it means something (semantic state, chart series).

**Contrast floor.** Body and label text ≥ 4.5:1 against their actual background; icons and
large text ≥ 3:1. On tinted or translucent surfaces, measure against the composited result.

### One accent

**One accent color exists.** Every painted color in the app is neutral (the text/surface/border
ladder), the accent, or one of three semantic hues — rose for errors, emerald for success,
amber for warnings (Apple HIG's own trio, and that is all three are ever used for). No second
accent, no decorative reds or blues or greens; the design audit measures this per element
(`violations.hue`). A color picker's swatches are the palette of choice itself, not the app
painting — they are the one exemption (`data-audit="palette"`).

## Typography

Two voices, the "cutesy premium" pairing: a **rounded display face** for headings, hero
titles and big numerals, and a **neutral body face** for everything else. On Apple hardware
these resolve to the real SF Pro Rounded (`ui-rounded`) and SF Pro; everywhere else their
bundled OFL-licensed stand-ins render instead — **Nunito Variable** (display) and
**Inter Variable** (body), both bundled so they work offline and under the CSP. Apple's SF
license forbids shipping SF fonts inside non-Apple apps, which is why the stack is
platform-first rather than bundled.

The ladder is Apple's: **300/400/600/700 — weight 500 does not exist** (no `font-medium`;
Apple's own scale skips it). The sizes are the Figma iOS / Apple HIG roles, at the smaller end
Apple allows for compact cards and dense lists — a streaming app is a dense-list app, not a
settings page:

| Apple role | iOS pt | Here | Used for |
|---|---|---|---|
| Caption 2 / Caption 1 | 11 / 12 | 11–12 | badges, counts, meta |
| Footnote | 13 | 13 | card captions, phone card titles, chips |
| Subhead | 15 | 14–15 | body text, desktop card titles |
| Callout / Body | 16 / 17 | 16 | nav, prominent body |
| Title 3 / Title 2 | 20 / 22 | 18–20 | section titles |
| Title 1 / Large Title | 28 / 34 | 24+ (display face) | page titles, hero |

| Role | Size | Weight | Notes |
|---|---|---|---|
| Meta / badges / counts | 11 | 400–600 | **the floor — nothing smaller** |
| Chips / captions / secondary | 12–13 | 400–600 | 13px is the phone caption size |
| Body / nav | 14 | 400 | line-height 1.5 (≈20px) |
| Titles on cards | 13–15 | 600 | 15px is the App Store card title (iOS Subhead); never 700 at these sizes |
| Page/section titles | 18–24 | 600–700 | 700 only from 16px up; title text clamps to 2 lines |
| Display (hero, onboarding) | 28–44 | 600–700 | tracking may tighten to −0.02em, never below |

- Sentence case everywhere; no uppercase tracked labels, no italic emphasis.
- Numbers in lists and stats use `tabular-nums` and one format per screen.
- Letter-spacing 0 below 16px; only display sizes may tighten, never below −0.02em.
- Weights: 400 body, 600 emphasis (the workhorse — chips, card titles, buttons), 700 only
  display-size text (18px up). Nothing at 500, ever.
- Titles wrap or clamp with the full text reachable (tooltip/expand); they never silently clip.

## Layout

**Two shapes, one component set.**

- **Phone (Android, `<html class="mobile">`, from 320px):** a floating pill tab bar at the
  bottom (5 destinations max: Home, Catalog, Sources, Library, Profile) with
  `--tabbar-space` reserved below content; a per-page header; edge-to-edge with
  `--safe-top/bottom/left/right` insets so notches and gesture bars cut nothing.
  Page padding 16px. Touch targets ≥ 44×44 (48 where possible), 8px apart.
- **Desktop (Electron):** icon sidebar rail (expands on hover) + slim titlebar with
  centered search; page padding 24px, content measured for comfortable reading, no hard
  max-width cap on media grids (they fill and wrap). Hover states exist (`hoverOnlyWhenSupported`).

**The Same-Card Rule.** One poster card component (`AnimeCard`) everywhere: 2:3 cover,
`object-fit: cover`, title clamped to 2 lines with reserved height, one metadata line,
fallback for missing covers. Grids: `repeat(auto-fill, minmax(140px, 1fr))` phone /
180px desktop, gap 12–16.

**Spacing.** Tailwind's 4px base scale only — no one-off `mt-[13px]`. Inside a group ≤
space between groups (a section label sits closer to its own items than to the section
above: ~24 above, ~8 below). Rows in one list share one height and gap. A 2px nudge is
allowed only to optically center something.

**Reading order.** DOM order, focus order and visual order agree. "Continue
watching/reading" leads the home screen; discovery follows.

## Elevation & Depth

- **Dark (primary):** surface steps (`bg` → `surface` → raised `text/8%`) plus hairline
  borders (`--color-border`); shadows only where something truly floats over content
  (the player's overlay chrome, context menus) — soft, offset, never a colored halo.
- **Light:** `0 1px 2px rgba(0,0,0,0.05)` small, `0 8px 24px rgba(0,0,0,0.06)` floating.
- One elevation mechanism per element: a border *or* a shadow, not both.
- The floating tab bar may blur its small area (`backdrop-filter`) — nothing else
  blurs full-height layers (GPU cost, documented in globals.css).

**Shadow vocabulary:** `0 1px 6px rgb(0 0 0 / 0.35)` (slider thumbs), player chrome uses
soft neutral scrims. Zero-offset colored glows are decoration — banned.

## Shapes

- **4px** badges, chips, kind tags
- **8px** small controls (buttons, inputs, rows)
- **16px** the smaller containers inside a card — inner tiles, thumbnails, dialog and sheet
  corners, big controls (`rounded-2xl`)
- **24px** cards, poster frames, panels (`rounded-xl` — Tailwind's `xl` is overridden to
  `1.5rem` for this)
- **Pills** (9999px) only for: the tab bar, status dots, the slider track, small badges.
  Not everything is a pill.
- **Nested radius:** inner = outer − padding, never below 4. A 24px card with 8px padding
  holds 16px-radius items.

### The squircle (Apple's continuous corner)

Cover frames — posters, video frames, their skeletons — wear Apple's continuous-curvature
corner, not a circular `border-radius`: a superellipse of exponent 5 (`lib/squircle.ts`),
clipped by an SVG `clipPath` (Chromium has no `corner-shape` yet). The radius is proportional
to the card (18% of a poster's width, 12% of a frame's height), the way an iOS icon's corner
is — the same curve at every card size. Use the classes, never a hand-rolled clip:

- `.squircle-poster` (2:3 artwork) / `.squircle-frame` (16:9 artwork) — the clip
- `.squircle-ring` — the 1px edge a `ring-1` drew, as an inset shadow that follows the
  squircle (a ring would draw border-radius's circle inside the clip and miss it)
- Elevation and hover shadows go on a **wrapper** (`drop-shadow` traces the clipped child's
  silhouette); a `box-shadow` on the clipped element itself is cut away with the corners.

The classes keep `border-radius` underneath as the fallback and the audited shape.

### Motion

- **Pages** arrive with a 180ms ease-out fade (`.page-fade-in`) — never a hard cut.
- **Covers** fade in over 300ms as they load (`PosterImage` owns this; every cover inherits).
  Both stop entirely under `prefers-reduced-motion`.

## Pills & chips (Apple scale)

Two shapes, never confused — a pill that is *read* is not a pill that is *tapped at
button size*:

- **Passive badge** (year, status, count, source name — `<span>`, no pointer): 28px tall
  (`inline-flex h-7 items-center`), `px-2.5`, `text-xs`/600. Carries no touch floor — it
  is text, not a control.
- **Interactive chip** (genre, filter, site link — button/`<a>`, `data-density="chip"`):
  32px desktop / 36px phone (`min-h-8` / `mobile:min-h-9`), `px-3`/`mobile:px-3.5`,
  `text-xs` desktop / `text-[13px]` phone, weight 600, always `inline-flex items-center`
  so the text sits centered. The GenreChip component carries this scale in its base
  classes; callers add only tone (background, border, text color).
- **Button-sized controls** (Reset/Done, tabs, segmented headers) keep their 44px phone
  floor — they are actions, not tags.

The weight ladder is 300/400/600/700 — **500 does not exist** (no `font-medium`; Apple's
own ladder skips it). Emphasized text is 600, plain text 400.

## Components

Built on **Radix UI primitives + Tailwind + `clsx`/`tailwind-merge`** — the same foundation
as shadcn/ui. New base components follow the shadcn recipes (variant tables, `cn()` class
merge, Radix behavior underneath) adapted to hibiki's tokens above; existing app-specific
components (`JellySlider`, `PosterGrid`, `BottomSheet`) keep their behavior and adopt the
tokens. Incremental, page by page — never a wholesale rewrite.

- **Poster card** — the signature component (see The Same-Card Rule). Press feedback
  `scale(0.97)` (`.press`), 1.5–2% hover lift on desktop, pointer-only.
- **Buttons** — primary: `accent` fill + `accent-fg` text; quiet: `text/8%` fill; ghost:
  transparent, hover surface step; danger: rose, set apart from related actions. One
  primary action per view, in the same place on similar screens. Controls 40px tall
  desktop / 44px touch phone.
- **Bottom sheet / dialog** — 16px radius, portal-rendered, focus trapped, focus returns
  on close, scrim; sheets get a drag handle and respect `--safe-bottom`.
- **Skeletons** — `.skeleton` shimmer matching the final layout's shape exactly
  (grid skeletons = grid of cards; rows = rows), reduced-motion aware.
- **Icons** — lucide only, 16/18/20px, stroke 1.5–2, colored by their text role; icon
  buttons always carry an accessible name (tooltip text or `aria-label`).
- **JellySlider** — the app's slider; `role="slider"`, arrow/Home/End keys, spring motion
  collapses under reduced-motion.

## Do's and Don'ts

### Do:
- **Do** derive color from the content's artwork; keep chrome neutral.
- **Do** measure contrast on the composited background (scrims, translucency included).
- **Do** keep every touch target ≥ 44×44px with 8px separation, on phone.
- **Do** pad for `--safe-area-inset-*` on every fixed surface (tab bar, headers, reader
  chrome, player chrome).
- **Do** reserve space for async content (skeletons, `aspect-ratio` boxes) so nothing shifts.
- **Do** test every expandable thing open, mid-animation, and closed again — content pushes
  neighbors or scrolls inside; it never slides under them.
- **Do** use tabular figures for counts, durations and sizes; one format per screen.
- **Do** name every icon button; return focus when a dialog closes; keep one `h1` per page
  (sr-only is fine).

### Don't:
- **Don't** use raw hex, one-off pixel values, or magic z-indexes in components — tokens
  only. (Z-order scale: content < sticky < nav < overlay < dialog < toast.)
- **Don't** put text below 11px, ever — on any theme, any locale.
- **Don't** add decorative gradients, glows, gradient text, colored shadows, glass blur on
  large surfaces, emoji as icons, cards inside cards, or a badge on everything.
- **Don't** animate layout properties (width/top/left/margin) or loop motion decoratively;
  `prefers-reduced-motion` collapses tweens, keeps the state change.
- **Don't** fix overflow with `overflow: hidden` — find what's escaping and fix that.
- **Don't** ship a phone layout that only works at 360px — the sweep runs 320–844.
- **Don't** break the working app to make a screen prettier: refinement preserves,
  redesign replaces, and this system is the refinement target.

---
*Generated 2026-12-29 from the foundation codebase (`f14ddf0` + design work) following the
DESIGN.md spec (google-labs-code/design.md), impeccable's `document` scan mode, unslop's
token values, and the project's AGENT_QUALITY_GUIDE. Values are the code's actual values;
the Do's and Don'ts are binding for all UI work on this repo.*
