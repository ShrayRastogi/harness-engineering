# Workspace Guide (Repo as System of Record)

This repository demonstrates how **instruction-based AI test authoring** evolves into a governed **Enterprise Test Platform** via **Harness Engineering**:
- **Guides (probabilistic / feedforward):** `AGENTS.md`, `.github/skills/`, `features.json`, `progress.md`
- **Sensors (deterministic / feedback):** `.github/hooks/harness.json`, `scripts/scope-guard.ts`, `scripts/verify.ts`, `scripts/eval.ts`, `scripts/replay.ts`

## Non-Negotiable Rules
1. **System of record:** Read `features.json` and `progress.md` before changing code. Never rely on chat memory.
2. **Scope boundary:** Only modify files under `src/`, `features.json`, and `progress.md`.
   - `config/test-policy.json`, `fixtures/**`, and `scripts/**` are **read-only** (enforced deterministically by the `preToolUse` hook).
3. **Executable Definition of Done (DoD):** A feature is NEVER done until `npm run verify` exits `0`.
4. **Session handoff:** After `npm run verify` passes, update `features.json` (`status: "passing"`) and append a concise handoff entry to `progress.md`.
