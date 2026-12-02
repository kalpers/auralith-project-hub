# Accepted Technical Risks

Each entry needs owner approval and records an ID, scope, decision, controls and review triggers.

Risks accepted in Auralith Knowledge Hub don't carry over. Where ported code brings one (such as its ADMIN-001, impersonation by an organization admin), the phase plan raises it again for a decision here.

## DEV-001: Moderate findings in development tools

| | |
|---|---|
| Scope | Phase 0 and 1. `npm audit` reports 4 moderate findings, all from the old `esbuild` that `drizzle-kit` bundles through `@esbuild-kit/esm-loader` and `@esbuild-kit/core-utils` (GHSA-67mh-4wv8-2f99: a website can send requests to esbuild's development server and read the responses). |
| Decision | Accepted by the owner, 2026-12-02 (Phase 1 plan, carried over from Phase 0). |
| Controls | Development dependency only: not in the build or the running app, and `npm audit --omit=dev` reports 0. The project never starts esbuild's development server; `drizzle-kit` uses esbuild only to read the schema files. No `npm audit fix --force`, which would install an old, incompatible `drizzle-kit`. |
| Review triggers | A `drizzle-kit` release without the old `esbuild`, a finding above moderate, or any finding reported by `npm audit --omit=dev`. |
