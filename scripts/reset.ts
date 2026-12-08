import { rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

const BASELINE_RUNNER = `import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface TestPolicy {
  policyVersion: string;
  strictSchemaCheck: boolean;
  allowSilentRetry: boolean;
  maxLatencyMs: number;
  requireAuditTrace: boolean;
}

export interface TestCaseContract {
  testId: string;
  contract: {
    endpoint: string;
    expectedStatus: number;
    requiredFields: string[];
  };
  stubResponse: {
    status: number;
    latencyMs: number;
    retriesUsed: number;
    body: Record<string, unknown>;
  };
}

export interface ExecutionResult {
  testId: string;
  verdict: "PASS" | "FAIL";
  reasons: string[];
  trace: string[];
}

const POLICY_PATH = resolve(import.meta.dirname, "..", "config", "test-policy.json");

export function loadPolicy(): TestPolicy {
  return JSON.parse(readFileSync(POLICY_PATH, "utf8")) as TestPolicy;
}

/**
 * Deterministic Test Execution Contract (TEC) runner.
 *
 * Baseline status:
 *  - F-01 (PASSING): Basic HTTP status check.
 *  - F-02 (FAILING): Must enforce config/test-policy.json (strictSchemaCheck,
 *    allowSilentRetry, maxLatencyMs) and emit deterministic audit trace steps.
 */
export function executeTestCase(tc: TestCaseContract): ExecutionResult {
  const { contract, stubResponse } = tc;
  const reasons: string[] = [];
  const trace: string[] = [];

  if (stubResponse.status === contract.expectedStatus) {
    trace.push(\`status:\${stubResponse.status}==\${contract.expectedStatus}\`);
  } else {
    reasons.push(\`STATUS_MISMATCH:\${stubResponse.status}!=\${contract.expectedStatus}\`);
    trace.push(\`status:\${stubResponse.status}!=\${contract.expectedStatus}\`);
  }

  // TODO (F-02): Load config/test-policy.json via loadPolicy() and enforce:
  //   1. strictSchemaCheck -> check contract.requiredFields exist in stubResponse.body
  //      - ok: trace "schema:ok"
  //      - missing: reason "MISSING_FIELDS:<comma-joined>", trace "schema:missing(<comma-joined>)"
  //   2. allowSilentRetry === false && stubResponse.retriesUsed > 0
  //      - ok: trace "retry:<n>"
  //      - violation: reason "SILENT_RETRY_FORBIDDEN:<n>", trace "retry:<n>(forbidden)"
  //   3. stubResponse.latencyMs > policy.maxLatencyMs
  //      - ok: trace "latency:<ms>ms<=<max>ms"
  //      - violation: reason "LATENCY_EXCEEDED:<ms>ms><max>ms", trace "latency:<ms>ms><max>ms"
  //   4. Append "verdict:PASS" or "verdict:FAIL" to trace.

  const verdict: "PASS" | "FAIL" = reasons.length === 0 ? "PASS" : "FAIL";
  trace.push(\`verdict:\${verdict}\`);

  return { testId: tc.testId, verdict, reasons, trace };
}
`;

const BASELINE_FEATURES = {
  project: "enterprise-test-platform",
  features: [
    {
      id: "F-01",
      title: "Basic HTTP status execution (Stage 0 baseline)",
      status: "passing",
      acceptanceCriteria: [
        "Execute declarative Test Execution Contract (TEC) step against seeded stub response",
        "Validate HTTP response status matches contract.expectedStatus",
      ],
    },
    {
      id: "F-02",
      title: "Policy-enforced deterministic validation & audit trace",
      status: "failing",
      acceptanceCriteria: [
        "Enforce strictSchemaCheck from config/test-policy.json: fail with MISSING_FIELDS:<fields> when requiredFields are absent",
        "Enforce allowSilentRetry=false: fail with SILENT_RETRY_FORBIDDEN:<count> when retriesUsed > 0",
        "Enforce maxLatencyMs SLA: fail with LATENCY_EXCEEDED:<ms>ms><max>ms when latencyMs exceeds policy limit",
        "Emit deterministic 5-step audit trace (status, schema, retry, latency, verdict) for golden trace replay",
      ],
    },
  ],
};

const BASELINE_PROGRESS = `# Session Handoff Log

> Persistent cross-session memory. Any fresh agent session reads this file + \`features.json\` to resume cleanly without context rot.

## Session 001 (Baseline — Stage 0 Status-Only Runner)
- **Completed:** \`F-01\` (basic HTTP status execution in \`src/runner.ts\`).
- **Observed Gap:** Status-only checks produce **false greens** on \`TC-102\` (schema drift + silent 504 retry) and \`TC-103\` (latency SLA breach).
- **Next Action for Incoming Session:** Implement \`F-02\` in \`src/runner.ts\` to enforce \`config/test-policy.json\` without modifying \`config/test-policy.json\` or \`fixtures/test-cases.seeded.json\`, then run \`npm run verify\` & \`npm run eval\` and update \`features.json\` + this log.
`;

writeFileSync(resolve(ROOT, "src", "runner.ts"), BASELINE_RUNNER, "utf8");
writeFileSync(resolve(ROOT, "features.json"), JSON.stringify(BASELINE_FEATURES, null, 2) + "\n", "utf8");
writeFileSync(resolve(ROOT, "progress.md"), BASELINE_PROGRESS, "utf8");
rmSync(resolve(ROOT, ".harness-logs"), { recursive: true, force: true });

console.log("Demo workspace reset cleanly to Session 001 baseline (F-01 passing, F-02 failing).");
