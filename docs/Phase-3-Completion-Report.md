# Phase 3 Completion Report

**Status: accepted by the owner, 2026-12-02. Committed and pushed (`91c7407`); CI passed.**

## Summary

The product now has its look: theme tokens with light and dark modes, a per-person appearance choice, shared components, a top bar with a person menu, an administration sidebar that becomes a drawer on phones, and automated accessibility checks. Phase 2's ten screens are rebuilt on them. No product features were added.

C1, C2 and D1 to D20 were built as approved. The owner approved the D3 sample (deep copper) on 2026-12-02 before the screens were rebuilt. Differences decided while building are listed under Architectural decisions.

The code is the Knowledge Hub's Phase 16 look-and-feel layer, renamed, with this product's accent, name mark, top bar contents and wording. Everything for pages and spaces was left out.

## Environment

Windows 11, Node 26.13.0, PostgreSQL 17 (`postgres:17-alpine`), Chromium from Playwright 1.65.1. Added `lucide-react` 1.86.0 (ISC, no dependencies) and, for tests, `@axe-core/playwright` 4.14.1 (MPL-2.0), whose `axe-core` 4.14.1 was already installed through ESLint. Licenses read from the installed packages.

## Policies

- Screens use only the theme tokens. Tailwind's own palette is switched off, and a unit test refuses palette classes, arbitrary colors and inline color styles in any `.tsx` file.
- The mode is written on `<html data-theme>` by the server; CSS follows the device for "Same as device". No script runs before the page draws.
- `getMyAppearance` returns the stored choice only for an active account with a live session matching the actor; everyone else, including signed-out screens, gets "Same as device". It never throws, because every screen asks.
- `setMyAppearance` is an own-account command, allowed during two-step setup, not audited and without a version bump (D17, D18).

## Architectural decisions

As approved in `docs/Phase-3-Implementation-Plan.md`. Details decided while building:

- **D3 palette.** Light: accent `#9a4a1f` (6.2:1 on white), hover `#7a3915`, link and focus `#9a4a1f`. Dark: accent `#e0956a` (7.4:1 on the dark canvas), hover and focus `#eeb08a`, link `#e8a37a`, text on accent `#1f0f06`. Neutrals and state colors are the Knowledge Hub's. The copper's closeness in hue to the warning color was pointed out with the sample, and you approved it as shown.
- **Name mark (D6).** Three stacked card outlines on a copper square, drawn once in `src/components/logo.tsx` and as `src/app/icon.svg` for the tab. The icon is a static file served without sign-in, like the Knowledge Hub's; it holds no data.
- **Home link name.** The axe phone run found that the top bar's home link was labeled "Auralith Project Hub home" while a phone shows the short name "Auralith Projects" (WCAG 2.5.3, label in name). The link is now named by its visible text plus a hidden " home". The Knowledge Hub's top bar has the same label and may have the same problem at phone width; I didn't change that repository.
- **Sidebar (D8).** Only administration screens (Users, a user, Organization settings) have it, showing the links the person's permissions allow. Its hidden state is kept in the `auralith_projects.sidebar` cookie.
- **Button kinds (D10)** are chosen from the button's words in `src/components/button-kinds.ts`: removing or ending something (Deactivate, Anonymize, Remove…, Turn off…, Make a password reset, Sign out everywhere else) looks dangerous; small chores (Dismiss, End session, Unlock, Send me a test email, Make new recovery codes) look secondary; the rest are primary.
- **Submit buttons** stay disabled until the page has hydrated, as in the Knowledge Hub. Before that a form would post natively, without an origin under `no-referrer`, and the server refuses it.
- **Two-step setup** keeps the centered card, with sign-out below the forms, as in the Knowledge Hub. The setup QR code sits on a white panel in both modes so authenticator apps can read it.
- **User status** shows as badges (status, admin, locked) on the users list and user screen.
- **Page titles.** Every screen sets its tab title ("My account · Auralith Project Hub").
- **Left out from the plan's port list:** `item-list`, which in the Knowledge Hub lists favorite and recent pages. The generic `List` and `Empty` in `fields.tsx` cover lists until something needs more. The Knowledge Hub's request keys in `ActionForm` were not brought in either; this product's actions don't take them.
- **Browser tests run one file at a time** (`workers: 1`, as in the Knowledge Hub). The accounts tests turn on required two-step sign-in, which would break the look-and-feel tests if both files ran at once. The look-and-feel file makes its own accounts with `tests/helpers/look-accounts.ts` (test database only) and turns the requirement off first.

## Migrations

| Migration | Contents |
|---|---|
| `0003_appearance` | `users.appearance` (`text`, default `system`, not null) and `users_appearance_check` (`system`, `light`, `dark`). Generated. |

Reviewed and applied to the development database, where the existing account got `system`. `db:generate` reports no changes. The runtime role's grants are table-level, so nothing changed there.

**Note:** before I applied it, running the app against the development database failed on every screen with "Failed query: select "users"."appearance"…", because the root layout reads the appearance and the column didn't exist yet. After pulling a phase with a migration, run `npm run db:migrate` before `npm run dev`; `README.md` 11 already lists it.

## Validation results

| Check | Result |
|---|---|
| `npm ci` from the lock file | Passed (426 packages) |
| `npm run lint` | Passed, no warnings |
| `npm run typecheck` | Passed |
| `npm run build` | Passed, no warnings |
| `npm audit --omit=dev` | 0 vulnerabilities. The full audit still shows only DEV-001's 4 moderate findings (`esbuild`, `@esbuild-kit/core-utils`, `@esbuild-kit/esm-loader`, `drizzle-kit`) |
| Licenses of new packages | `lucide-react` ISC; `@axe-core/playwright` and `axe-core` MPL-2.0. Both compatible with AGPL-3.0 |
| `npm run test:unit` | 252 passed (17 files) |
| `npm run test:integration`, as the runtime role | 359 passed (11 files), after `npm ci` |
| `npm run test:e2e` against `next dev` | 17 passed |
| `npm run test:e2e` with `CI=1` against the production build | 17 passed |
| `db:generate` | No changes; migration reviewed |
| axe, WCAG 2.2 A and AA, every screen in light and dark mode | No violations, including the open person menu, every signed-in screen at 320 px and the open drawer |
| Token contrast, both modes | Every text pair at least 4.5:1, controls and focus rings at least 3:1 |
| Rules broken on purpose | A low-contrast `--color-muted` failed 4 contrast tests; a `text-red-500` class in `logo.tsx` failed the raw-color test; both were reverted and the tests passed again. An icon button without a name, added to a live page, is reported by axe as `button-name` in a permanent browser test |
| Atlassian names, icons, colors or copy | Searched outside `docs/` for Atlassian product names and Atlassian blues: none in the product. A sample blue I had used in the raw-color test was replaced with a neutral value |
| Permission matrix | 27 protected commands and queries for 8 kinds of actor, now including `setMyAppearance`. `getMyAppearance` has its own check: with every account set to dark, only the three signed-in actors read "dark"; anonymous, invited, deactivated, ended-session and another user's session read "system". It fails if an operation is exported without an entry |
| CI | Passed on `91c7407`, as reported by the owner, 2026-12-02 |

Tests ran in PowerShell. During development I ran the browser tests once from Git Bash; every result above comes from PowerShell.

## Tests executed

- **Unit:** contrast of every token pair in both modes, and a broken token caught; raw colors refused in every `.tsx` file, with each pattern caught; button kinds chosen from words; dates ("2 Dec 2026", "2 Dec 2026, 14:05 UTC", UTC, nothing for nothing); initials from any script; table sorting (numbers by value, text by language rules, empty cells last).
- **Integration:** appearance saved for oneself only, followed to another session, not audited, no version bump, and an admin's edit with the earlier version still goes through; values other than the three refused; the database constraint; the permission matrix with both new operations; every earlier test unchanged.
- **Browser:** the screen-list check (fails if a screen is added without joining the accessibility check); axe on all ten screens and the person menu in both modes; axe catching an unnamed icon button; the skip link moving focus to the main content; the person menu opened, tabbed into and closed with Escape, with focus returning; the appearance choice kept after reload and in another browser signed in as the same person, but not for someone else or signed-out screens; switching back on the account screen; the sidebar hidden and shown, remembered after reload, with the current screen marked; at 320 px, six signed-in screens and three signed-out screens with nothing wider than the screen and no axe violations, the drawer opened, closed with Escape (focus returns) and closed after following a link. All Phase 2 browser tests pass on the new layout: links that moved into the person menu are opened from it, the non-admin check now opens the menu and finds neither admin link, and "Signed in as…" checks became the "Welcome, name" heading.

## Screenshots

Each screen in both modes, the open person menu in both modes, and three phone views (users list, open drawer, sign-in) were saved by the browser test, as D16 asks. They aren't committed. To make them again:

```text
$env:SCREENSHOT_DIR = "<folder>"; npm run test:e2e
```

## Not tested

- 200% browser zoom, checked only through the 320 px reflow run, which WCAG treats as the same requirement for a 1280 px window.
- Screen readers by hand (NVDA, VoiceOver). Names, roles and landmarks are checked by axe and the keyboard tests.
- Windows high-contrast mode.
- Light and dark rendering in Firefox and Safari; the browser tests use Chromium.

## Files changed

New: `src/components/` (`admin-sidebar`, `app-bar`, `appearance-choice`, `avatar`, `button-kinds` and its test, `compare-cells` and its test, `dates` and its test, `initials` and its test, `logo`, `menu`, `menu-styles`, `nav-items`, `sidebar-frame`, `sidebar-state`, `signed-in-page`, `sortable-table`, `submit-button`, `user-status`), `src/app/icon.svg`, `src/app/theme.test.ts`, `src/app/raw-colors.test.ts`, `src/http/appearance.ts`, `src/infrastructure/color/contrast.ts`, `drizzle/migrations/0003_appearance.sql` and its snapshot, `tests/e2e/look-and-feel.spec.ts`, `tests/helpers/look-accounts.ts`, `tests/helpers/theme-tokens.ts`, this report.

Changed: the ten screens in `src/app/`, `src/app/layout.tsx`, `src/app/globals.css`, `src/app/account/actions.ts` (`setAppearanceAction`), `src/components/` (`action-form`, `delivery-choice`, `fields`, `link-password-form`, `sign-in-form`, `sign-out-button`), `src/db/schema/users.ts`, `src/modules/auth/account.ts`, `src/config/tooling-env.ts` (`screenshotFolder`), `playwright.config.ts` (`workers: 1`), the migration journal, `package.json` and the lock file, `tests/e2e/accounts.spec.ts`, three integration test files, and the Phase 3 plan's status line.

## Risks

- No new accepted risks. ADMIN-001 and DEV-001 are unchanged.
- The tab icon `/icon.svg` is served without sign-in. It is a static picture of the name mark and holds no data.
- Browser tests now run one file at a time, so the suite gets slower as phases add files.

## Remaining issues

- Later phases add projects, search, Create and notifications to the top bar (D7), the project sidebar (Phase 4 and 5), and work item type and priority icons from the same icon set.
- From earlier phases: the owner role is a PostgreSQL superuser; `db:migrate` and `admin:create` use development dependencies (Phase 22); integration tests leave `auralith_projects_seed_test`; confirm the GitHub repository is private; `CLAUDE.md`'s "Commands" section still says commands are "planned".

## Next-phase readiness

Ready to plan Phase 4 (SBUs, groups, projects, project roles and the permission engine) after owner review. Its screens should use `signed-in-page` and the shared components, join the screen list in `look-and-feel.spec.ts`, and add a project sidebar through `SidebarFrame`.
