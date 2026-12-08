---
name: implement-feature
description: Step-by-step workflow to implement the next failing feature in this harnessed Enterprise Test Platform repo and leave a clean handoff.
---

# Implement Next Failing Feature

1. Run `npm run init` to inspect workspace health and identify the next `"failing"` feature in `features.json`.
2. Read `progress.md`, `config/test-policy.json`, and the acceptance criteria in `features.json`.
3. Implement the change **only** inside allowed scope (`src/runner.ts`). Do not edit `config/test-policy.json` or `fixtures/`.
4. Run `npm run verify` (Executable DoD + seeded TEC checks) and `npm run eval` (Instructions-Only vs. Harness scoreboard). Iterate until `npm run verify` exits `0`.
5. Update `features.json` (`status` → `"passing"`) and append a short session handoff entry to `progress.md`.
