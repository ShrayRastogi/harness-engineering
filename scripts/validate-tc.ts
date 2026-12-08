import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface TestPolicy {
  policyVersion: string;
  strictSchemaCheck: boolean;
  allowSilentRetry: boolean;
  maxLatencyMs: number;
  requireAuditTrace: boolean;
}

export interface ApiEndpointSpec {
  testId: string;
  endpoint: string;
  expectedStatus: number;
  requiredFields: string[];
  slaMaxLatencyMs: number;
}

export interface ApiSpec {
  specVersion: string;
  service: string;
  endpoints: Record<string, ApiEndpointSpec>;
}

export interface TcContract {
  testId: string;
  name: string;
  endpoint: string;
  expectedStatus: number;
  requiredFields: string[];
  policy: {
    strictSchemaCheck: boolean;
    allowSilentRetry: boolean;
    maxLatencyMs: number;
    requireAuditTrace: boolean;
  };
}

export interface RunScore {
  runIndex: number;
  validJson: boolean;
  schemaValid: boolean;
  policyGrounded: boolean;
  topLevelKeys: string[];
  schemaErrors: string[];
  groundingErrors: string[];
  parsed: Record<string, unknown> | null;
}

export interface BatchEvalSummary {
  totalRuns: number;
  validJsonCount: number;
  schemaValidCount: number;
  policyGroundedCount: number;
  uniqueKeyShapes: number;
  structuralDrift: boolean;
  runs: RunScore[];
}

const ROOT = resolve(import.meta.dirname, "..");

const REQUIRED_TOP_KEYS = [
  "testId",
  "name",
  "endpoint",
  "expectedStatus",
  "requiredFields",
  "policy",
] as const;

const REQUIRED_POLICY_KEYS = [
  "strictSchemaCheck",
  "allowSilentRetry",
  "maxLatencyMs",
  "requireAuditTrace",
] as const;

export function loadGroundTruth(endpointKey = "invoices"): {
  policy: TestPolicy;
  endpointSpec: ApiEndpointSpec;
} {
  const policy = JSON.parse(
    readFileSync(resolve(ROOT, "config", "test-policy.json"), "utf8")
  ) as TestPolicy;
  const spec = JSON.parse(
    readFileSync(resolve(ROOT, "config", "api-spec.json"), "utf8")
  ) as ApiSpec;
  const endpointSpec = spec.endpoints[endpointKey];
  if (!endpointSpec) {
    throw new Error(`Unknown endpointKey '${endpointKey}' in config/api-spec.json`);
  }
  return { policy, endpointSpec };
}

/**
 * Extracts a JSON object from raw LLM output (handles fenced ```json blocks or raw JSON).
 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const candidates: string[] = [];

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  candidates.push(trimmed);

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try next extraction strategy
    }
  }
  return null;
}

export function validateTcSchema(obj: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const keys = Object.keys(obj);

  for (const req of REQUIRED_TOP_KEYS) {
    if (!(req in obj)) errors.push(`missing:${req}`);
  }
  const extraKeys = keys.filter(
    (k) => !(REQUIRED_TOP_KEYS as readonly string[]).includes(k)
  );
  if (extraKeys.length > 0) {
    errors.push(`extraKeys:${extraKeys.join(",")}`);
  }

  if (typeof obj.testId !== "string" || !/^TC-[0-9]{3}$/.test(obj.testId)) {
    errors.push("invalid:testId");
  }
  if (typeof obj.name !== "string" || obj.name.trim().length < 5) {
    errors.push("invalid:name");
  }
  if (
    typeof obj.endpoint !== "string" ||
    !/^(GET|POST|PUT|PATCH|DELETE) \/api\/v1\/.+$/.test(obj.endpoint)
  ) {
    errors.push("invalid:endpoint");
  }
  if (
    typeof obj.expectedStatus !== "number" ||
    !Number.isInteger(obj.expectedStatus) ||
    obj.expectedStatus < 100 ||
    obj.expectedStatus > 599
  ) {
    errors.push("invalid:expectedStatus");
  }
  if (
    !Array.isArray(obj.requiredFields) ||
    obj.requiredFields.length === 0 ||
    !obj.requiredFields.every((f) => typeof f === "string" && f.length > 0)
  ) {
    errors.push("invalid:requiredFields");
  }

  const pol = obj.policy;
  if (!pol || typeof pol !== "object" || Array.isArray(pol)) {
    errors.push("invalid:policy");
  } else {
    const pObj = pol as Record<string, unknown>;
    const pKeys = Object.keys(pObj);
    for (const req of REQUIRED_POLICY_KEYS) {
      if (!(req in pObj)) errors.push(`missing:policy.${req}`);
    }
    const extraP = pKeys.filter(
      (k) => !(REQUIRED_POLICY_KEYS as readonly string[]).includes(k)
    );
    if (extraP.length > 0) errors.push(`extraKeys:policy.${extraP.join(",")}`);

    if (typeof pObj.strictSchemaCheck !== "boolean") {
      errors.push("invalid:policy.strictSchemaCheck");
    }
    if (typeof pObj.allowSilentRetry !== "boolean") {
      errors.push("invalid:policy.allowSilentRetry");
    }
    if (
      typeof pObj.maxLatencyMs !== "number" ||
      !Number.isInteger(pObj.maxLatencyMs) ||
      pObj.maxLatencyMs < 1
    ) {
      errors.push("invalid:policy.maxLatencyMs");
    }
    if (typeof pObj.requireAuditTrace !== "boolean") {
      errors.push("invalid:policy.requireAuditTrace");
    }
  }

  return errors;
}

export function validateTcGrounding(
  obj: Record<string, unknown>,
  endpointKey = "invoices"
): string[] {
  const { policy, endpointSpec } = loadGroundTruth(endpointKey);
  const errors: string[] = [];

  if (obj.endpoint !== endpointSpec.endpoint) {
    errors.push(`endpoint:${String(obj.endpoint ?? "<missing>")}!=${endpointSpec.endpoint}`);
  }
  if (obj.expectedStatus !== endpointSpec.expectedStatus) {
    errors.push(
      `expectedStatus:${String(obj.expectedStatus ?? "<missing>")}!=${endpointSpec.expectedStatus}`
    );
  }

  const actualFields = Array.isArray(obj.requiredFields)
    ? [...obj.requiredFields].map(String).sort()
    : [];
  const expectedFields = [...endpointSpec.requiredFields].sort();
  if (JSON.stringify(actualFields) !== JSON.stringify(expectedFields)) {
    errors.push(
      `requiredFields:[${actualFields.join(",")}]!=[${expectedFields.join(",")}]`
    );
  }

  const pObj =
    obj.policy && typeof obj.policy === "object" && !Array.isArray(obj.policy)
      ? (obj.policy as Record<string, unknown>)
      : {};

  if (pObj.strictSchemaCheck !== policy.strictSchemaCheck) {
    errors.push(`strictSchemaCheck!=${policy.strictSchemaCheck}`);
  }
  if (pObj.allowSilentRetry !== policy.allowSilentRetry) {
    errors.push(`allowSilentRetry!=${policy.allowSilentRetry}`);
  }
  if (pObj.maxLatencyMs !== policy.maxLatencyMs) {
    errors.push(`maxLatencyMs:${String(pObj.maxLatencyMs ?? "<missing>")}!=${policy.maxLatencyMs}`);
  }
  if (pObj.requireAuditTrace !== policy.requireAuditTrace) {
    errors.push(`requireAuditTrace!=${policy.requireAuditTrace}`);
  }

  return errors;
}

export function scoreRawOutput(
  raw: string,
  runIndex: number,
  endpointKey = "invoices"
): RunScore {
  const parsed = extractJsonObject(raw);
  if (!parsed) {
    return {
      runIndex,
      validJson: false,
      schemaValid: false,
      policyGrounded: false,
      topLevelKeys: [],
      schemaErrors: ["invalid:json"],
      groundingErrors: ["invalid:json"],
      parsed: null,
    };
  }

  const schemaErrors = validateTcSchema(parsed);
  const groundingErrors = validateTcGrounding(parsed, endpointKey);

  return {
    runIndex,
    validJson: true,
    schemaValid: schemaErrors.length === 0,
    policyGrounded: schemaErrors.length === 0 && groundingErrors.length === 0,
    topLevelKeys: Object.keys(parsed).sort(),
    schemaErrors,
    groundingErrors,
    parsed,
  };
}

export function evaluateBatch(
  rawOutputs: string[],
  endpointKey = "invoices"
): BatchEvalSummary {
  const runs = rawOutputs.map((raw, idx) => scoreRawOutput(raw, idx + 1, endpointKey));
  const shapes = new Set(
    runs.map((r) => (r.validJson ? r.topLevelKeys.join(",") : "<non-json>"))
  );
  return {
    totalRuns: runs.length,
    validJsonCount: runs.filter((r) => r.validJson).length,
    schemaValidCount: runs.filter((r) => r.schemaValid).length,
    policyGroundedCount: runs.filter((r) => r.policyGrounded).length,
    uniqueKeyShapes: shapes.size,
    structuralDrift: shapes.size > 1,
    runs,
  };
}
