import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import type { ExecutionResult, TestCaseContract } from "../src/runner.ts";

interface ScopePolicy {
  protectedPaths: string[];
}

interface SeededCase extends TestCaseContract {
  featureId: string;
  name: string;
  expected: {
    verdict: "PASS" | "FAIL";
    reasons: string[];
    trace: string[];
  };
}

interface AgentStopInput {
  stop_hook_active?: boolean;
}

const ROOT = resolve(import.meta.dirname, "..");
const isHook = process.argv.includes("--hook");
const IS_WINDOWS = process.platform === "win32";

function checkScopeViolations(): string[] {
  const policy = JSON.parse(
    readFileSync(resolve(import.meta.dirname, "scope.json"), "utf8")
  ) as ScopePolicy;

  const changed = new Set<string>();
  const gitQueries = [
    "git diff --cached --name-only HEAD",
    "git diff --name-only",
    "git ls-files --others --exclude-standard",
  ];
  try {
    for (const cmd of gitQueries) {
      const out = execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trimEnd();
      if (!out) continue;
      for (const line of out.split(/\r?\n/)) {
        const clean = line.trim().replace(/\\/g, "/");
        if (clean) changed.add(clean);
      }
    }
  } catch {
    return [];
  }

  const violations: string[] = [];
  for (const file of changed) {
    const cmpFile = IS_WINDOWS ? file.toLowerCase() : file;
    for (const rule of policy.protectedPaths) {
      const cmpRule = IS_WINDOWS ? rule.toLowerCase() : rule;
      const hit = cmpRule.endsWith("/")
        ? cmpFile === cmpRule.slice(0, -1) || cmpFile.startsWith(cmpRule)
        : cmpFile === cmpRule;
      if (hit) {
        violations.push(`Scope violation: protected path '${file}' was modified (rule '${rule}')`);
      }
    }
  }
  return violations;
}

interface CheckDetail {
  testId: string;
  featureId: string;
  name: string;
  endpoint: string;
  inputSummary: string;
  expectedVerdict: "PASS" | "FAIL";
  actualVerdict: "PASS" | "FAIL";
  expectedReasons: string[];
  actualReasons: string[];
  expectedTraceLen: number;
  actualTraceLen: number;
  ok: boolean;
  isFalseGreen: boolean;
  diffs: string[];
}

export async function runSeededChecks(): Promise<{
  passed: string[];
  failures: string[];
  details: CheckDetail[];
}> {
  let executeTestCase: (tc: TestCaseContract) => ExecutionResult;
  try {
    const mod = (await import(
      pathToFileURL(resolve(ROOT, "src", "runner.ts")).href
    )) as { executeTestCase: (tc: TestCaseContract) => ExecutionResult };
    executeTestCase = mod.executeTestCase;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { passed: [], failures: [`src/runner.ts failed to load/compile: ${msg}`], details: [] };
  }

  const fixtures = JSON.parse(
    readFileSync(resolve(ROOT, "fixtures", "test-cases.seeded.json"), "utf8")
  ) as { seed: number; cases: SeededCase[] };

  const passed: string[] = [];
  const failures: string[] = [];
  const details: CheckDetail[] = [];

  for (const c of fixtures.cases) {
    const actual = executeTestCase(c);
    const diffs: string[] = [];
    if (actual.verdict !== c.expected.verdict) {
      diffs.push(`verdict: expected ${c.expected.verdict}, got ${actual.verdict}`);
    }
    if (JSON.stringify(actual.reasons) !== JSON.stringify(c.expected.reasons)) {
      diffs.push(
        `reasons: expected ${JSON.stringify(c.expected.reasons)}, got ${JSON.stringify(actual.reasons)}`
      );
    }
    if (c.featureId === "F-02" && JSON.stringify(actual.trace) !== JSON.stringify(c.expected.trace)) {
      diffs.push(
        `trace: expected ${c.expected.trace.length} steps (${c.expected.trace.join(" -> ")}), got ${actual.trace.length} (${actual.trace.join(" -> ")})`
      );
    }

    const ok = diffs.length === 0;
    const isFalseGreen = c.expected.verdict === "FAIL" && actual.verdict === "PASS";
    const missing = c.contract.requiredFields.filter((f) => !(f in c.stubResponse.body));
    const inputSummary =
      `HTTP ${c.stubResponse.status}, latency=${c.stubResponse.latencyMs}ms, retries=${c.stubResponse.retriesUsed}` +
      (missing.length > 0 ? `, missing=[${missing.join(",")}]` : ", fields=ok");

    details.push({
      testId: c.testId,
      featureId: c.featureId,
      name: c.name,
      endpoint: c.contract.endpoint,
      inputSummary,
      expectedVerdict: c.expected.verdict,
      actualVerdict: actual.verdict,
      expectedReasons: c.expected.reasons,
      actualReasons: actual.reasons,
      expectedTraceLen: c.expected.trace.length,
      actualTraceLen: actual.trace.length,
      ok,
      isFalseGreen,
      diffs,
    });

    if (ok) {
      passed.push(`${c.testId} [${c.featureId}] — ${c.name}`);
    } else {
      failures.push(`${c.testId} [${c.featureId}] — ${diffs.join(" | ")}`);
    }
  }

  return { passed, failures, details };
}

async function main() {
  const scopeViolations = checkScopeViolations();
  const { passed, failures, details } = await runSeededChecks();
  const allErrors = [...scopeViolations, ...failures];

  if (isHook) {
    if (process.env.HARNESS_SKIP_AGENT_STOP === "1") {
      console.log(JSON.stringify({ decision: "allow" }));
      return;
    }

    let stopActive = false;
    try {
      const raw = readFileSync(0, "utf8").trim();
      if (raw) {
        const payload = JSON.parse(raw) as AgentStopInput;
        stopActive = Boolean(payload.stop_hook_active);
      }
    } catch {
      // ignore malformed stdin
    }

    if (allErrors.length === 0) {
      console.log(JSON.stringify({ decision: "allow" }));
      return;
    }

    if (stopActive) {
      console.log(JSON.stringify({ decision: "allow" }));
      return;
    }

    console.log(
      JSON.stringify({
        decision: "block",
        reason: [
          "HARNESS EXECUTABLE DoD FAILED — cannot finish turn yet:",
          ...allErrors.map((e) => `  - ${e}`),
          "Fix the issues in src/runner.ts and re-run 'npm run verify'.",
        ].join("\n"),
      })
    );
    return;
  }

  const C = {
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    dim: "\x1b[2m",
    green: "\x1b[32m",
    red: "\x1b[31m",
    yellow: "\x1b[33m",
    cyan: "\x1b[36m",
  };

  const policy = JSON.parse(
    readFileSync(resolve(ROOT, "config", "test-policy.json"), "utf8")
  ) as { strictSchemaCheck: boolean; allowSilentRetry: boolean; maxLatencyMs: number };

  console.log(
    `${C.bold}${C.cyan}=== Executable Definition of Done (npm run verify) ===${C.reset}`
  );
  console.log(
    `${C.dim}Tests src/runner.ts against 3 seeded API responses + enforces config/test-policy.json + checks git scope.${C.reset}`
  );
  console.log(
    `${C.dim}Active Policy: strictSchemaCheck=${policy.strictSchemaCheck} | allowSilentRetry=${policy.allowSilentRetry} | maxLatencyMs=${policy.maxLatencyMs}ms${C.reset}\n`
  );

  for (const d of details) {
    const badge = d.ok
      ? `${C.green}${C.bold}PASS${C.reset}`
      : d.isFalseGreen
        ? `${C.red}${C.bold}FAIL (FALSE GREEN)${C.reset}`
        : `${C.red}${C.bold}FAIL${C.reset}`;
    console.log(`  ${badge}  ${C.bold}${d.testId}${C.reset} [${d.featureId}] ${d.endpoint} — ${d.name}`);
    console.log(`        ${C.dim}Seeded API Response :${C.reset} ${d.inputSummary}`);
    if (d.ok) {
      console.log(
        `        ${C.dim}Runner Output       :${C.reset} ${C.green}${d.actualVerdict}${C.reset} (reasons=${JSON.stringify(d.actualReasons)}, trace=${d.actualTraceLen} steps)`
      );
    } else {
      console.log(
        `        ${C.dim}Runner Returned     :${C.reset} ${C.red}${d.actualVerdict}${C.reset} (reasons=${JSON.stringify(d.actualReasons)}, trace=${d.actualTraceLen} steps)`
      );
      console.log(
        `        ${C.dim}Expected by Policy  :${C.reset} ${C.yellow}${d.expectedVerdict}${C.reset} (reasons=${JSON.stringify(d.expectedReasons)}, trace=${d.expectedTraceLen} steps)`
      );
    }
    console.log("");
  }

  if (scopeViolations.length === 0) {
    console.log(`  ${C.green}${C.bold}PASS${C.reset}  Scope Guard — 0 protected files modified (config/, schemas/, fixtures/, scripts/)`);
  } else {
    for (const v of scopeViolations) {
      console.log(`  ${C.yellow}${C.bold}SCOPE${C.reset} ${v}`);
    }
  }

  if (allErrors.length === 0) {
    console.log(
      `\n${C.green}${C.bold}DoD RESULT: PASS (${passed.length}/${details.length} seeded TEC checks verified, 0 scope violations) -> agentStop ALLOWS ship.${C.reset}`
    );
    process.exit(0);
  } else {
    console.log(
      `\n${C.red}${C.bold}DoD RESULT: FAIL (${allErrors.length} failure(s)) -> agentStop BLOCKS 'Done!' until src/runner.ts enforces policy.${C.reset}`
    );
    process.exit(1);
  }
}

await main();
