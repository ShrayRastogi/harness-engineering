import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExecutionResult, TestCaseContract } from "../src/runner.ts";

interface PostToolUseInput {
  sessionId?: string;
  timestamp?: number;
  toolName?: string;
  tool_name?: string;
  toolArgs?: unknown;
  tool_input?: unknown;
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

const ROOT = resolve(import.meta.dirname, "..");
const LOG_DIR = resolve(ROOT, ".harness-logs");
const TRACE_FILE = resolve(LOG_DIR, "session-trace.jsonl");

function parseArgs(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return { raw };
    }
  }
  if (typeof raw === "object") return raw as Record<string, unknown>;
  return {};
}

async function runQuickCheck(): Promise<string | null> {
  let executeTestCase: (tc: TestCaseContract) => ExecutionResult;
  try {
    const mod = (await import(
      pathToFileURL(resolve(ROOT, "src", "runner.ts")).href
    )) as { executeTestCase: (tc: TestCaseContract) => ExecutionResult };
    executeTestCase = mod.executeTestCase;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `[HARNESS RUNTIME FEEDBACK — postToolUse] src/runner.ts failed to load/compile:\n  - ${msg}`;
  }

  const fixtures = JSON.parse(
    readFileSync(resolve(ROOT, "fixtures", "test-cases.seeded.json"), "utf8")
  ) as { cases: SeededCase[] };

  const failures: string[] = [];
  for (const c of fixtures.cases) {
    const actual = executeTestCase(c);
    if (
      actual.verdict !== c.expected.verdict ||
      JSON.stringify(actual.reasons) !== JSON.stringify(c.expected.reasons) ||
      (c.featureId === "F-02" && JSON.stringify(actual.trace) !== JSON.stringify(c.expected.trace))
    ) {
      failures.push(
        `${c.testId} (${c.featureId}): expected ${c.expected.verdict} ${JSON.stringify(c.expected.reasons)}, got ${actual.verdict} ${JSON.stringify(actual.reasons)}`
      );
    }
  }

  if (failures.length === 0) {
    return "[HARNESS RUNTIME FEEDBACK — postToolUse] All seeded TEC checks are now GREEN. Run 'npm run verify' and 'npm run eval', then update features.json + progress.md.";
  }
  return [
    "[HARNESS RUNTIME FEEDBACK — postToolUse] Seeded TEC checks still failing after your edit:",
    ...failures.map((f) => `  - ${f}`),
  ].join("\n");
}

async function main() {
  const rawStdin = readFileSync(0, "utf8").trim();
  if (!rawStdin) {
    console.log("{}");
    return;
  }

  const input = JSON.parse(rawStdin) as PostToolUseInput;
  const toolName = input.toolName ?? input.tool_name ?? "unknown";
  const args = parseArgs(input.toolArgs ?? input.tool_input);

  const rawArgsText =
    typeof (input.toolArgs ?? input.tool_input) === "string"
      ? String(input.toolArgs ?? input.tool_input)
      : JSON.stringify(args);

  let loggedPath: unknown = args.path ?? args.file_path ?? args.command ?? null;
  if (!loggedPath && toolName === "apply_patch") {
    const m = rawArgsText.match(/^\*\*\*\s+(?:Update File|Add File|Delete File|Move to):\s+(.+)$/m);
    if (m?.[1]) loggedPath = m[1].trim();
  }

  mkdirSync(LOG_DIR, { recursive: true });
  appendFileSync(
    TRACE_FILE,
    JSON.stringify({
      ts: new Date().toISOString(),
      sessionId: input.sessionId ?? "local",
      toolName,
      path: loggedPath,
    }) + "\n",
    "utf8"
  );

  const editedPath = String(args.path ?? args.file_path ?? "").replace(/\\/g, "/");
  const touchedRunner =
    editedPath.toLowerCase().endsWith("src/runner.ts") ||
    (toolName === "apply_patch" && rawArgsText.replace(/\\/g, "/").toLowerCase().includes("src/runner.ts"));

  if (touchedRunner) {
    const feedback = await runQuickCheck();
    if (feedback) {
      console.log(JSON.stringify({ additionalContext: feedback }));
      return;
    }
  }

  console.log("{}");
}

await main();
