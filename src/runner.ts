import { readFileSync } from "node:fs";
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
    trace.push(`status:${stubResponse.status}==${contract.expectedStatus}`);
  } else {
    reasons.push(`STATUS_MISMATCH:${stubResponse.status}!=${contract.expectedStatus}`);
    trace.push(`status:${stubResponse.status}!=${contract.expectedStatus}`);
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
  trace.push(`verdict:${verdict}`);

  return { testId: tc.testId, verdict, reasons, trace };
}
