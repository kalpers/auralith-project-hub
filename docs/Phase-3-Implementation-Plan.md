# Phase 3: App Shell and Look and Feel Implementation Plan

**Status: approved by the owner as recommended, 2026-12-02 (C1, C2 and D1 to D20).**

## Purpose

Give the product its look before the main screens are built, so they are built once (Roadmap, "Why this order"). This phase delivers the theme tokens, light and dark modes, the shared components, the signed-in shell (top bar, person menu, a sidebar frame) and accessibility checks, and moves Phase 2's ten plain screens onto them (Phase 2 C3). It adds no product features.

## Starting state, checked 2026-12-02

- Phase 2 is accepted and committed (`afc2af6`, CI passed). Uncommitted: the Phase 2 report's status lines.
- Styling is Tailwind CSS 4 with no theme, no tokens and no dark mode. The ten screens use bare layout classes (`border p-2`, `underline`) and the plain `Page` and `Section` from `components/fields.tsx`.
- Screens: `/` (start), `/account`, `/admin/users`, `/admin/users/[userId]`, `/admin/settings`, `/sign-in`, `/two-step-setup`, `/invitation`, `/reset`, `/reset/complete`.
- No icon set, no person menu, no skip link, no date formatter, no automated accessibility checks.
- The Knowledge Hub built the same layer in its Phase 16 (accepted 2026-11-29): tokens as `light-dark()` CSS variables with Tailwind's own palette switched off, a per-person appearance choice rendered on the server, shared components, `lucide-react` icons, and axe checks on every screen in both modes.

## Conflicts needing a decision

| ID | Conflict | Recommendation | Reason |
|---|---|---|---|
| C1 | The product is "Jira-like" (Project Decisions), but the design must be original, with no Atlassian branding, icons, colors or copy (`README.md` 1, `CLAUDE.md`). | **Follow only the common structure of work trackers: a top bar, a collapsible left sidebar, a primary action button, a person menu. Everything visible is ours: the name mark, a palette clearly away from Atlassian blue (D3), an open icon set (D5) and our own wording.** No Atlassian product names, icon shapes or phrases. | Layout conventions shared by many tools are no one's brand; the visible identity stays original. Same approach the Knowledge Hub took (its C1). |
| C2 | The roadmap doesn't mark Phase 3 "port", but the reuse decision (Project Decisions) prefers copying proven Knowledge Hub code. | **Port the Knowledge Hub's generic look-and-feel pieces** (token system, components, appearance choice, contrast and axe tests) **with this product's own palette, name mark and wording.** Leave out everything specific to pages and spaces. | The two products are a family; shared shapes and behaviour help people who use both, and the code is proven, including its accessibility fixes. A distinct accent and name mark keep them apart. |

## Decisions for the owner

### Identity and theme

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D1 | How are colors defined? | **Semantic CSS variables in `globals.css`, each `light-dark(light, dark)`, the same names as the Knowledge Hub's** (surfaces, text, lines, accent, focus, success, warning, danger, info). Tailwind's own palette is switched off, so screens can use only the tokens. | One place to change the look; dark mode is a token swap. Raw colors become impossible, not just discouraged. |
| D2 | Light and dark modes? | **Per person: Same as device (default), Light or Dark, stored on the account.** The server writes it on `<html data-theme>`; no script runs before the page draws. Signed-out screens follow the device. | Follows the person between browsers, with no flash and nothing a strict Content Security Policy (Phase 20) must allow. |
| D3 | Palette? | **The Knowledge Hub's warm neutral grays with a different accent: deep copper (about `#9a4a1f` in light, a lighter copper in dark).** Shown to you as sample screens in both modes before the ten screens are rebuilt; you can pick another accent then. | Clearly not Atlassian blue, and tells the two products apart when both are open. Copper reaches 4.5:1 on light surfaces. The sample makes a change cheap. |
| D4 | Fonts? | **System font stacks; nothing downloaded.** | Free, fast, covers every script. |
| D5 | Icons? | **`lucide-react` (ISC), imported per icon.** An icon is decorative beside text, or an icon button with an accessible name. | Free and original. Work item type and priority icons are chosen in Phases 5 and later, from the same set. |
| D6 | Name mark? | **"Auralith Project Hub" with an original glyph (a simple stacked-cards outline as one SVG)**, in the top bar, on the sign-in screens and as the tab icon. | An identity with nothing borrowed, related to the Knowledge Hub's mark in style. |

### Layout

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D7 | Top bar? | **Name mark (to Home) and a person menu (my account, appearance, Administration if allowed, sign out). Later phases add Projects, search, Create and notifications as they arrive.** | Only what exists now (`CLAUDE.md`: nothing from later phases). The bar is built to take more. |
| D8 | Sidebar? | **A sidebar frame (collapsible on desktop, remembered in a cookie; a drawer below 1024 px), used now only by the administration screens: Users and Organization settings.** The project sidebar comes with projects (Phase 4 and 5). | Admin screens are the only group of related screens today. The frame is then proven before projects use it. |
| D9 | Home? | **"Welcome, name", security notices as before, and nothing else until Phase 17's "Your work".** | Phase 2's links to account and admin move into the person menu and sidebar. |
| D10 | Shared components? | **Port the Knowledge Hub's generic ones: buttons (primary, secondary, danger, chosen from the button's words in `ActionForm` unless a screen says otherwise), fields, select, checkbox, submit button, action form, menu (disclosure pattern), avatar with initials, notice, empty state, sortable table, item list, dates, logo, top bar, sidebar frame, signed-in page.** Sign-in, invitation, reset and two-step screens get a centered card with the name mark. | Every later screen uses these, so they come first. Proven in the Knowledge Hub, including its fixes (constants out of client files, unstyled buttons, accessible names). |
| D11 | Dates? | **One formatter: "2 Dec 2026", and "2 Dec 2026, 14:05 UTC" where a time shows, in `<time datetime>`.** Still UTC. | Readable and unambiguous across countries. Per-person time zones aren't an approved feature. |
| D12 | Phones? | **Screens reflow from 320 px; the sidebar becomes a drawer; tables scroll sideways.** Board-specific phone behaviour (4.8) is Phase 7's. | Account and admin screens must work on a phone now. |

### Accessibility and tests

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D13 | Target? | **WCAG 2.2 AA in both modes**: contrast (4.5:1 text, 3:1 large text and controls), a visible focus ring, a skip link, landmarks, one `h1` per screen, labeled fields and icon buttons, keyboard use of menus and the drawer (Escape closes, focus returns), 24 px targets, reduced motion respected, reflow at 320 px and 200% zoom. | The common standard; the Knowledge Hub meets it. |
| D14 | How is it tested? | **axe (WCAG 2.2 A and AA rules) on every screen in light and dark mode, failing on any violation; a test that fails when a screen is added without joining the list; keyboard tests for the menu, drawer and skip link; a phone-sized run; and a unit test that checks every token's text and background pairs for contrast in both modes.** | Automated checks catch most regressions; contrast is checked as a rule. |
| D15 | Existing browser tests? | **Keep their accessible names; where a link moves into the person menu, open it first.** None removed or weakened. | Layout changes mustn't lose coverage. |
| D16 | Screenshots? | **None committed; screenshots of each screen in both modes go with the completion report**, and the D3 sample goes to you before the rebuild. | Fonts render differently on Windows and the Linux CI. |

### General

| ID | Question | Recommendation | Reason |
|---|---|---|---|
| D17 | Tables? | **`users.appearance`: `system`, `light` or `dark`, default `system`, with a check constraint.** Changed only by the person, not audited, no version bump. One generated migration. | Smallest change that follows the person. A display choice isn't a security event, and bumping the version would conflict with an admin's edit of the account. |
| D18 | Permissions? | **`setMyAppearance` is an own-account operation, allowed during two-step setup; `getMyAppearance` reads only the caller's own choice and returns "Same as device" for anyone else.** Both join the permission matrix. | New read and write paths join the matrix, as the rules require. |
| D19 | Packages? | **`lucide-react` 1.86.0 (ISC, no dependencies); for tests, `@axe-core/playwright` 4.14.1 (MPL-2.0), whose `axe-core` 4.14.1 is already installed through ESLint.** | Licenses read from npm today; both compatible with AGPL-3.0. The Knowledge Hub uses `lucide-react` 1.84.0. |
| D20 | Form autofill? | **Bring in the Knowledge Hub's later `autoComplete="off"` on account forms** (left for this phase in Phase 2). | It came with the restyled components. |

## What is ported from the Knowledge Hub

| Copied and renamed | Changed | Left out |
|---|---|---|
| The token system and base styles in `globals.css`, `fields`, `submit-button`, `action-form`, `menu` and `menu-styles`, `avatar`, `dates`, `logo`, `app-bar`, `sidebar-frame` and `sidebar-state`, `signed-in-page`, `appearance-choice`, `sortable-table`, `item-list`, `infrastructure/color/contrast`, the appearance functions in the accounts module, the theme token and look-and-feel tests | Accent color, name mark and glyph, top bar contents, sidebar used by admin screens, wording | Everything for pages and spaces: `content.css`, the page tree, space sidebar, editor, comments, files, diagrams, quick find, notifications bell, PDF and print styles |

## Tables

`users.appearance` (D17). One generated migration.

## Out of scope

Projects, the project sidebar, search, Create, notifications, the boards' look (Phase 7), work item type and priority icons, organization branding, per-person time zones, email design, security headers (Phase 20), right-to-left layout.

## Tests

- **Unit:** token contrast in both modes, date formatting, appearance values, button kinds chosen from words.
- **Integration:** appearance set only for oneself; the permission matrix with the two new operations; unchanged results for everything else.
- **Browser:** axe on all ten screens in both modes; the screen list check; appearance kept after signing in elsewhere; keyboard use of the person menu, sidebar drawer and skip link; a phone-sized run through account and admin screens; every Phase 2 test passing on the new layout.

## Validation checklist

- [ ] `npm ci`, lint, typecheck, build, `npm audit --omit=dev`, and licenses of new packages
- [ ] Unit and integration tests, in PowerShell
- [ ] Browser tests with `next dev` and against the production build
- [ ] `db:generate` reports no changes; the migration reviewed
- [ ] axe finds no violations on any screen in either mode
- [ ] Rules broken on purpose are caught (a low-contrast token, an unlabeled icon button, a raw color class)
- [ ] No Atlassian names, icons or copy (searched)
- [ ] You approved the D3 sample before the screens were rebuilt
- [ ] CI passes after the owner pushes, otherwise reported as not run

## Required Phase Completion Report

`docs/Phase-3-Completion-Report.md`, with the same sections as before, and screenshots of each screen in both modes (D16).
