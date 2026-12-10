## What and why

<!-- What this changes, and the issue it closes, if any. -->

## How it was tested

<!-- The tests you added or ran, and what you checked by hand. -->

## Checklist

- [ ] Every commit is signed off (`git commit -s`), certifying the Developer Certificate of Origin.
- [ ] Follows the rules in `CONTRIBUTING.md`: permissions checked on the server, new read paths filtered and in the permission matrix test, no raw HTML, no secrets in logs.
- [ ] Tests added: unit for rules, integration for database work, browser for new workflows.
- [ ] Migrations generated with `npm run db:generate` and read; none already on `main` edited.
- [ ] New dependencies pass `npm run licenses`.
- [ ] Docs updated where behavior or settings changed.
