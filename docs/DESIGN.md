# DESIGN.md — End-to-End UI and UX Specification

| Field | Value |
|---|---|
| Purpose | Single source of truth for every surface, screen, component, state, token, and string of the product UI — mapped to requirements, features, and architecture |
| Status | Draft for implementation. Visual design is high fidelity; items marked **[SPEC]** are specified here but were not built in the prototype |
| Last updated | 2026-11-05 (design sources fixed: Claude Code design artifact + design files) |
| Design source | **Only these (Anirudh, 2026-11-05):** (1) this document; (2) the Claude Code design artifact [Minutes app design](https://claude.ai/artifact/P9CqMCqH5VSaRBkRMSczsn) (bundled clickable prototype); (3) the handoff package `~/design_handoff_minutes_app/` — `Minutes App v2.dc.html` (clickable prototype), `support.js` (prototype runtime), `DESIGN.md` (handoff spec). No other design sources, UI kits, or invented styles. This document supersedes the artifact and the handoff spec for this repository |
| Related | [PRD.md](PRD.md) · [FEATURES.md](FEATURES.md) · [ARCHITECTURE.md](ARCHITECTURE.md) · [ADR-0011](adr/0011-video-screen-recording.md) (video) · [AGENTS.md](../AGENTS.md) |

> **Rules for builders (human or agent).**
> 1. The prototype HTML is a **reference, not production code**. Rebuild screens in the target stack
>    (TypeScript, Chrome MV3 extension: side panel, content script overlay, extension pages; later a
>    web app — PRD §12.4, ARCHITECTURE §4, ADR-0002). Do not ship prototype markup or `support.js`.
> 2. Requirement IDs (`FR-…`, `UI-…`, `NFR-…`) refer to the PRD; feature IDs (`C4`, `F2`…) to
>    FEATURES.md; `§` numbers without a file name refer to this document.
> 3. The product name is **Zeno** (PRD D-09, Anirudh, 2026-12-02). Keep it in one constant.
> 4. Demo content in the prototype (Rahul, Neha, Sameer, "Q4 launch sync", "Vaibhav Sir") is sample
>    data. Real screens show real data; the greeting uses the signed-in user's first name.
> 5. Where this document differs from the handoff spec or prototype, **this document wins**. All
>    differences are listed in §19.

---

## Contents

1. [Design principles](#1-design-principles)
2. [Surfaces and how they map to the architecture](#2-surfaces-and-how-they-map-to-the-architecture)
3. [Information architecture and navigation](#3-information-architecture-and-navigation)
4. [End-to-end journeys](#4-end-to-end-journeys)
5. [Design tokens](#5-design-tokens)
6. [Shared components](#6-shared-components)
7. [Onboarding and sign-in](#7-onboarding-and-sign-in)
8. [In the call: Meet overlay, side panel, recording](#8-in-the-call-meet-overlay-side-panel-recording)
9. [Failure, recovery, and edge states](#9-failure-recovery-and-edge-states)
10. [Home](#10-home)
11. [Meetings library](#11-meetings-library)
12. [Meeting detail](#12-meeting-detail)
13. [Share, export, delete](#13-share-export-delete)
14. [Action items](#14-action-items)
15. [Settings](#15-settings)
16. [Empty, loading, error, offline, dark](#16-empty-loading-error-offline-dark)
17. [Screen → data → API → events map](#17-screen--data--api--events-map)
18. [Front-end state model](#18-front-end-state-model)
19. [Alignment changes and open design decisions](#19-alignment-changes-and-open-design-decisions)
20. [Accessibility](#20-accessibility)
21. [Copy deck and localization](#21-copy-deck-and-localization)
22. [Phase 2 and Phase 3 surfaces](#22-phase-2-and-phase-3-surfaces)
23. [Feature coverage map](#23-feature-coverage-map)
24. [Design QA checklist](#24-design-qa-checklist)

---

## 1. Design principles

1. **You press Start.** Nothing records without an explicit click (FR-DET-03). Every recording state
   is shown in colour **and** text (UI-02).
2. **Your words vs AI words.** User-written text is `ink`, AI-added text is `muted`, and every AI line
   carries a numbered citation chip (UI-01, FR-CIT-01). A legend sits at the top of every summary.
3. **Trust over polish.** Unverified AI content is visibly marked, never dressed up as fact (F4).
4. **Plain language.** Labels say what happens ("Post and start", "Delete meeting…"). Privacy settings
   state their effect in one sentence ("Audio and video are deleted 7 days after each meeting.").
5. **One accent.** Olive is the only action colour. Ember is reserved for the recording dot. Red is
   only for destructive actions.
6. **Glass only on the floating layer** (Meet prompt, recording pill, sticky toolbar, menus, toasts,
   sheets, alerts) — never on content cards. Solid fallback under reduced transparency (§5.6).
7. **Respect the host page.** Our UI inside Google Meet is minimal, isolated, movable, and never
   covers Meet's own controls (§8.2).
8. **Accessible by default.** WCAG 2.2 AA (§20).

---

## 2. Surfaces and how they map to the architecture

| Surface | Built from (ARCHITECTURE §4.1) | Where it renders | Purpose | Phase |
|---|---|---|---|---|
| **Toolbar icon + badge** | Service worker (`chrome.action`) | Chrome toolbar | Recording state at a glance; opens side panel | 1 |
| **Meet prompt** ("Take notes for this call?") | Content script (Meet adapter), **Shadow DOM** | Over `meet.google.com` | Offer to record when a call is detected (B1) | 1 |
| **Recording pill** | Content script, Shadow DOM | Over Meet, top-left, movable | Shows "Taking notes · mm:ss" / Paused / Reconnecting | 1 |
| **Consent notice** | Content script posts into **Meet's own chat** | Meet chat | Disclosure to participants (C3) — no UI of ours in chat | 1 |
| **Side panel** | Side panel page, **tab-specific** to the Meet tab | Chrome side panel | Live transcript, notes, recording controls, processing, ready | 1 |
| **Onboarding** | Extension page | New tab on install | Sign-in, mic permission, preferences, consent acknowledgement | 1 |
| **Library app** (Home, Meetings, Meeting detail, Action items, Settings) | Web app from alpha (D-07, 2026-11-05) | Full tab | Review, verify, share, manage data | 1 |
| **Chrome notification** | Service worker | OS notification | "Notes ready: {title}" | 1 (needs `notifications` permission — §19) |
| Offscreen document | Offscreen document | — | No UI (capture only) | 1 |
| Desktop window, web sharing pages, admin | Phase 2/3 | — | §22 | 2/3 |

**Implementation notes**
- The side panel is enabled **only for the Meet tab** (`sidePanel.setOptions` per tab), so switching
  tabs does not show a stale panel. Opening it programmatically requires a user gesture — verify
  which clicks qualify in the M1 spike (§19, item 10).
- The library app uses **the same component library** whether it runs as an extension page or a web
  app; only routing and auth bootstrapping differ.
- Content-script UI lives in a **closed Shadow DOM root** with its own styles and fonts so Meet's CSS
  cannot leak in and ours cannot leak out. Text read from Meet's DOM is untrusted and rendered as
  text only (ARCHITECTURE §4.6, §14).

---

## 3. Information architecture and navigation

```
Library app (full tab)
  Sidebar (248px)
  ├─ Home
  ├─ Meetings ──► Meeting detail ──┬─ Notes
  │                                └─ Transcript
  ├─ Action items
  ├─ Settings
  └─ [while recording] "Recording · mm:ss" ──► focuses the Meet tab

Overlays (library): Toast · Share sheet · Alert dialog · Popover menus · Consent-log sheet

In the call (Meet tab)
  Meet prompt ─► Side panel: Ready ─► Consent ─► Recording ⇄ Paused ─► Processing ─► Ready
  Recording pill · Toolbar badge · Chrome notification
```

- Sidebar shown by default on ≥ 1100 px; current item highlighted; Meeting detail highlights
  **Meetings**. The wordmark sits in its own top band, a hairline above the sections; **Settings**
  sits at the foot of the sidebar. A 40 px round panel button at the right of the band closes it
  (2026-12-04, modelled on Gemini's sidebar at Anirudh's request) into a 72 px **icon rail** over
  200 ms (none with reduced motion): the Z tile alone in the band, then the section icons, the
  current one highlighted, the open-items count as a small accent badge. In the rail the panel
  button shares the Z tile's spot and replaces it on hover or keyboard focus. Icon-only controls
  get an ink tip on hover and focus ("Close sidebar" below the button; "Open sidebar" and the
  section names beside the rail); labels stay the accessible names (`aria-expanded`). Kept per browser. Below 1100 px
  the top bar and phone tab bar always show every section.
- Library pages fill the main column (no 1180 px cap). Settings shows sections in two columns once
  each can be 520 px wide; each column stacks its sections at their own height (no shared rows,
  so a short card leaves no gap), reading down the first column, then the second.
- **Back** in Meeting detail returns to Meetings with the previous search and filter intact.
- `Esc` closes any overlay and cancels rename.
- The prototype's "Live side panel" sidebar item is a **preview/tutorial only**. In production it is
  replaced by the "Recording · mm:ss" item (visible only during a recording) plus a "How recording
  works" link in Home's setup card.

---

## 4. End-to-end journeys

Each journey follows PRD §8 and lists the screens involved.

| Journey | Steps → screens |
|---|---|
| **J1 First-time setup** | Install → §7.1 Welcome → Continue with Google → §7.2 Microphone → §7.3 Preferences → §7.4 Consent acknowledgement → §7.5 Done → Home setup card shows 2 of 3 |
| **J2 Recording a meeting** | Join Meet → §8.2 Meet prompt (≤ 5 s) → Start → side panel opens → §8.5 Consent step (video toggle and quality) → Post and start → §8.6 Recording (transcript, notes, video, pause) |
| **J3 Ending a meeting** | Stop / leave / close tab → §8.7 Processing (3 steps) → Ready ("Uploading video — N%" if video is still uploading) → Chrome notification → Open notes |
| **J4 Reviewing and verifying** | §12 Meeting detail → legend → anchored sections → hover chip (popover) → click (citation card) → Play from (video when recorded, else audio) / Show in transcript → edit / reassign / regenerate |
| **J5 Sharing** | Share → §13.1 sheet → Markdown/Plain, Include times → Copy or Download (nothing sent automatically) |
| **J6 Managing data** | §15.3 Privacy & data → recording retention (audio and video), export, sub-processors, delete meeting/account (alerts) |
| **J7 Failure during a meeting** | §9 states: reconnecting, mic lost, lane silent, transcript delayed, error, crash recovery, session limit, second tab |

---

## 5. Design tokens

### 5.1 Colour (light)

> **Brand colour is the Moonrise gradient `#dae2f8` → `#d6a4a4` (Anirudh, 2026-11-09; replaces
> orange from 2026-11-06).** Both ends are too light for text, so: the page backdrop is Moonrise
> softened 50% toward white (`backdrop-from` `#ecf0fc` → `backdrop-to` `#ead2d2`); the one
> signature element is the full-strength Moonrise (`--moonrise`) on the wordmark's initial tile
> (since 2026-12-02; before that a band behind the whole wordmark); the accent
> (`olive*` tokens, names kept) is a deep rose of the same family: `olive` `#8c4a5c` (white text
> 6.5:1), `olive-ink` `#6b3446`, `olive-line` `#a86b7c`, `olive-tint` `#f3e4ea`, `olive-wash`
> `#f5eff6`, `match-hl` `#efd3da`; neutrals lean cool (`paper` `#f5f4fa`, `ink` `#14141c`,
> `muted` `#585863`). Dark: deep blue to plum backdrop, `olive` `#e7b4bd` with dark text. The
> recording ember and the amber/warn/danger signals keep their meanings. Values and contrast tests
> live in `shared/design-tokens/src/tokens.ts`; the table below is the original reference.
> **Night** (2026-12-02): the landing page's closing footer is dark in both appearances: `night`
> `#14141c` (dark appearance `#0a0b0f`), `night-ink` `#f1f0f6`, `night-muted` `#a3a2ad`,
> `night-line`, and full-strength Moonrise `night-mark-from/to` for its giant wordmark (§7.6).

| Token | Hex | Use |
|---|---|---|
| `paper` | `#f6f5ef` | Page background |
| `paper-2` | `#fbfaf6` | Sidebar, inset areas, composer |
| `surface` | `#ffffff` | Cards, inputs |
| `ink` | `#11120e` | Primary text, user-written notes |
| `ink-2` | `#2a2b26` | Sidebar idle labels |
| `ink-3` | `#4a4b44` | Secondary body, table cells |
| `muted` | `#6b6b65` | Meta, AI-added text, captions, **interim transcript (italic)** — 5.4:1 on white |
| `hairline` | `#e4e3dc` | Card borders, dividers (decorative) |
| `hairline-2` | `#eeede6` | Row dividers, segmented track |
| `stroke` | `#d6d5cf` | Borders of buttons that carry a text label (decorative) |
| **`control-line`** | `#8a8a83` | **Boundaries that identify a control: text inputs, checkboxes, switch-off track border** — 3.5:1 on white (WCAG 1.4.11) |
| `stroke-off` | `#c9c8c1` | Switch-off track fill (always with `control-line` border), disabled send |
| `olive` | `#c2410c` | Primary fill, selected, links, progress |
| `olive-hover` | `#9a3412` | Primary hover |
| `olive-ink` | `#7c2d12` | Text on olive tint, link hover |
| `olive-line` | `#ea580c` | Selected outlines, focus ring, highlighted card border |
| `olive-tint` | `#ffedd5` | Selected nav, chips, "Ready" pill |
| `olive-wash` | `#fff7ed` | Current setup step, info banners |
| `olive-hl` | `#fff1e3` | Cited transcript line highlight |
| `match-hl` | `#e2e8c4` | Search-match highlight, text selection |
| `ember` / `ember-line` / `ember-halo` | `#e0603f` / `#bd4a30` / `#f9dcd2` | Recording dot only |
| `warn-bg` / `warn-ink` | `#fdeee8` / `#9a3d26` | "Writing notes…", live timer |
| `amber-dot` / `amber-bg` / `amber-ink` | `#d48a1c` / `#fdf3e1` / `#7a4a05` | Degraded states (reconnecting, mic lost) |
| `danger` / `danger-hover` | `#b3412a` / `#9a3522` | Destructive text and buttons, error state |

**Changes from the handoff:** added `control-line` and `match-hl` as named tokens; interim text uses
`muted` italic instead of `#7a7a74` (which is only 4.3:1); the legend's AI swatch uses `muted`
instead of `#9a9a93`; checkbox border uses `control-line` instead of `#a9a9a2` (2.4:1). See §19.

**Status pills (meeting status only):** Recording `warn-bg`/`warn-ink` with ember dot ·
Writing notes… `warn-bg`/`warn-ink` · Ready `olive-tint`/`olive-ink` · Updated `olive-wash`/`olive-ink`
· Failed `#fbe7e2`/`danger` · Too short `hairline-2`/`ink-3`.
**Recording availability** (audio and video, one retention policy — ADR-0011 §3.5) is shown
separately as a small meta label ("Recording 5 days left" / "Recording deleted"), not as a status
pill (§19, item 3).

### 5.2 Typography

| Role | Family | Size / line-height | Weight | Tracking |
|---|---|---|---|---|
| Display (page H1) | Newsreader | 50 / 1.05 | 400 | −0.02em |
| Meeting title H1 | Newsreader | 46 / 1.05 | 400 | −0.02em |
| Side-panel H3 | Newsreader | 24–26 | 400 | normal |
| Section H2 | Newsreader | 26 | 400 | normal |
| Note heading H3 | Newsreader | 25 | 400 | normal |
| Card title | Newsreader | 21–24 | 400 | normal |
| Citation quote | Newsreader | 19 / 1.4 | 400 | normal |
| Wordmark | DM Sans (since 2026-12-02, Anirudh: "blend in with the UI, better font") | 22 (20 tablet, 18 landing footer) / 1 | 600 | −0.035em; on the glass with no band, after a 1.3em Moonrise tile holding the initial (700) |
| Body | DM Sans | 15 / 1.55–1.6 | 400 | 0.01em |
| Summary overview | DM Sans | 16 / 1.6 | 400 | 0.01em |
| Live transcript (panel) | DM Sans | 14 / 1.5 | 400 | 0.01em |
| UI label / button | DM Sans | 13–15 | 400–500 | 0.01em |
| Meta / caption | DM Sans | 12–13 | 400 | 0.01em |
| Overline | DM Sans | 11–12 uppercase | 400 | 0.08em |
| Speaker label | DM Sans | 12 | 600 | 0.01em |

- Fonts: Newsreader (`ital,opsz,wght@0,6..72,300;0,6..72,400;1,6..72,400`) and DM Sans
  (`opsz,wght@9..40,300..600`). **Bundle the font files with the extension** (MV3 pages cannot rely
  on remote stylesheets under a strict CSP); the web app may use Google Fonts.
- Times, durations, counts: `font-variant-numeric: tabular-nums`.
- Devanagari (UI-06): add Noto Sans Devanagari to the DM Sans stack and Noto Serif Devanagari to the
  Newsreader stack. Mixed Roman/Devanagari lines must not clip (test with `हिन्दी` and Hinglish).
- Serif is for display and citation quotes only — never for buttons or labels.

### 5.3 Spacing
Base 4 px. Scale: 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 40, 48, 72, 96.
Page padding 48 horizontal / 48 top / 96 bottom. Card padding 18–28 (summary card 32/36). Section
gap 24–36. Side panel padding 14–18.

### 5.4 Radius
Card 16 · inner card/step 12 · nav item, transcript row, composer input 10 · checkbox 7 · Meet prompt
18 · sheet 22 · alert 20 · menu 14 · menu item 9 · **buttons, pills, chips, switches, search: 999**.

### 5.5 Elevation
Cards: none (1 px `hairline`). Coach-mark tips: `0 8px 32px rgba(0,0,0,.25)`. Glass: §5.6.

### 5.6 Glass (floating layer only)
```
background: rgba(251,250,246,.62);          /* sheets & alerts: .78 */
backdrop-filter: blur(22px) saturate(1.7);
border: 1px solid rgba(255,255,255,.75);
box-shadow: 0 12px 40px rgba(17,18,14,.16), inset 0 1px 0 rgba(255,255,255,.7);
/* over Meet's dark UI: shadow 0 12px 40px rgba(0,0,0,.35) */
/* sticky toolbar: no shadow; border-bottom 1px rgba(17,18,14,.08) */
/* modal scrim: rgba(17,18,14,.28) + blur(3px) */
```
Reduced transparency (`prefers-reduced-transparency: reduce`): background `#fff`, no
`backdrop-filter`, border `#d6d5cf`, scrim without blur. Inside Meet, if blur hurts performance
(measure in M1), fall back to the solid style.

### 5.7 Motion
Hover/fill 150 ms · switch/tab/status 200 ms · progress widths 400 ms · regenerate fade (opacity
→ .35) 300 ms · recording dot pulse 1.6 s (`1 → .35 → 1`), processing dot 1.2 s. No entrance
animations. Everything disabled under `prefers-reduced-motion: reduce`.

### 5.8 Icons
Lucide, stroke 1.7–1.8, 16–18 px, `currentColor`: house, align-left, square-check, settings, search,
x, chevron-left/right, refresh-cw, more-horizontal, shield, download, arrow-up, check, play, pause,
mic, alert-triangle, wifi-off, pencil, video, video-off, monitor (whole screen, P1), maximize,
star (Phase 2). Bundle as inline SVG.

---

## 6. Shared components

| # | Component | Specification |
|---|---|---|
| 6.1 | **Button** | Primary: `olive` bg, white 500, radius 999, height 36 / 40 / 44 (primary flows), padding 0 16–24, hover `olive-hover`. Secondary: white (or `rgba(255,255,255,.7)` on glass), 1 px `stroke`, `ink`; hover `#f3f2ec`. Ghost: `olive` text, hover `olive-wash`. Destructive: `danger` text inline, or filled `danger` in alerts. Icon: 36 px circle, 1 px `stroke`, `aria-label` required. Disabled: opacity .45, `not-allowed`. Focus: `2px solid olive-line`, offset 2, on `:focus-visible` |
| 6.2 | **Segmented control** | Track `hairline-2`, radius 999, padding 3, gap 2. Option height 32–36, 13–14 px. Selected: white, `ink`, `0 1px 3px rgba(0,0,0,.12)`. Idle: transparent, `#5a5b55`. `role="radiogroup"` / `role="radio"` + `aria-checked` |
| 6.3 | **Filter / tag chip** | Height 36 (filters) / 30 (note tags), radius 999. Idle white + `stroke` border. Selected `olive-tint`, `olive-line` border, `olive-ink`. Tag chips `aria-pressed` |
| 6.4 | **Switch** | 50×30 (settings) / 46×28 (sheet), padding 3, `role="switch"` + `aria-checked`. On: `olive` track. Off: `stroke-off` track **with 1 px `control-line` border**. Knob white 24/22 px |
| 6.5 | **Checkbox** | 24×24, radius 7, 1.5 px border. Unchecked: white, `control-line`. Checked: `olive` fill, white check. Done label: line-through + `muted`. `aria-label` "Mark as done" / "Mark as not done" |
| 6.6 | **Text input / textarea / search** | Height 44 (36 compact), radius 10 (search 999), **1 px `control-line` border**, white bg; placeholder `muted`; focus ring as buttons |
| 6.7 | **Toast** (O1) | Glass pill, padding `10 10 10 18`, 14 px, `role="status"`, optional **Undo** (primary, 32 px). Auto-dismiss 2.8 s, 5 s with Undo. One at a time. Library: bottom 28, centred over main (offset by sidebar). Side panel: bottom 16, full width minus 32 |
| 6.8 | **Popover menu** | Under trigger, width 220–250, glass, radius 14, padding 6; items height 40, radius 9; optional helper line; separators; outside click and `Esc` close; arrow keys move focus |
| 6.9 | **Sheet** | Scrim + panel `min(560px,100%)`, glass .78, radius 22, padding 22, gap 16; serif 26 title + round close (32 px). `role="dialog"`, labelled, focus trapped, returns focus to trigger |
| 6.10 | **Alert dialog** | Panel `min(380px,100%)`, radius 20, centred; serif 24 title; body 14 `ink-3`; equal **Cancel** (secondary) and destructive (filled `danger`). `role="alertdialog"`; initial focus on **Cancel** |
| 6.11 | **Card** | White, 1 px `hairline`, radius 16, no shadow; highlight variant border `olive-line` |
| 6.12 | **Status pill** | 12 px, padding `3 10`, radius 999, colours per §5.1 |
| 6.13 | **Citation chip** | Inline after AI text: 11 px, line-height 18, padding `0 7`, radius 999. Idle `olive-tint`/`olive-ink`; selected `olive`/white. `aria-label="Show source {n}"`. Min hit area 24×24 (padding via pseudo-element) |
| 6.14 | **Unverified chip** [SPEC] | `warn-bg`/`warn-ink`, ⚠ + "Not found in the transcript"; replaces the citation chip |
| 6.15 | **Banner** [SPEC] | Inline, radius 12, padding 12/16, icon + text + optional action + dismiss. Info `olive-wash`; warning `amber-bg`/`amber-ink`; error `#fbe7e2`/`danger` |
| 6.16 | **Level meter** [SPEC] | 4 px bars, `olive` on `stroke-off`, labelled "You" / "Meet tab"; `aria-hidden` (state also given as text) |
| 6.17 | **Skeleton row** [SPEC] | `hairline-2` bars, radius 6; no shimmer under reduced motion |
| 6.18 | **Coach-mark tip** | Tutorial only: dark (`ink`/`paper`) or white over Meet; radius 12; numbered 22 px circle; `pointer-events: none` |
| 6.19 | **Video player** [SPEC] (K1) | Card radius 16, 1 px `hairline`, no shadow; video area 16:9 on `ink`, `object-fit: contain`, poster image until play. Controls bar below the video (white, padding 10/14, gap 10): play/pause icon button · time "mm:ss / mm:ss" (12, tabular) · seek bar (4 px, `olive` on `stroke-off`, 24 px hit area) · speed popover 1× · 1.25× · 1.5× · 2× · fullscreen icon button. Keyboard when focused: Space play/pause, ←/→ 5 s. All icon buttons labelled ("Play video", "Pause video", "Full screen"). No autoplay |

---

## 7. Onboarding and sign-in

**[SPEC]** Full-page extension page that opens on install. Centred column, max width 560, `paper`
bg, progress dots (4) at top. Target: under 60 seconds (FEATURES A3).

### 7.1 Welcome (A1)
- H1 "Nothing joins your call."
- Body: "Zeno listens from inside Chrome. It records two audio lanes — your microphone and the
  Meet tab — plus the Meet tab's video, and turns them into a transcript and notes."
- Four rows (icon + title + line): *Me — your microphone* · *Them — the Meet tab* ·
  *Screen — what the Meet tab shows; you can turn it off* · *Never used for training*.
- Primary **Continue with Google** (Google mark per Google brand guidelines). Footnote "Only your name
  and email." (scopes `openid email profile` only — FR-ONB-02).
- Errors: "Sign-in didn't finish. Try again." with retry.

### 7.2 Microphone (FR-ONB-03)
- Card: mic icon, "Allow microphone", "Chrome can only ask on this page."
- Primary **Allow microphone** → calls `getUserMedia` on this visible page (the offscreen document
  cannot prompt).
- Granted: accent check + "Microphone ready" + auto-advance.
- Denied: "Microphone blocked — you can still record the other side of the call." · link
  "How to turn it on" · secondary **Record 'them' only** (continues; Home setup step 2 stays open).

### 7.3 Preferences (FR-ONB-04) — skippable via "Use defaults"
| Setting | Control | Default |
|---|---|---|
| What people speak | Segmented Auto · English · Hindi · Hinglish | Auto |
| Write my notes in | Segmented English · हिन्दी · Hinglish | English |
| Recording retention (audio and video) | Segmented Delete after notes · 7 days · 30 days | **7 days** (D-02, ADR-0011) |
| Tell people in Meet chat | Segmented One click · Automatic · Off | **One click** (FR-CON-01) |

### 7.4 Consent acknowledgement (FR-ONB-06)
Checkbox (required before first recording): "I'll tell people when I'm taking notes, and get consent
where required." + link to a short explainer. **Continue** disabled until checked.

### 7.5 Done
"Join a Google Meet call and press Start." · 3-step illustration (join → Start → notes) ·
**Close this tab**.

### 7.6 Landing page (web root; body and header 2026-12-04, closing footer 2026-12-02)
Shown signed out at the site root and signed in at `#/welcome` (a deep link signed out keeps the
short sign-in card). **Body**, on the sheet:
- **Header (2026-12-04):** sticky over the whole page, footer included. At the top of the page it
  is a flat bar with no background, its content lined up with the page's edges; once the page has
  scrolled (more than 8 px) it turns over 260 ms (none with reduced motion) into a floating pill
  (surface at 86 % with blur, hairline, soft shadow, 10 px from the top, 50 px tall, max 1120 px).
  Compact, like a product site's header: the wordmark at 22 px (20 px under 551 px), 14 px links
  36 px tall (44 px on touch screens), a 36 px account button; centred **Features ▾** · How it works · Privacy · FAQ
  (hidden under 861 px); the account action on the right, primary: "Sign in with Google" or "Open
  your library". Section targets scroll to 84 px below the top so the pill does not cover them.
- **Features menu:** a disclosure (button with `aria-expanded`, not an ARIA menu) that opens on
  mouse hover (a hover preview closes 160 ms after pointer exit), on click, Enter or Space;
  explicit activation or moving keyboard focus into the panel keeps it open until dismissed; Esc returns
  focus to the button; a click outside or focus leaving closes it. A compact 620 px panel centred under
  the pill: four rows, each a 40 × 36 Moonrise tile with an 18 px icon, a 14 px title and one 13 px line, that scroll to the
  section showing them (Notes with sources → sample; Live transcript and Your notes lead → How it
  works; Your recordings → Privacy), with a 3 px accent bar on hover/focus; and a featured card
  "Ask this meeting" **New** with a small picture of a question and a cited answer, a prompt to choose a meeting and open Ask → Open your meetings. Fades in over
  160 ms (none with reduced motion).
- **Hero:** kicker "Bot-free notes for Google Meet"; H1 "Meeting notes that understand
  *Hinglish*"; "Nothing joins your call. Zeno records Google Meet from Chrome and links
  notes to the transcript."; primary **Sign in with Google** (signed in:
  **Open your library**) and secondary **Explore sample notes** (scrolls to the sample); "Google sign-in opens your library. The Zeno team provides the Chrome extension to private testers." until a store link exists (`CHROME_STORE_URL`).
- **Sample meeting card** "Launch planning", captioned "Said in Hinglish, noted in English.": two
  notes (Decision, Action item), each with a
  timestamp button (`aria-pressed`, controls the excerpt) that swaps the transcript excerpt below
  (speaker · time, the Hinglish line, `lang="hi-Latn"`). Synthetic content only.
- **How it works:** Start from your Meet tab · Jot down what matters · Review the meeting
  (→ View your meetings).
- **Privacy** "Your recordings, your choice": three facts (7-day default, 30 days or deletion once
  notes are ready; Zeno never trains AI models on your meetings; export or delete any meeting) →
  Open settings. Signed out, library links start sign-in and return to that screen.
- **Questions:** five collapsed `<details>` rows with a trailing disclosure chevron (Does anything join my call? · Do others in the
  call need to agree? · Who can see my recordings? · Does it work for Hindi and Hinglish? · Is it
  free?) with one- or two-sentence factual answers. The consent answer says Zeno posts no notice,
  so the user tells everyone first (the Meet chat notice is off, §9 2026-11-09).
- Every link and button is at least 44 px tall on touch screens.

**Closing footer.** Anirudh asked for an end like two reference sites (a curtain-reveal dark footer; a giant wordmark
across the bottom). The page above is a sheet with 36 px rounded bottom corners (24 px under
861 px) and a hairline edge; the footer (`night` tokens, §5.1) sits beneath it. Where the whole
footer fits on screen (≥ 861 px wide, and the footer's measured height ≤ the window height;
2026-12-04, replaces a fixed ≥ 760 px guess that hid the heading on some laptops) it is
`position: sticky; bottom: 0` under the sheet, so the sheet lifts off it as you scroll; elsewhere
it is a normal block. On windows up to 860 px tall with a mouse or trackpad the footer is tighter
(32 px link rows, wordmark at most 28vh) so the reveal still fits. Contents: the
closing call to action ("Stop typing through your meetings." in Newsreader, a dashed connector,
then "Sign in with Google to open your meeting library." with **Sign in with Google**, or signed in
"Your transcripts and notes are in your library." with **Open your library**, light on night); link columns (On this page, Your library, Languages); "© 2026 Zeno" and "Bot-free meeting
notes for Google Meet"; then **Zeno** across the width in DM Sans 600 with Moonrise gradient fill
(`min(27vw, 36vh, 400px)`, 30vw on phones, decorative and hidden from screen readers). No motion
beyond scrolling; focus rings use `night-mark-to`.

### 7.7 Link previews and favicon (2026-12-02)
`web/index.html` carries the page title "Zeno · Meeting notes that understand Hinglish", a
description, Open Graph and Twitter (`summary_large_image`) tags, a canonical link and an SVG
favicon (the Moonrise "Z" tile). The preview image `web/public/og-image.png` (1200 × 630, light
tokens, sample meeting lines) is drawn from `web/og/og-image.html`; regenerate with
`sh web/og/render.sh`. Scrapers need absolute URLs, so the tags use `__PUBLIC_ORIGIN__`, which
`web/server` replaces with `PUBLIC_ORIGIN` (dev and unset: relative). All routes share these tags
(one document, hash routing).

---

## 8. In the call: Meet overlay, side panel, recording

### 8.1 Recording state machine (shared by badge, prompt, pill, panel — C2, ARCHITECTURE §4.3)
```
idle ──Start──► starting ──► consent* ──Post and start / Skip──► recording ⇄ paused
  ▲                │                                               │   │
  │                └──error──► error                reconnecting ◄─┘   │ Stop / leave / tab closed
  │                                                                    ▼
  └────────────── ready ◄──────── processing ◄──────────────── stopping
* consent step shown when "Tell people in Meet chat" is One click; Automatic posts without the step;
  Off skips it.
```
Rules: one active recording (FR-REC-07); paused sends and stores nothing (FR-REC-03); 4 h limit with
warning at 3:45 (FR-REC-08); leaving the call or closing the tab = Stop (FR-REC-06); the state lives in
the service worker (persisted in `chrome.storage.session`) and every surface subscribes to it.

### 8.2 Meet prompt (B1, FR-DET-01..02)
- Rendered by the content script in Shadow DOM, absolute **top 18 / right 18** of the Meet viewport,
  width `min(300px, calc(100% − 36px))`, glass, radius 18, padding 16, gap 12. Must not overlap
  Meet's own controls or participant panel; if Meet's right-hand panel is open, shift left of it.
- Brand tile 26 px + "Take notes for this call?" (14/600).
- Body: "Nothing joins the call. To start, press {shortcut} or click the Zeno (Z) icon in
  Chrome's toolbar, then Start." (13, `#3a3b35`); {shortcut} is a small key cap, **Ctrl+Shift+R**
  on a Mac (Control) and **Alt+Shift+R** elsewhere. Chrome lets an extension record a tab only after
  its toolbar icon or shortcut, never after a click in the page (ARCHITECTURE §26.2 Q1, 2026-11-06),
  so the prompt explains how to start instead of offering a Start button.
- Pre-recording reminder (12, `muted`): "Audio and the Meet tab's video will be recorded." When video
  is off for this meeting (setting off or retention "Delete after notes"): "Audio will be recorded."
  (FR-CAP-14, ADR-0011 §3.5).
- **Not now** (secondary on glass, right-aligned). It hides the prompt for this call; the toolbar
  icon and the shortcut still start recording.
- Appears ≤ 5 s after joining, never in the lobby or on the Meet home page. Hidden when the setting
  "Offer to take notes when I join a call" is off.
- Keyboard: focusable, `Esc` = Not now. Announced via `aria-live="polite"` once.

### 8.3 Toolbar badge
Idle: no badge. Recording: ember dot badge, tooltip "Zeno — taking notes {mm:ss}" ("Zeno —
recording audio and screen {mm:ss}" when video is on). Paused: grey
"II". Reconnecting: amber "!". Error: red "!". Click opens the side panel on the Meet tab.

### 8.4 Recording pill (over Meet)
- Glass pill top-left: 9 px ember dot (pulsing) + "Taking notes" + `mm:ss`. When video is on, a
  14 px `video` icon follows the timer (`aria-label` "Recording audio and screen"). Paused: white dot,
  no pulse, "Paused" (audio and video both paused). Reconnecting: amber dot, "Reconnecting — audio
  saved".
- **Draggable** to any corner; position remembered per user. Collapsible to just the dot.
- Click → focuses the side panel.
- Production does **not** restyle Meet's own tiles (the prototype's active-speaker ring on tiles is
  illustrative only — §19, item 9). Active speaker is shown in the panel transcript.

### 8.5 Side panel — Ready and Consent
Panel width: Chrome side panels are user-resizable; design for **320–480 px** (prototype 360–380).

**Header** (padding 14/16, bottom border): status dot + label (Not recording / About to start /
Recording / Paused / Reconnecting / Finishing up / Done) + timer · actions (§8.6) · overflow menu
(… → *Stop and delete this recording…*, *Consent log* after the call).

**Ready (idle):** H3 "Ready when you are" · "Your mic and the Meet tab are recorded as two separate
lanes, so you're always labelled correctly." · recording options (below) · **Start taking notes**
(primary 44 px).

**Recording options [SPEC] (FR-CAP-14, ADR-0011 §3.1)** — a small inset card (`paper-2`, radius 12,
padding 12/14) shown in Ready and in the Consent step, so the choice is visible before anything
records. Values start from Settings (§15.1) and apply to **this meeting only**.
- **Record video** switch (46×28) · helper "Records what the Meet tab shows — the video grid and
  anything people present." Default from `recordVideo` (on).
- **Video quality** segmented **Standard · Data saver** (shown only when video is on) · helper
  "Data saver uses less upload — good for slow or mobile connections."
- **What to record** [P1] (FR-CAP-15) segmented **Meet tab · Whole screen** (shown only when video is
  on). Whole screen helper: "Use this when you present your own screen. Chrome asks which screen to
  share. Everything on it is recorded, including notifications." Chrome's screen picker opens after
  Start.
- When retention is "Delete after notes", the switch shows off and disabled, with the helper "Video
  is off because recordings are deleted as soon as your notes are ready. Video is only kept for
  replay." + link **Change in Settings**. The saved `recordVideo` value is kept, so video comes back
  on when retention changes.
- Started from the Meet prompt with consent mode Automatic or Off (no Consent step): the saved
  settings apply, and the prompt's reminder line (§8.2) has already said what is recorded.

**Consent step (C3, FR-CON-01..02):** H3 "Let everyone know?" · "We'll post this in Meet chat. You can
edit it first." · textarea (min-height 110, radius 12, `paper-2`, `control-line` border), prefilled
with the default (`DEFAULT_USER_SETTINGS.consentMessage` in `shared/contracts`):
> Hi all — I'm using Zeno to record this call (audio and screen) and take notes. Batayein agar aap
> comfortable nahi hain.

When video is off for this meeting and the message is the unedited default, the textarea shows the
audio-only variant: "Hi all — I'm using Zeno to record this call (audio) and take notes. Batayein
agar aap comfortable nahi hain." (§19, item 20). Toggling **Record video** in this step swaps the
variant while the text is unedited.

Recording options card (above) · **Post and start** (primary) · **Skip** (secondary) · footnote
"You're responsible for getting consent where the law requires it."
- On success: toast "Posted in Meet chat"; consent log entry written.
- On DOM posting failure: banner "Couldn't post — copy this message" + **Copy** button; recording
  continues; log records "Note posted: No (failed)".

### 8.6 Side panel — Recording (D1, E1, E2)
- **Header actions:** **Pause/Resume** (secondary) · **Stop** (primary). If pausing or resuming
  fails, a toast says "Couldn't pause. Try again." / "Couldn't resume. Try again." and the state
  stays as it was.
- **Lane health row [SPEC] (C1, FR-LIV-07):** two level meters "You" and "Meet tab" + connection text
  "Good connection" / "Slow" (amber) / "Offline" (red).
- **Video status [SPEC] (K1, FR-CAP-12..13):** one line under the lane health row (12, `muted`):
  `video` icon + "Recording screen" (whole screen, P1: `monitor` icon + "Recording your whole
  screen"). Data saver adds " · Data saver"; when it switched on automatically: " · Data saver (slow
  connection)" and a one-time toast "Switched to data saver to keep audio smooth." Video off:
  `video-off` icon + "Video off". While the audio WebSocket reconnects, video keeps recording to this
  computer and its upload waits; no extra banner (§9 Reconnecting covers it). Upload progress is not
  shown during the call.
- **Tabs** (segmented, full width): Transcript · My notes · {count}.
- **Transcript list:**
  - Line: speaker (12/600; "You" in `olive`, others `ink`) + time (`muted`, tabular) + text 14/1.5.
  - **Interim** text (from `transcript.interim`) shows in `muted` italic and is replaced in place by
    the final segment (`transcript.segment`) in `ink` (FR-LIV-02).
  - **Script consistency:** if the provider's interim text arrives in Devanagari while finals are
    shown in Roman (e.g. Devanagari Hindi from the STT provider, transliterated by the assembler — ADR-0001 §0),
    transliterate interim text to Roman on the client before display, so lines never flip script.
  - Unknown remote speakers show as "Speaker 1, 2…" until named (D5).
  - Empty: "Listening… the transcript appears as people speak."
  - Paused marker pill: "Paused — nothing is being recorded" (applies to audio and video).
  - When the user scrolls up: glass pill "↓ Jump to live" bottom-centre (FR-LIV-04) [SPEC].
- **My notes list:** time (11, tabular, 38 px column) + tag (11/600 `olive`, e.g. DECISION) + text 14 +
  delete (28 px round ×, `aria-label="Delete note"`). Empty: "No notes yet. Type a few words below
  when something matters — each note becomes a heading in your summary."
- **Composer** (`paper-2`, top border): tag chips **Note · Decision · Action · Question** (single
  select, default Note) · input (44 px, radius 10, placeholder "Type a note and press Enter",
  `aria-label="New note"`) · 44 px send (olive with text, `stroke-off` empty).
  - Enter/send adds the note stamped with **session time** (ARCHITECTURE §5.5) and switches to My
    notes.
  - Typed prefixes `DECISION:`, `ACTION:`, `QUESTION:`, `IMPORTANT:` are recognised and converted to
    tags (FR-NOTE-03). Hinglish aliases are an open decision (§19, item 15).
  - Notes autosave every 2 s, are kept in IndexedDB while offline, and sync when back (FR-NOTE-01/05).
- Tutorial tip (first recording only): "Pick a tag, type a few words, press Enter. When you're done,
  press Stop."

### 8.7 Side panel — Processing and Ready (F1, NFR-PERF-03)
- **Processing:** H3 "Writing your notes…" + three steps whose 22 px circles fill in turn, mapped to
  pipeline jobs (ARCHITECTURE §9.2):
  1. *Finishing the transcript* → `finalize_transcript`
  2. *Finding decisions and to-dos* → `summarize`
  3. *Linking every point to what was said* → `validate_citations_and_owners`
  Progress comes from the meeting's processing step (§19, item 4). Target ≤ 60 s P95. The user may
  close the panel; a notification arrives when ready.
- **Ready:** 44 px `olive-tint` check · H3 "Your notes are ready" · "{mm:ss} recorded · {n} notes ·
  {m} action items" · **Open notes** (primary) → Meeting detail in the library tab. Chrome
  notification "Notes ready: {title}".
- **Uploading video [SPEC] (FR-CAP-13, ADR-0011 §3.3):** notes never wait for video. If fragments are
  still on this computer when the call ends, Processing and Ready show an extra row below their
  content: `video` icon + "Uploading video — {N}%" (13, `ink-3`, tabular) + 160×4 progress bar
  (`olive` on `hairline-2`, 400 ms width transition) + helper (12, `muted`) "You can close this panel.
  Keep Chrome open until it finishes." Then "Preparing video…" (server finalize), then the row
  disappears. While uploading, the header label stays "Done". If the upload cannot finish (Chrome
  closed, still offline), the fragments stay on this computer and the upload continues the next time
  the extension runs [Verify in the S1 capture spike]; the meeting view shows the same state (§12.5).
- **Too short** (< 2 min or < 50 words — FR-PROC-05): "Too short for a summary — here's the
  transcript." · **Open transcript**.
- **Failed:** "We couldn't write notes for this meeting." · **Try again** · "The transcript is saved."

---

## 9. Failure, recovery, and edge states

All states use colour **and** text (UI-02). Amber = degraded, red = stopped.

| State | Panel header | Recording pill | Body / action | Requirement |
|---|---|---|---|---|
| **Reconnecting** | amber dot + "Reconnecting" | "Reconnecting — audio saved" | Warning banner: "Your connection dropped. Audio is being saved on this computer and will upload when you're back online." | C4, FR-CAP-07 |
| **Back online** | normal | normal | Toast "Back online — catching up" (once) | C4 |
| **Mic lost** | amber + "Your mic stopped" | unchanged | Banner: "We can't hear your microphone. The rest of the call is still being recorded." + **Choose microphone** | FR-CAP-10 |
| **Meet tab silent ≥ 15 s** (while mic has signal) | — | — | Banner: "No sound from the Meet tab. Is the call muted?" | FR-CAP-10 |
| **Transcript delayed** (STT degraded) | amber + "Recording — transcript delayed" | unchanged | "We're still recording. The transcript will appear after the call." | NFR-REL-05 |
| **Consent post failed** | — | — | §8.5 failure banner | FR-CON-01 |
| **Video stopped** (encoder error, Meet tab video lost) [SPEC] | unchanged | `video` icon removed | Banner (warning): "Screen recording stopped. Audio is still being recorded." Video status line shows "Video off" | FR-CAP-12, ADR-0011 |
| **Whole screen sharing ended** (P1, user pressed Chrome's "Stop sharing") [SPEC] | unchanged | `video` icon removed | Toast "Screen recording stopped. Audio is still being recorded." | FR-CAP-15 |
| **Error** | red + "Recording stopped" | red pill | "Something went wrong and recording stopped at {mm:ss}." (without a known time: "Something went wrong and recording stopped.") **Start again** · **Dismiss** (**Get help** waits for a help page, `TODO(help-page)`). Pending audio is offered under **Crash recovery**, not promised here. When Chrome refused the tab (`capture_not_allowed`): the toolbar-icon explanation and **Dismiss** only — clicking the icon restarts the recording by itself, and a Start in the panel would be refused again. | NFR-REL |
| **Crash recovery** (audio left on this computer) | — | — | Extension side panel, on every view except the live one, one warning banner per interrupted recording of the signed-in account (only on the computer that holds the audio; the web library shows nothing): "A recording from {time} didn’t finish." ({time} = short month, day, hour:minute) · **Recover meeting** · **Discard…**. Uploading: buttons disabled, banner adds "Uploading pending audio…"; success toast "Pending audio uploaded". Upload failed: banner adds "We couldn’t upload the pending audio. Try again." and **Recover meeting** stays. Meeting already closed: banner adds "The meeting is closed. Its pending audio can’t be uploaded." and only **Discard…** remains. **Discard…** opens an alert "Discard pending audio?" / "This removes only the pending audio on this computer. Anything already saved to your library stays there." · Cancel · **Discard audio** (failure inside the alert: "We couldn’t discard the pending audio. Try again."); success toast "Pending audio discarded". Recovery works only while the gateway still holds the session: it ends an abandoned session about 30 minutes after the last activity (`ABANDONED_END_MS`), after which the meeting is closed. Pending audio nobody recovers is deleted from this computer after 7 days | FR-CAP-08 |
| **Session limit** | — | — | At 3:45:00 toast "Recording will stop in 15 minutes (4-hour limit)." | FR-REC-08 |
| **Second Meet tab** | — | — | Alert "You're already recording another call" · Cancel · **Stop that one and start here** | FR-REC-07 |
| **Stop and delete** | — | — | Alert "Stop and delete?" / "Recording stops and everything from this call is deleted, including video. Use this if someone doesn't want to be recorded." · Cancel · **Stop and delete**. Video fragments still on this computer are deleted too | FR-CON-04 |
| **Signed out / token expired** | — | — | Panel: "Sign in again to keep your notes" · **Sign in** (recording keeps buffering locally) | ARCHITECTURE §13 |
| **Mic denied at start** | — | — | "Recording the Meet tab only. Turn on your mic to include your voice." · link | FR-ONB-03 |

---

## 10. Home

Purpose: orientation — finish setup, return to recent meetings, see my to-dos.
Layout: column, gap 36, max width 1080.

1. **Header:** date (13 `muted`, "Tuesday, 28 October"); H1 "Good {morning|afternoon|evening},
   {first name}" (morning < 12:00, afternoon < 17:00, else evening; user's time zone).
2. **Recovery banner** if any (§9).
3. **Setup card** (A3): H2 "Get set up in three steps" (→ "You're all set"), "{n} of 3 done",
   160×4 progress bar. Step tiles (`repeat(auto-fit,minmax(220px,1fr))`, gap 14, radius 12, padding 18):
   1. *Sign in with Google* — "Only your name and email. We read your calendar only if you
      connect it in Settings, and never your Gmail."
   2. *Allow your microphone* — "So your own voice is in the notes, labelled as you."
   3. *Record your first meeting* — "Join any Google Meet call and press Start in the small prompt at
      the top right." + **How recording works** (opens the tutorial preview).
   Marker 26 px: done = olive fill + ✓; pending = olive outline + number. First incomplete step is
   "current" (`olive-line` border, `olive-wash` bg, shows CTA). Step 3 completes after the first
   recording reaches Ready. The card hides permanently 7 days after completion.
4. **Up next** [SPEC] (§10.1) — only when a calendar is connected; above the two columns.
5. **Two columns** (`1.4fr / 1fr`, gap 28):
   - **Recent meetings:** H2 + "See all" → Meetings. 4 rows: title 15/500, status pill, meta
     "When · Length · People" 13 `muted`. Hover `#fafaf5`. Click → detail.
   - **Your to-dos:** H2 + "See all" → Action items filtered to **Assigned to me**
     (`#/action-items/mine`, §14). Up to 4 open items owned by the user: checkbox +
     text 14 + "{due} · from {meeting}" 12 `muted`. Empty: "You're all caught up."

### 10.1 Up next and notes before the call [SPEC] (ADR-0013, 2026-11-18)

Shown only when Google Calendar is connected (§15.7). Lists today's and tomorrow's events that
have a Google Meet link, soonest first, at most 5 (+ "{n} more tomorrow" muted).

- Card H2 "Up next" + meta "From your Google Calendar · updated {time}". Row: time 14 tabular
  ("10:00–10:30", "Tomorrow 09:30") · title 15/500 · "{names}" 13 `muted` (first 3, "+{n}") ·
  notes count chip "{n} notes" when any · **Join** (ghost, opens `meet.google.com/{code}` in a new
  tab) · **Notes** (ghost) → sheet below. A row whose recording exists shows "Recorded" and opens
  the meeting.
- **Notes before the call** sheet: title "Notes for {title}", helper "What do you want to cover?
  Each line becomes a heading in your notes, and the summary fills it in." TextArea (one note per
  line, up to 30 lines, `aria-label` "Notes before the call"), footer **Cancel** · **Save**; toast
  "Notes saved". When the recording starts in Meet, these lines appear in the side panel as your
  first notes (sessionMs 0) and anchor the summary like any other note (F2).
- Empty: "No Meet calls today or tomorrow." Before the first sync: "Syncing your calendar… this
  takes up to a minute." Needs reconnect: `warning` Banner "Your calendar
  stopped syncing. Reconnect it in Settings." with **Settings**.
- Recordings on a calendar meeting take the event's title; the AI title never replaces it.
  Attendee names (and company names from their email domains) are sent to the transcription as
  keyterms from the first second, so names are spelled right before anyone speaks.

---

## 11. Meetings library (H1, H2, FR-LIB-01..03)

1. Header: H1 "Meetings" + search (340 × 44, radius 999, `control-line`, icon left 14, placeholder
   "Search words, people, or decisions", `aria-label="Search meetings"`, clear button when non-empty).
2. Filter chips (single-select): All · General · Client call · Standup · Interview · 1:1 · MoM.
3. Table card: header row (12 uppercase `muted`, .04em) Meeting · When · Length · Status; columns
   `minmax(0,1fr) 130px 90px 120px`, gap 16, padding 12/20. Row: title 15/500 + "{people} ·
   {template}" 13 `muted`, with a 14 px `video` icon (`aria-label` "Has video") when the meeting has
   video; When 14 `ink-3`; Length tabular; Status pill; recording meta label under status when
   relevant. Rows are buttons. Newest first; paginate/infinite scroll at 50.
4. Empty search: "No meetings match "{query}"." + **Clear search**.
5. Search covers titles, people, templates, notes, summaries, and transcripts via Postgres FTS
   (ARCHITECTURE §11.5); Hinglish spelling normalized; script-insensitive search is P2 (ML-07).
   Results < 1 s (FR-LIB-03). Debounce 250 ms.
6. Rows in status **Recording** show a live dot and open the Meet tab instead of the detail.

### 11.1 Folders [SPEC] (2026-11-18, idea from the Yogurt recorder)

Personal folders for the library. One folder per meeting at most; a meeting without a folder is
"Unfiled". Folders belong to the workspace (today one person); names are unique, case-insensitive,
1–60 characters, at most 100 folders.

1. **Folder chips** under the template chips (single-select, same ChipGroup, `aria-label`
   "Folder"): All folders · Unfiled · {folder names A→Z}. The chips are hidden until the first
   folder exists; the row always ends with **+ New folder** (ghost, small), alone before then so
   folders can be found. Selection is remembered like the search
   (§3). Combined with search and the template chip (AND).
2. **Folder actions:** when a folder chip is selected, a round **More** button ("Folder actions")
   follows the chips → **Rename folder** · — · **Delete folder…** (danger).
   - Rename / New folder: Sheet "Rename folder" / "New folder" with one input (`aria-label`
     "Folder name", placeholder "e.g. Client calls"), footer **Cancel** · **Save** / **Create**.
     Errors under the input: "A folder with this name already exists." · "Use 1–60 characters." ·
     "You can have up to 100 folders."
   - Delete: AlertDialog "Delete “{name}”?" — "The meetings in it stay in your library, unfiled."
     Confirm **Delete folder**. Toast "Folder deleted".
3. **Row meta** adds the folder: "{people} · {template} · {folder}" (only when filed).
4. **Move:** the row and detail **More** menus get **Move to folder…** (above the separator) → Sheet
   "Move to folder": radio list of folders (A→Z) plus **No folder**, current one checked; a
   **+ New folder** row at the end opens an inline input and moves the meeting into the new folder
   on Create. Choosing a folder moves at once, closes the sheet and shows toast "Moved to
   {folder}" (or "Removed from {folder}").
5. **Empty folder:** "No meetings in {folder} yet." + **Show all meetings**. Empty Unfiled: "Every
   meeting is in a folder."

### 11.2 Folder suggestion [SPEC]

After the first notes are ready, if the user has at least one folder and the meeting is unfiled,
the AI may suggest one existing folder (never a new one). It suggests only when it is confident;
otherwise nothing is shown. Suggestions never move anything on their own.

- **Meeting detail**, under the header meta: `info` Banner "Looks like this belongs in
  **{folder}**." · **Move** (secondary, small) · dismiss ×. Move = §11.1 item 4 move with its toast;
  dismiss = the suggestion is not shown again for this meeting.
- The Banner disappears once the meeting is in any folder.
- Meetings rows show nothing for suggestions (no badge), to keep the list quiet.

---

## 12. Meeting detail (FR-LIB-02, F1–F4, F10)

### 12.1 Sticky glass toolbar
Padding `10 32`, glass (no shadow), bottom border. Left → right: **‹ Meetings** (ghost) · centred
title (14/500, ellipsis) · **Template** button (secondary, refresh icon + current template) → §12.2 ·
**Share** (primary) → §13.1 · **More** (round, "More actions") → Rename · Move to folder… (§11.1) ·
Download as .md · Consent log · — · Delete meeting… (danger).

### 12.2 Regenerate menu (F5, F6, FR-SUM-07)
Helper "Rewrite these notes as…" · General · Standup · Client call · Interview · 1:1 · MoM (✓ current).
On pick: summary card fades to 35 % while the job runs; when the new version returns, show an inline
banner **"New version ready · Keep · Go back"** — the previous version stays until the user chooses
(FR-SUM-07). User-edited items are preserved where possible (FR-SUM-08). Toast "Rewritten as {T}
notes" after Keep. Output language changes in Settings apply on the next regenerate.
While a new version waits for Keep / Go back, no other rewrite starts: if one is asked for anyway
(another tab started it), toast "Keep or go back to the new version first." and the notes reload
to show the banner.

### 12.3 Header and tabs
- Meta: "{When} · {Length} · {People} and you" (+ " · {folder}" when filed, §11.1) + recording label ("Recording 5 days left" /
  "Recording deleted"; covers audio and video).
- H1 title (46). Double-click or More → Rename = inline input (same type, bottom border 1.5 px
  `olive-line`); Enter/blur saves (toast "Renamed"), `Esc` cancels. `aria-label="Meeting name"`.
- **Processing** status: replaces content with a centred card — pulsing olive dot, "Writing your
  notes…", "This usually takes under a minute. You can leave this page — we'll let you know when
  they're ready."
- **Improved transcript banner** (D2, after batch pass) [SPEC]: `olive-wash` — "We improved this
  transcript after the call. Your notes were updated to match." · **See what changed** · ×.
- **Tabs:** Notes · Transcript · Ask (44 px, 15 px; selected `ink` + 2 px olive underline). Ask: §12.7.
- Content grid: `1.55fr / 1fr`, gap 28, `align-items: start`.

### 12.4 Notes tab (left card, padding 32/36, gap 26)
1. **Legend** (12 `muted`): `ink` swatch "You wrote this" · `muted` swatch "Added from the
   conversation" · chip "1" "Click to see who said it".
2. **Overview** 16/1.6 `muted` (2–4 sentences, FR-SUM-01), in the output language.
3. **Anchored sections** (F2) — one per user note, in note order:
   - H3 = the note **verbatim** (`ink`, serif 25) + "your note · 23:07" (12 `muted`, tabular).
   - Bullets: en-dash `#c1c1ba` + AI text (15/1.6 `muted`) + citation chip(s).
   - No supporting transcript: italic bullet "Nothing in the conversation matched this note yet."
     (no chip).
   - Without user notes: topic sections whose meta reads "added from the conversation" (FR-SUM-04).
4. **Decisions** [SPEC] (F3): serif H3; bullets with ✓ `olive` marker; each cited; only explicit
   agreement (AI-06).
5. **Open questions** [SPEC]: bullets with "?" marker; cited.
6. **Unverified items** [SPEC] (FR-SUM-02, FR-CIT-04): `muted` italic + unverified chip (§6.14);
   never a citation chip.
7. **Inline edit** [SPEC] (FR-SUM-08): hover an AI bullet → pencil; edit in place; saved items show a
   small "edited" label. Editing an item of notes that were replaced since the page loaded them
   (a Keep elsewhere): toast "These notes changed. Showing the latest version." and the notes reload,
   so the next edit is on the current version. The same applies to the action items' done, owner
   and due changes (§12.6, §14, Home).
8. **Feedback** [SPEC] (FR-SUM-09): "Were these notes useful?" **Yes** / **No** (secondary, 32 px);
   No opens an optional comment field. Per-action-item Yes/No on hover.

### 12.5 Transcript tab (D6, K1)
- **Video player [SPEC] (K1, FR-CAP-12, ADR-0011 §3.4)** — when the meeting has video
  (`Meeting.video` not null), the player (§6.19) sits **above the transcript**, full width of the
  left column, gap 16 to the first row. It is sticky (top 76) with a max height of 320 px so it stays
  visible while the transcript scrolls; below 1280 px window width it scrolls with the page instead.
  States follow `Meeting.video.status`:
  - `uploading`: `paper-2` card at 16:9, `video` icon + "Video is still uploading from the computer
    that recorded it — {N}%" (when known) · "Your notes and transcript are ready."
  - `processing`: same card, "Preparing video…" (pulsing olive dot; static under reduced motion).
  - `ready`: the player, poster first.
  - `failed`: no player; one line (13, `muted`) "Video couldn't be saved. Audio and notes are fine."
  - `expired`: no player; "Recording was deleted after {n} days (your retention setting)."
  - No video: no player and no placeholder; line clicks play audio as before.
- **Click-to-seek:** clicking a transcript line (or its time) seeks the player to the segment start
  and plays: position = `segment.startMs − VideoPlaybackResponse.startMs` (session clock —
  ARCHITECTURE §5.5). Target accuracy ±0.5 s (FR-CAP-12). While playing, the current segment gets
  the `olive-hl` highlight and the list follows it unless the user has scrolled away ("↓ Follow
  video" glass pill, same as Jump to live). Paused stretches of the meeting play as a still frame
  with silence (ADR-0011 §3.4).
- Rows: grid `56px 1fr`, gap 12, padding 10/12, radius 10. Time (12 `muted`, tabular) · speaker
  (12/600; You = `olive`) · text 15/1.55. Lines cited by the selected citation: `olive-hl` (200 ms).
- **Speaker rename** [SPEC] (D5, FR-SPK-05): speaker label is a button → popover "Who is Speaker 3?"
  with participant suggestions from Meet + free text + **Apply to whole meeting**. Toast "Renamed
  Speaker 3 to Sameer K. everywhere." Never stores voiceprints (FR-SPK-06).
- **Search in transcript** [SPEC]: 36 px field at top; matches highlighted `match-hl`; "3 of 12" + ↑↓.
- **Echo-flagged lines** (ARCHITECTURE §8.1): hidden by default; "Show 2 possible echo lines" toggle
  reveals them in `muted` with a small "possible echo" label.
- **Caption lines** (ADR-0015, added 2026-12-10): a line taken from Meet's captions, where people
  talked over each other and the audio lost the words, carries the same small `muted` label
  reading "from captions". Shown with the other lines, never hidden.
- Click a line → plays from that point (video when available, otherwise audio, if retained) and
  highlights it while playing.
- Read-only in Phase 1; editing is Phase 2 (D6).

### 12.6 Right rail (sticky top 76)
**Citation popover and card** (F4, F10)
- **Hover/focus** a chip → popover within 200 ms with speaker + quote + time (FR-CIT-02).
- **Click** a chip → pins it in the citation card (border `olive-line`, radius 16, padding 20):
  filled chip + "Where this came from · {time range}" · one block per cited segment (speaker 12/600 +
  serif 19 quote in curly quotes) · **▶ Play from {mm:ss}** (toggles to **❚❚ Pause**, 3 px progress
  bar) · **Show in transcript** (ghost; switches tab and highlights).
- **With video [SPEC] (K1):** when the meeting's video is `ready`, the card shows the player (§6.19,
  16:9, full card width, no speed control) above the quote blocks, and **▶ Play from {mm:ss}** plays
  the video from the first cited segment's start (same mapping as §12.5). **Show in transcript**
  switches to the Transcript tab and the main player continues from the same position. While video is
  `uploading` or `processing`, Play uses audio and the card shows "Video is on its way." (12,
  `muted`).
- Footer: "Audio and video available for {n} more days" (audio only: "Audio available for {n} more
  days") / "Audio was deleted after notes were written." / "Recording was deleted after {n} days."
  If deleted, Play is disabled with the footer text as its description (no error toast).
- Chip numbers are per-summary display indices; each maps to one or more segment IDs from the
  summary payload (ARCHITECTURE §10). Audio and video use short-lived signed URLs (SEC-04;
`GET /v1/meetings/{id}/video`, HTTP range requests).

**Action items card:** serif 21 "Action items"; rows = checkbox + task 14 + "{owner} · {due}" 12
`muted`. Owner and due are tappable [SPEC] → popover pickers (owners = participants + Unassigned,
FR-SUM-03). Due shows the resolved date; if the meeting only gave a vague phrase ("this week"), show
the phrase as said.

---

### 12.7 Ask tab (E4 for one recording; Phase 1 since 2026-11-07)
Questions about **this recording only**, answered from its transcript and notes, visible only to
its owner. Route `#/meetings/{id}/ask`. Left column of the content grid; the right rail keeps the
citation card (§12.6), which shows the selected answer chip's source.
- **Intro** (13 `muted`): "Ask about this recording. Answers come only from what was said in it.
  Only you can see your questions."
- **History** (oldest first, gap 22): each entry is the question (15/600 `ink`) and below it the
  answer (15/1.6 `muted`) followed by its citation chips (§6.13, numbered 1…n per answer;
  clicking one pins it in the citation card, whose **Play from** and **Show in transcript** work as
  in §12.6). Answers from the meeting's details (title, date, start and end time in the viewer's
  time zone, duration, who took part) cite no transcript line: instead of chips they end with
  "From the meeting details" (12 `muted`). Refusals are fixed texts, never model-written, in
  `muted` italic with no chip:
  `off_topic` → "I can only answer questions about this recording." · `not_in_meeting` → "This
  recording doesn't say."
- **Empty history**: one `muted` line "For example: What did we decide about pricing?"
- **Composer** (below the history): textarea (§6.6, radius 10, min-height 72, max 500
  characters, placeholder "Ask a question about this meeting") · counter "{n} / 500" (12 `muted`,
  tabular, `danger` above 500) · **Ask** (primary, 40 px; disabled when empty, over 500 or
  waiting). Enter sends, Shift+Enter adds a line. `aria-label="Question about this meeting"`.
- **Waiting**: the sent question appears in the history at once with a pulsing olive dot and
  "Reading the recording…" (static under reduced motion); the composer is disabled.
- **Limits line** (12 `muted`, under the composer): "{used} of 30 questions this hour". At the
  limit the composer is disabled and an inline warning banner (§6.15) says "You've reached the
  question limit. Try again in an hour."
- **Errors** (inline error banner §6.15 above the composer, the question stays in the field):
  no model configured or vendor down → "Answers aren't available right now. Try again later." ·
  no transcript → "This recording has no transcript yet." · anything else → "Couldn't answer
  that. Try again."
- Hidden while the meeting is still recording; shown during processing (the transcript exists).

## 13. Share, export, delete

### 13.1 Share sheet (G1, FR-EXP-01..04)
Title "Share notes" · "Nothing is sent automatically. Copy it and paste into Slack, WhatsApp or
email." · format segmented **Markdown / Plain text** · switch **Include times** · live preview
(`pre`, DM Sans 13/1.55, wrap, max-height 260, radius 14).
```
# {Title}                      (plain text: TITLE IN CAPS)
{When} · {Length}

## Summary
{overview}

## {Note heading}
- {AI bullet} [23:05]          (times only with "Include times")

## Decisions
- {decision} [23:10]

## Action items
- [ ] {task} — {owner}, {due}  (plain text: "- " prefix; [x] when done)

## Open questions
- {question}
```
Unverified items are excluded unless the user edited them. **Download file** (secondary; `.md`
named from the slugified title) · **Copy** (primary; clipboard, closes, toast "Copied as Markdown" /
"Copied as plain text"). Formatting must survive paste into Slack, WhatsApp, Gmail, and Notion.

### 13.2 Export
- More → **Download as .md**: same text as the share preview.
- Settings → **Download all my data** (FR-SET-04): starts an export job → toast "We're preparing your
  download. We'll let you know when it's ready." → notification + Settings row "Your export is ready
  · Download" (link valid 24 h). JSON + Markdown archive.

### 13.3 Delete meeting (FR-SET-02)
More → **Delete meeting…** → alert "Delete this meeting?" / "Its audio, video, transcript, notes and
action items will be removed. You can undo for a few seconds." · Cancel · **Delete** → back to Meetings, row
removed, toast "Meeting deleted" + **Undo** (5 s). The server holds a short grace period before the
deletion job runs (§19, item 5).

### 13.4 Consent log sheet [SPEC] (FR-CON-03)
Sheet "Consent log": time · mode (One click / Automatic / Off) · "Note posted: Yes / No / Failed" ·
text sent · **Export** (.txt). Read-only.

---

## 14. Action items

> Pulled forward from Phase 2 (H4) in the prototype; requires a small data-model addition (§19,
> item 2).

- H1 "Action items" + "Everything people agreed to do, from all your meetings. Tick it off when it's
  done."
- Controls row (`page-head`: space-between, wraps): Segmented **Open / Done / All** (default Open)
  and an **assignee filter**: a native select styled as the compact input (§6.6, 36 px; auto width;
  on phones its own full-width row at 44 px), `aria-label="Filter by assignee"`. Options:
  **Everyone** (default) · **Assigned to me** · **Unassigned** · group **Participants** with the
  people who own an item in a list loaded on this visit (A–Z by display name). "Assigned to me" uses
  the recording's own lane, not the display name.
- Route: `#/action-items` opens with Everyone; `#/action-items/mine` (Home "See all", §10) opens with
  Assigned to me. The status and "Assigned to me" are filtered by the server
  (`GET /v1/action-items?status=&owner=me`); Unassigned and a named person narrow that list in the page.
- Rows (padding 16/20): checkbox 24 · task 15 · link "{owner} · from {meeting}" (13 `muted` → hover
  `olive`; opens the meeting; {owner} is "You", the person's name, or "Unassigned") · due (13
  `ink-3`, tabular, right).
- Check → toast "Marked done" + Undo. An item whose notes were replaced since the list loaded:
  toast "These notes changed. Showing the latest version." and the list and count reload (§12.4).
  Empty: Open with Everyone "Nothing left to do. Nice." · Done with Everyone "Nothing ticked off
  yet." · All, or any assignee other than Everyone, "No matching action items."
- Sidebar count = open items owned by anyone in the user's meetings; Home "Your to-dos" = open items
  owned by the user.

---

## 15. Settings (A4, FR-SET-01..06)

Inset-list pattern: overline label above a white radius-16 card; rows min-height 56–60, padding
14/20, dividers `hairline-2`. Every change saves immediately (PATCH) with a quiet "Saved" toast only
on failure-recovery.

### 15.1 Recording
| Row | Helper | Default |
|---|---|---|
| Offer to take notes when I join a call | A small prompt appears in Meet. Recording never starts on its own. | On |
| Tell people in Meet chat | Segmented One click · Automatic · Off. **Off asks for confirmation** ("Are you sure? People won't be told notes are being taken.") | One click (FR-CON-01) |
| Consent message | Editable default text (English + Hinglish), "Reset to default" | Default text §8.5 |
| Pause my mic when I'm muted in Meet | Side comments stay off the record. | On (FR-CAP-11) |
| Record video [SPEC] | Switch. "Also records what the Meet tab shows — the video grid and anything people present. You can turn it off for a single meeting before you start." When retention is "Delete after notes": shown off and disabled, helper "Video is off because recordings are deleted as soon as your notes are ready. Video is only kept for replay." (the saved value is kept for when retention changes) | On (`recordVideo`, FR-CAP-12, FR-CAP-14) |
| Video quality [SPEC] | Segmented Standard · Data saver. "Standard: about 470 MB of upload per hour. Data saver: about 200 MB, for slow or mobile connections. We switch to data saver on our own if the upload falls behind, so audio is never affected." Hidden when Record video is off | Standard (`videoQuality`, FR-CAP-13) |

### 15.2 Language (ML-01, ML-03, ML-05, F7)
- **What people speak:** Auto · English · Hindi · Hinglish (Auto).
- **Write my notes in:** English · हिन्दी · Hinglish (English) — applies to new meetings and on
  regenerate.
- **Show Hindi as** [SPEC, P1]: Roman (default, D-01) · Devanagari.

### 15.3 Privacy & data (L1–L3)
- **Recording retention (audio and video):** Delete after notes · **7 days** · 30 days
  (`retentionPolicy`, D-02, ADR-0011 §3.5), with an `olive` effect sentence:
  - 7/30: "Audio and video are deleted {n} days after each meeting. Notes and transcripts stay until
    you delete them."
  - Delete after notes: "Audio is deleted as soon as your notes are ready, and video isn't recorded.
    You won't be able to replay quotes."
  - Choosing Delete after notes while Record video is on shows the effect sentence only (no alert);
    §15.1 Record video becomes disabled with its explanation.
  Updates the sidebar privacy card, citation footers, and the recording meta labels.
- **Download all my data** · ".json + .md" · download icon (§13.2).
- **Who processes my data** · "{n} providers · none train on it" · expands: Speech to text — Google
  Cloud Speech-to-Text, US/EU (ADR-0001; Deepgram if the §6.2 gate fails; list the one in use) ·
  Writing summaries — {vendor once D-04 closes} · Hosting & storage (including video) — Google Cloud,
  Mumbai (ADR-0002); each "Never trains" in `olive` (FR-SET-06). Video is never sent to the speech or
  summary providers (ADR-0011 §3.5).
- **Product analytics** switch [SPEC]: "Share anonymous usage counts (never meeting content)" — On,
  can be turned off (PRD §19.6).
- **Delete my account and all data…** (danger) → alert "Delete your account?" / "Every meeting, note
  and recording will be permanently deleted within 30 days. This can't be undone." · Cancel · Delete
  account.

### 15.4 Notes & templates [SPEC]
Default template (General) · marker words (DECISION, ACTION, QUESTION, IMPORTANT + Hinglish aliases
once decided).

### 15.5 Vocabulary [SPEC] (D4)
Chip input "Names and words we should spell right" (e.g. Razorpay, Sameer, INR); removable chips;
helper "Used to improve spelling in future transcripts." Limit shown when near the provider's term
limit.

### 15.6 Account
Name, email (read-only), Sign out.

### 15.7 Calendar [SPEC] (ADR-0013)
Row "Google Calendar" with helper "See your upcoming Meet calls on Home, write notes before them,
and get names right from the start. Read-only; we never change your calendar."
- Not connected: **Connect** (secondary) → Google consent for read-only events only (separate
  from sign-in). Back on Settings: toast "Calendar connected".
- Connected: "Connected as {email} · synced {time}" + **Disconnect** (ghost, danger text) →
  AlertDialog "Disconnect Google Calendar?" — "We stop reading it and delete the events and the
  notes you wrote before calls. Your recordings stay." **Disconnect**.
- Needs reconnect: `warning` text "Google stopped our access." + **Reconnect**.
- Errors: "Couldn't connect your calendar. Try again." (consent cancelled or failed).

**Appearance:** follows system light/dark (UI-03); no in-app toggle in Phase 1.

---

## 16. Empty, loading, error, offline, dark

| Case | Design |
|---|---|
| Library empty | H2 "No meetings yet" · "Join a Google Meet call and press Start. Your notes will appear here." · **How recording works** |
| Loading lists | 3 skeleton rows (§6.17) |
| Loading detail | Skeleton title + 2 sections + rail card |
| Processing failed | Card "We couldn't write notes for this meeting." · **Try again** · transcript still available |
| Library offline | Top banner "You're offline. Showing meetings saved on this computer." Actions that need the server are disabled with a tooltip |
| API error (generic) | Inline banner "Something went wrong. Try again." with retry; never a blank screen |

**Dark appearance (UI-03):** paper `#141511`, paper-2 `#1a1b16`, surface `#1f201b`, ink
`#f2f1ea`, muted `#a5a59d`, hairline `#2e2f28`, stroke `#3a3b34`, control-line `#77776f`, accent
(`olive`) fills `#fb923c` with `#11120e` text, olive-tint `#3b2010`, olive-ink `#fed7aa`, glass
`rgba(31,32,27,.6)` with edge `rgba(255,255,255,.08)`.
**Appearance setting (Anirudh, 2026-11-06):** **Light is the default**; the user switches to Dark
in the web app's Settings → Appearance, or the side panel's "…" menu → Dark theme / Light theme.
The system theme is not followed. Stored per browser (`localStorage` `minutes.theme`), applied as
`<html data-theme>`; TODO(S4-12): also saved with the account settings. Verify every text pair ≥ 4.5:1 and control boundaries ≥ 3:1.
The Meet overlay always uses the light glass (Meet's UI is dark).

---

## 17. Screen → data → API → events map

| Screen / element | Data (PRD §13) | API (ARCHITECTURE §12) | Realtime / local |
|---|---|---|---|
| Onboarding sign-in | users, workspaces | `POST /v1/auth/google` | Tokens per ARCHITECTURE §13 |
| Onboarding preferences, consent ack | user_settings | `PATCH /v1/settings` | — |
| Meet prompt | — | — | Content script detector → service worker |
| Start recording | meetings, sessions | `POST /v1/sessions` (with `recordVideo` from the recording options) | Stream token → WSS `hello`/`ready` |
| Consent step | consent_logs | (written by gateway/API on `event`) | Content script `chatNotice` result |
| Live transcript | transcript_segments | — | WSS `transcript.interim`, `transcript.segment`, `speaker.update` |
| Lane health | — | — | Local AudioWorklet levels + WSS `health` |
| My notes / composer | notes | `PUT /v1/meetings/{id}/notes` (debounced 2 s) | IndexedDB `notes_drafts` |
| Pause / Resume / Stop | sessions | `POST /v1/sessions/{id}/end` on Stop | WSS `control` |
| Video status, "Uploading video — N%" | meetings.video | `POST /v1/sessions/{id}/video/fragments:sign` + signed PUT per fragment (ADR-0011 §3.3) | IndexedDB `video_buffer`; events `video.part_started` / `video.part_stopped` |
| Video player, click-to-seek | meetings.video | `GET /v1/meetings/{id}/video` (signed URL, `startMs`, `durationMs`) | — |
| Processing steps | meetings (status, processing_step) | SSE `GET /v1/meetings/{id}/events` (fallback: poll `GET /v1/meetings/{id}`) | — |
| Notification "Notes ready" | — | — | Service worker `notifications` |
| Home recent / Meetings list | meetings | `GET /v1/meetings?cursor=&template=&folder=` | — |
| Home Up next, notes before the call | calendar_events, calendar_event_notes | `GET /v1/calendar/upcoming` · `GET/PUT /v1/calendar/events/{id}/notes` | — |
| Settings Calendar | calendar_connections | `GET /v1/calendar` · `POST /v1/calendar/connect` · `DELETE /v1/calendar` | Google OAuth redirect `/calendar/callback` |
| Folder chips, new/rename/delete folder | folders | `GET/POST /v1/folders`, `PATCH/DELETE /v1/folders/{id}` | — |
| Move to folder, folder suggestion | meetings.folder_id, meetings.suggested_folder_id | `PATCH /v1/meetings/{id}` (`folderId`) · `POST /v1/meetings/{id}/folder-suggestion:dismiss` | — |
| Search | segments, notes, summary_items | `GET /v1/search?q=` | — |
| Meeting detail header, rename | meetings | `GET/PATCH /v1/meetings/{id}` | — |
| Notes tab | summaries, summary_items, citations | `GET /v1/meetings/{id}/summary` | — |
| Regenerate | summaries (versioned) | `POST /v1/meetings/{id}/summary:regenerate` | Poll/SSE for new version |
| Inline edit, owner/due pickers | summary_items | `PATCH /v1/summary-items/{id}` | — |
| Feedback | feedback | `POST /v1/feedback` | — |
| Transcript tab | transcript_segments, speaker_clusters | `GET /v1/meetings/{id}/segments` | — |
| Speaker rename | speaker_clusters, participants | `PATCH /v1/meetings/{id}/speakers/{clusterId}` | — |
| Citation play | audio_assets | `GET /v1/meetings/{id}/audio` (signed URL) | — |
| Consent log sheet | consent_logs | `GET /v1/meetings/{id}/consent-log` | — |
| Share / Download .md | summary payload | none (client-side) | Clipboard |
| Delete meeting + Undo | meetings.deleted_at, deletion_requests | `DELETE /v1/meetings/{id}` + `POST /v1/meetings/{id}:restore` | — |
| Action items page, to-dos | summary_items (action_item: status, completed_at) | `GET /v1/action-items?status=&owner=` + `PATCH /v1/summary-items/{id}` | — |
| Settings | user_settings | `GET/PATCH /v1/settings` | — |
| Vocabulary | glossary_terms | `GET/PUT /v1/glossary` | — |
| Export all | exports | `POST /v1/exports`, `GET /v1/exports/{id}` | Notification when ready |
| Delete account | deletion_requests | `POST /v1/account:delete` | — |
| Crash recovery | sessions | `POST /v1/sessions/{id}/recover` | IndexedDB `audio_buffer` |
| Sub-processor list | static config | — | — |

---

## 18. Front-end state model

```ts
// Shared session state (service worker → badge, content script, side panel)
type RecordingState =
  | 'idle' | 'starting' | 'consent' | 'recording' | 'paused'
  | 'reconnecting' | 'stopping' | 'processing' | 'ready' | 'too_short' | 'error';

interface SessionState {
  state: RecordingState;
  sessionId?: string; meetingId?: string; tabId?: number;
  startedAt?: number; elapsedMs: number; pausedIntervals: Array<[number, number]>;
  lanes: { me: LaneHealth; them: LaneHealth }; connection: 'good' | 'slow' | 'offline';
  processingStep?: 0 | 1 | 2 | 3;            // §8.7
  video: { on: boolean; source: 'tab' | 'screen'; quality: 'standard' | 'data_saver';
           autoDataSaver: boolean; uploadPct?: number };   // §8.5–§8.7, ADR-0011
  consent: { mode: 'one_click' | 'automatic' | 'off'; posted?: boolean; failed?: boolean };
  error?: { code: string; retryable: boolean };
}
type LaneHealth = { level: number; silentForMs: number; available: boolean };

// Library app
type Screen = 'home' | 'meetings' | 'detail' | 'actions' | 'settings';
type MeetingStatus = 'recording' | 'processing' | 'ready' | 'updated' | 'failed' | 'too_short';

interface LibraryUIState {
  screen: Screen; meetingId?: string;
  detailTab: 'notes' | 'transcript'; selectedCitation?: number;
  library: { query: string; template: 'All' | TemplateId };
  actionsFilter: 'open' | 'done' | 'all';
  overlays: { menu: null | 'regen' | 'more'; share: boolean; consentLog: boolean;
              dialog: null | 'deleteMeeting' | 'deleteAccount' | 'stopAndDelete' | 'secondTab' };
  share: { format: 'markdown' | 'plain'; includeTimes: boolean };
  rename: { active: boolean; draft: string };
  toast: null | { message: string; undo?: () => void };
  reduceTransparency: boolean; reduceMotion: boolean;
}
type TemplateId = 'general' | 'standup' | 'client_call' | 'interview' | 'one_on_one' | 'minutes';
```
- Server data (meetings, segments, summaries…) lives in a query cache keyed by workspace and ID; UI
  state above holds only view state.
- Live transcript and session state arrive over the session WebSocket via the offscreen document
  (ARCHITECTURE §4.2); the side panel never opens its own socket.
- Template labels in the UI: General · Standup · Client call · Interview · 1:1 · MoM (`client_call`
  = PRD "Client/Sales call"; `minutes` = "Minutes of meeting", added 2026-11-09, shown as "MoM" so
  it is not confused with the app's name).

---

## 19. Alignment changes and open design decisions

Differences between the handoff (spec + prototype) and the rest of the docs, and how this document
resolves them. Items marked **Needs update elsewhere** require a small change to the PRD or
architecture before implementation.

| # | Topic | Handoff | Resolution here | Needs update elsewhere |
|---|---|---|---|---|
| 1 | Contrast | Interim `#7a7a74` (4.3:1), checkbox `#a9a9a2` (2.4:1), switch-off track `#c9c8c1` (1.7:1), legend swatch `#9a9a93` | `muted` italic for interim; new `control-line #8a8a83` for control boundaries; legend uses `muted` | — |
| 2 | Action-item tracker in Phase 1 | Built (H4 is Phase 2 in FEATURES) | Keep as a lightweight Phase 1 page | ✅ Done: PRD FR-LIB-06, §7 scope, §13 `status`/`completed_at`/`due_phrase`; ARCHITECTURE §12.1 `GET /v1/action-items`, §9.3 status carry-over; FEATURES H4 |
| 3 | "Audio deleted" as a status | Status pill | Status pill = processing state only; audio availability is a separate meta label | — |
| 4 | Processing progress | Simulated timers | Steps mapped to pipeline jobs | ✅ Done: PRD FR-PROC-07, §13 `processing_step`; ARCHITECTURE §12.3 (SSE `GET /v1/meetings/{id}/events`, polling fallback), §9.3 |
| 5 | Delete with Undo | Client-side undo | Server grace period before deletion job | ✅ Done: PRD FR-SET-02 (10 s grace), §13 `deleted_at`, `execute_after`, `cancelled_at`; ARCHITECTURE §12.1 `:restore`, §16.6 |
| 6 | Vocabulary | Spec only | Settings → Vocabulary | ✅ Done: PRD FR-SET-07, §13 `glossary_terms`; ARCHITECTURE §12.1 `GET/PUT /v1/glossary` |
| 7 | Consent acknowledgement | Spec only | Onboarding §7.4 | ✅ Done: PRD FR-ONB-06, §13 `consent_acknowledged_at` (+ `consent_message`, `analytics_opt_out`) |
| 8 | Chrome notification | Mentioned | Kept ("Notes ready", export ready) | ✅ Done: PRD §18 `notifications` (+ `commands` note); ARCHITECTURE §4.7 |
| 9 | Speaker ring on Meet tiles | Drawn on tiles | Not in production; active speaker shown in panel only | — |
| 10 | Opening the side panel from the Meet prompt | Assumed | Must be verified (user-gesture rules) | ✅ Done: ARCHITECTURE §26.2 questions 7 (side panel gesture) and 8 (glass performance in Meet) |
| 11 | Interim script flip | Not covered | Client-side transliteration of interim text | — |
| 12 | Consent Off confirmation | Prototype toggles off directly | Off requires confirmation; three modes (FR-CON-01) | — |
| 13 | Meet overlay isolation | Not covered | Shadow DOM, movable pill, no overlap with Meet controls | — |
| 14 | Fonts in the extension | Google Fonts | Bundle font files in the extension | — |
| 15 | Hinglish marker aliases | Open | Still open (e.g. "faisla:", "kaam:", "sawaal:") | Tracked as PRD decision D-11 |
| 16 | "Live side panel" sidebar item | Preview page | Tutorial only; production shows "Recording · mm:ss" while recording | — |
| 17 | Toast placement in side panel | Library only | Separate placement (§6.7) | — |
| 18 | Export-all | Immediate JSON download | Async export job with notification (FR-SET-04) | — |
| 19 | Video recording | Not in the prototype (was Phase 3) | Phase 1 per ADR-0011: recording options (§8.5), video status and upload (§8.6–§8.7), player and click-to-seek (§6.19, §12.5–§12.6), settings (§15.1, §15.3). Retention label renamed "Recording retention (audio and video)"; audio label → "Recording {n} days left" | ✅ Done: PRD FR-CAP-12..15, §3.3 non-goals, §18 `unlimitedStorage`; FEATURES K1 |
| 20 | Consent text when video is off | — | Audio-only variant of the default message (§8.5) when video is off and the text is unedited | ✅ Done 2026-11-01: `CONSENT_MESSAGE_AUDIO_ONLY` in `shared/contracts` next to `DEFAULT_USER_SETTINGS.consentMessage` |

---

## 20. Accessibility (WCAG 2.2 AA — UI-04, UI-05)

- **Contrast:** text ≥ 4.5:1 (ink on white ≈ 18.9:1; muted on white ≈ 5.4:1, on paper ≈ 4.9:1;
  white on olive ≈ 6.1:1). Control boundaries and meaningful icons ≥ 3:1 (`control-line`).
- **Targets:** ≥ 44 px for primary controls; ≥ 32 px for compact chips; citation chips get a 24×24
  hit area.
- **Keyboard:** all controls reachable in a logical order; visible focus; `Esc` closes overlays; Enter
  adds a note / saves rename; arrow keys in menus and segmented controls.
- **Shortcuts** (via the `commands` API, user-changeable in Chrome): `Alt+Shift+R` start/stop,
  `Alt+Shift+P` pause/resume. Shown in Settings → Recording.
- **Screen readers:** switches `role="switch"`; segmented controls `radiogroup`; tag chips
  `aria-pressed`; toasts `role="status"`; dialogs labelled with focus trap and focus return; icon
  buttons labelled; live transcript region `aria-live="polite"` announcing **final** lines only
  (not interim) and rate-limited; recording state changes announced once.
- **Motion and transparency:** honour `prefers-reduced-motion` and `prefers-reduced-transparency`.
- **Language:** set `lang` on content (`en`, `hi`, or `hi-Latn` for Roman Hinglish) so screen readers
  pronounce text sensibly.
- **Scripts:** Devanagari and mixed-script lines render without clipping (UI-06).
- **Video player:** labelled controls, keyboard operable (§6.19), no autoplay. The transcript next to
  the player is the text alternative for the recording.

---

## 21. Copy deck and localization

Sentence case everywhere. All strings in an i18n resource file from day one; Hinglish UI copy is P2
(UI-08). The product name comes from one constant.

| Context | Strings |
|---|---|
| Meet prompt | "Take notes for this call?" · "Nothing joins the call. To start, press {shortcut} or click the Zeno (Z) icon in Chrome's toolbar, then Start." · Not now |
| Ask tab | "Ask about this recording. Answers come only from what was said in it. Only you can see your questions." · "Ask a question about this meeting" · Ask · "Reading the recording…" · "I can only answer questions about this recording." · "This recording doesn't say." · "{used} of 30 questions this hour" · "You've reached the question limit. Try again in an hour." · "Answers aren't available right now. Try again later." · "This recording has no transcript yet." · "Couldn't answer that. Try again." · "For example: What did we decide about pricing?" · "From the meeting details" |
| Meet prompt reminder | "Audio and the Meet tab's video will be recorded." · "Audio will be recorded." |
| Panel ready | "Ready when you are" · "Your mic and the Meet tab are recorded as two separate lanes, so you're always labelled correctly." · Start taking notes |
| Recording options | Record video · "Records what the Meet tab shows — the video grid and anything people present." · Video quality · Standard · Data saver · "Data saver uses less upload — good for slow or mobile connections." · What to record · Meet tab · Whole screen (P1) · "Video is off because recordings are deleted as soon as your notes are ready. Video is only kept for replay." · Change in Settings |
| Consent | "Let everyone know?" · "We'll post this in Meet chat. You can edit it first." · Post and start · Skip · "You're responsible for getting consent where the law requires it." |
| Consent default | "Hi all — I'm using Zeno to record this call (audio and screen) and take notes. Batayein agar aap comfortable nahi hain." · video off: "Hi all — I'm using Zeno to record this call (audio) and take notes. Batayein agar aap comfortable nahi hain." |
| Recording | "Taking notes" · "Paused — nothing is being recorded" · "Listening… the transcript appears as people speak." · "Type a note and press Enter" · "Couldn't pause. Try again." · "Couldn't resume. Try again." |
| Video | "Recording screen" · "Recording your whole screen" · "Video off" · "Data saver (slow connection)" · "Uploading video — {N}%" · "You can close this panel. Keep Chrome open until it finishes." · "Preparing video…" · "Video is still uploading from the computer that recorded it" · "Video couldn't be saved. Audio and notes are fine." · "Screen recording stopped. Audio is still being recorded." |
| Processing / ready | "Writing your notes…" · "Finishing the transcript" · "Finding decisions and to-dos" · "Linking every point to what was said" · "Your notes are ready" · Open notes |
| Legend | "You wrote this" · "Added from the conversation" · "Click to see who said it" |
| Citation | "Where this came from · {time}" · "Play from {time}" · "Show in transcript" · "Audio and video available for {n} more days" · "Audio available for {n} more days" · "Audio was deleted after notes were written." · "Recording was deleted after {n} days." · "Video is on its way." |
| Unverified | "Not found in the transcript" |
| Share | "Share notes" · "Nothing is sent automatically. Copy it and paste into Slack, WhatsApp or email." · Include times · Download file · Copy |
| Privacy card | "Private by default" · "No bot joins your calls. Audio and video are deleted after 7 days." (follows setting) |
| Toasts | "Switched to data saver to keep audio smooth." · "Marked done" · "Meeting deleted" · "Renamed" · "Rewritten as {T} notes" · "Keep or go back to the new version first." · "These notes changed. Showing the latest version." · "Copied as Markdown" / "Copied as plain text" · "Downloaded" · "Posted in Meet chat" · "Paused — nothing is being recorded" · "Recording resumed" · "Notes ready: {title}" · "Back online — catching up" |
| Destructive | "Delete this meeting?" · "Delete your account?" · "Stop and delete?" (bodies in §9, §13, §15) |

---

## 22. Phase 2 and Phase 3 surfaces

Same shell and components; add sidebar items only when a feature ships.

| Feature | UI |
|---|---|
| B2 Calendar sync | **Built 2026-11-18 (ADR-0013):** Settings §15.7 "Google Calendar · Connect" (separate consent); Home "Up next" §10.1 with notes before the call |
| B3 Recording rules | Settings → Recording → Rules builder (when → Prompt / Auto-start); auto-start only for meetings you own with consent note on |
| B4 Pre-meeting brief | Side panel "Before you start" card; every line cites a past meeting |
| C5 File upload | Meetings → "Upload recording" sheet (drop zone, participant names, language); status "Transcribing…" |
| C6 Desktop app | Same panel UI in an always-on-top window; menu-bar/tray icon with state |
| C7 Cloud bot | Per-meeting "Send a notetaker instead" (opt-in, clearly branded) |
| E3 Highlights | ★ in composer + shortcut → IMPORTANT note |
| E4 Live Q&A | Panel tab "Ask" with cited answers; "Catch me up" chip |
| F8 Follow-up draft | Share sheet tab "Draft a follow-up"; "Open in Gmail" — never auto-send |
| F9 Chapters | Clickable timeline above the transcript |
| G2 Share links | Share sheet tab "Link": Summary only / + transcript · Specific people / Anyone with link · expiry · revoke |
| H3 Cross-meeting chat | Sidebar "Ask" — answers cite meetings and segments; "Not found" when unsure |
| I1 Slack / Notion / Docs | Share sheet destinations; Settings → Connected apps |
| I2 MCP server | Settings → Developer → "Connect AI assistants" (clients list, revoke) |
| I3–I5 API, CRM, automations | Settings → Integrations; Automations list with run log; "Review before push" diff |
| J1–J2 Analytics | Detail tab "Insights" (talk share by speaking time, questions — no emotion scores); Trackers page |
| K2 Clips (Phase 3) | Select a range in the video player (§12.5) → "Make clip"; adaptive streaming (HLS) arrives with clips. K1 video recording and the player are **Phase 1** (ADR-0011, §8.5–§8.7, §12.5) |
| M Teams & admin | Workspace switcher; admin pages: members, roles, policies, audit log, SSO |
| N Plans & billing | Settings → Plan & usage (hours used bar, INR pricing, UPI) |

---

## 23. Feature coverage map

| Feature (FEATURES.md) | Status in prototype | Section |
|---|---|---|
| A1 Sign-in | SPEC | §7.1 |
| A3 Onboarding | Setup card built; onboarding SPEC | §7, §10 |
| A4 Settings | Built (+ SPEC groups) | §15 |
| B1 Meeting detection prompt | Built | §8.2 |
| C1 Two-lane capture (health) | SPEC | §8.6 |
| C2 Recording controls & indicator | Built | §8.1–§8.6 |
| C3 Consent notice / log / stop-and-delete | Notice built; log and stop-and-delete SPEC | §8.5, §9, §13.4 |
| C4 Resilience | SPEC | §9 |
| D1 Live transcript | Built (interim simulated) | §8.6 |
| D2 Improved transcript notice | SPEC | §12.3 |
| D3 Multilingual / Roman display | Settings built; script handling SPEC | §8.6, §15.2 |
| D4 Vocabulary | SPEC | §15.5 |
| D5 Speaker rename | SPEC | §12.5 |
| D6 Transcript viewer, search | Viewer built; search SPEC | §12.5 |
| E1 / E2 Live panel, notepad anchors | Built | §8.6 |
| F1 / F2 Summary, anchored notes | Built | §12.4 |
| F3 Decisions, action items, open questions | Action items built; others SPEC | §12.4, §12.6 |
| F4 Citations | Card built; hover popover + unverified SPEC | §12.6, §6.14 |
| F5 Templates | Built | §12.2 |
| F6 Edit, regenerate, feedback | Regenerate built; version banner, edit, feedback SPEC | §12.2, §12.4 |
| F7 Output language | Built | §15.2 |
| F10 Audio playback | Built (simulated) | §12.6 |
| G1 Copy and export | Built | §13 |
| H1 / H2 Library and search | Built | §11 |
| H4 Action-item tracker | Built (pulled forward) | §14 |
| K1 Video recording, storage, playback | SPEC (not in the prototype) | §6.19, §8.5–§8.7, §9, §12.5–§12.6, §15.1, §15.3 |
| L1–L3 Retention, deletion, export, sub-processors | Built (retention label updated for video: SPEC) | §15.3 |
| O1 Notifications | Toast built; Chrome notification SPEC | §6.7, §8.7 |
| Phase 2/3 features | SPEC (light) | §22 |

**Product build status (Stage 4 code complete, 2026-11-09, Anirudh).** The table above describes the
prototype. In the product (web app, side panel, Meet overlay, onboarding) every Phase 1 row is built
against the real API, including the SPEC items: onboarding, consent step and chat notice, consent
log, Stop and delete, lane health, §9 failure states (Choose microphone, 4-hour limit, second tab,
"stopped at {mm:ss}"), speaker rename, transcript search, hover popover and unverified chip, inline
edit and per-item feedback, audio playback without video, video player and states, data saver,
Chrome "Notes ready" notification, Settings on the API. Not built: crash recovery banner (§9),
**Get help** (no help page specified), "Video is still uploading — {N}%" on the web (the server does
not know N), interim Roman transliteration (Hindi shows as the STT provider returns it, decision
2026-11-06). [Verify] in real Chrome/Meet: overlay layouts, Meet chat posting, notifications.

---

## 24. Design QA checklist

Run for every screen before merging UI work.

- [ ] Matches tokens (§5) — no ad-hoc colours, radii, or font sizes.
- [ ] User text vs AI text is distinguishable everywhere AI content appears (UI-01).
- [ ] Every AI claim has a citation chip or an unverified chip.
- [ ] Recording state visible in colour **and** text on every surface (UI-02).
- [ ] Empty, loading, error, and offline states implemented (UI-07).
- [ ] Keyboard-only walkthrough passes; focus visible; `Esc` behaviour correct.
- [ ] Screen reader labels on all icon buttons, switches, chips, dialogs.
- [ ] Contrast checked (text 4.5:1, controls 3:1) in light and dark.
- [ ] Reduced motion and reduced transparency honoured.
- [ ] Devanagari and Hinglish strings render without clipping (UI-06).
- [ ] Side panel works from 320 to 480 px wide; library from 1100 px (and icon-rail below).
- [ ] Meet overlay: Shadow DOM, never covers Meet controls, draggable pill, no layout shift in Meet.
- [ ] No transcript text, names, or titles in analytics events or logs (PRD §19.6).
- [ ] All strings come from the i18n file; product name from the constant.
- [ ] Requirement IDs referenced in the PR description.
