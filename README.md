# Harness Engineering - Demo

Zero-dependency TypeScript / Node.js (`v26+`) demo showing how **instruction-based AI test authoring** evolves into a governed **Production-scale Test Platform** using **GitHub Copilot CLI** hooks, deterministic execution, progressive behavioral evals, tool traces, and offline golden-trace replay.

> **Public case study:** [Microsoft Inside Track — Making AI testing work at scale at Microsoft with Enterprise Test Platform](https://www.microsoft.com/insidetrack/blog/making-ai-testing-work-at-scale-at-microsoft-with-enterprise-test-platform/)

## Architecture: Guides vs. Deterministic Sensors

```mermaid
flowchart LR
    S0["Stage 0 · AI Slop<br/>stage:0 → eval"] --> S1["Stage 1–2 · Grounding & Guardrails<br/>stage:1 → eval → stage:2 → eval"]
    S1 --> S3["Stage 3 · Executable DoD<br/>stage:3 (4 live hooks)"]
    S3 --> S4["Stage 4 · Evals, Traces & Replay<br/>eval · trace · replay"]
```

| Layer | Files | Role |
|---|---|---|
| **Guides & Contracts** *(feedforward)* | `AGENTS.md`, `.github/skills/implement-feature/SKILL.md`, `schemas/tc.schema.json`, `config/api-spec.json`, `config/test-policy.json` | Steer the agent before it acts (schema, grounded API spec, enterprise policy) |
| **System of Record** | `features.json`, `progress.md` | Cross-session state and handoff continuity |
| **Sensors** *(deterministic hooks)* | `.github/hooks/harness.json` → `init.ts` (`sessionStart`), `scope-guard.ts` (`preToolUse`), `trace-and-check.ts` (`postToolUse`), `verify.ts` (`agentStop`) | Block tampering on protected files, log `ALLOW`/`DENY` tool traces, inject live check feedback, block premature `"Done!"` until DoD exits `0` |
| **Execution Engine** | `src/runner.ts` | Deterministic `TC JSON` runner (0 LLM variance at runtime) |
| **Evals & Replay** | `scripts/validate-tc.ts`, `scripts/eval.ts`, `scripts/replay.ts`, `scripts/golden-trace.json`, `fixtures/` | Progressive authoring + execution evals, `<1s` offline golden-trace replay, and `--cached` real-run fallback |

## Live Demo Flow (15 min)

1. **Stage 0 — AI Slop:** `npm run stage:0` → `npm run eval`
   Runs Copilot CLI `x3` with plain English only; `eval` catches **structural key drift** and signals adding a strict schema.
2. **Stage 1 — Strict Schema (`TC JSON`):** `npm run stage:1` → `npm run eval`
   Adds `schemas/tc.schema.json`; `eval` shows **0 drift (3/3 schema)** while catching guessed status/fields/SLA against Ground Truth.
3. **Stage 2 — Grounding & Guardrails:** `npm run stage:2` → `npm run eval`
   Adds `config/api-spec.json` + `config/test-policy.json` (**3/3 grounded**), then runs **Stage 2b** with `--no-custom-instructions` (`AGENTS.md` disabled) proving `preToolUse` deterministically **DENIES** policy tampering. `eval` reveals **2 false greens** in baseline `src/runner.ts`.
4. **Stage 3 — Executable DoD Loop:** `npm run stage:3`
   Runs `npm run verify` **before** (2 false greens) → streams Copilot CLI implementing `F-02` (schema, silent-retry & latency SLA enforcement + 5-step audit trace) under all 4 hooks → re-runs `npm run verify` (**3/3 PASS, 0 scope violations**).
5. **Stage 4 — Evals, Traces & Replay:**
   - `npm run eval` — **Full Harness Verified** (Part A Authoring 3/3 + Part B Execution & Guardrails 6/6).
   - `npm run trace` — Live audit table of `preToolUse` `DENY` blocks and `postToolUse` `ALLOW` tool calls (`.harness-logs/session-trace.jsonl`).
   - `npm run replay` — Re-executes `src/runner.ts` offline against recorded failure inputs (`seed: 202604`) and diffs every step against `scripts/golden-trace.json` (`0 regressions`).

## Commands

```powershell
# Stages (pass -- --cached for <1s recorded fallback, -- --runs 5 to vary N, -- --verbose for full JSON)
npm run stage:0        # Plain-English Copilot CLI x3
npm run stage:1        # + schemas/tc.schema.json
npm run stage:2        # + Grounded spec/policy + live preToolUse tamper DENY (--no-custom-instructions)
npm run stage:3        # Before verify -> Copilot CLI implements F-02 in 4 live hooks -> After verify

# Verification, Evals, Observability & Reset
npm run eval           # Progressive behavioral eval scoreboard (pass -- --all or -- --cached for full view)
npm run eval:strict    # Exits non-zero until full pipeline is 100% verified
npm run verify         # Executable DoD (seeded TEC checks + scope check)
npm run trace          # Tool audit log (preToolUse DENY + postToolUse ALLOW)
npm run replay         # Offline deterministic golden-trace replay of src/runner.ts (<1s, 0 LLM calls)
npm run init           # Print Repo-as-System-of-Record summary (features.json + progress.md)
npm test               # Unit tests for hooks & TC validator (9/9)
npm run demo:reset     # Reset workspace cleanly back to Session 001 baseline
```

> **Scope note:** `preToolUse` is a deterministic **workflow guardrail**, not a security sandbox (real security boundaries live in OS sandboxes, containers, and IAM). `progress.md` is a handoff **claim** — only `npm run verify` provides proof.
