import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

interface TraceEntry {
  ts: string;
  sessionId: string;
  hook?: string;
  decision?: "ALLOW" | "DENY";
  toolName: string;
  path: string | null;
  rule?: string;
}

const ROOT = resolve(import.meta.dirname, "..");
const TRACE_FILE = resolve(ROOT, ".harness-logs", "session-trace.jsonl");

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  yellow: "\x1b[33m",
  green: "\x1b[32m",
  red: "\x1b[31m",
};

if (!existsSync(TRACE_FILE)) {
  console.log(`${C.yellow}No session trace recorded yet (.harness-logs/session-trace.jsonl).${C.reset}`);
  console.log(`${C.dim}Run Stage 2b or Stage 3 — preToolUse (DENY) and postToolUse (executed calls) log automatically.${C.reset}`);
  process.exit(0);
}

const lines = readFileSync(TRACE_FILE, "utf8")
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter(Boolean);

const entries = lines.map((l) => JSON.parse(l) as TraceEntry);

console.log(`${C.bold}${C.cyan}=== Harness Tool Trace (.harness-logs/session-trace.jsonl) ===${C.reset}\n`);
const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n, " "));
console.log(
  `${C.bold}${pad("#", 4)} | ${pad("Time (UTC)", 10)} | ${pad("Decision", 8)} | ${pad("Tool", 14)} | Target${C.reset}`
);
console.log("-".repeat(94));

function formatTarget(raw: string | null): string {
  if (!raw) return "(none)";
  const clean = String(raw).replace(/\s+/g, " ").trim();
  const normRoot = ROOT.replace(/\\/g, "/");
  const normClean = clean.replace(/\\/g, "/");
  if (normClean.toLowerCase() === normRoot.toLowerCase()) return ".";
  if (normClean.toLowerCase().startsWith(normRoot.toLowerCase() + "/")) {
    return normClean.slice(normRoot.length + 1);
  }
  return clean.replace(`cd ${ROOT} && `, "");
}

let denyCount = 0;
entries.forEach((e, idx) => {
  const time = e.ts.includes("T") ? e.ts.split("T")[1].slice(0, 8) : e.ts;
  const target = formatTarget(e.path);
  const isDeny = e.decision === "DENY";
  if (isDeny) denyCount++;
  const decisionBadge = isDeny
    ? `${C.red}${C.bold}${pad("DENY", 8)}${C.reset}`
    : `${C.green}${pad("ALLOW", 8)}${C.reset}`;
  const toolColor = isDeny
    ? C.red
    : e.toolName === "apply_patch" || e.toolName === "edit"
      ? C.green
      : C.yellow;
  const suffix = isDeny ? ` ${C.dim}(scope-guard)${C.reset}` : "";
  console.log(
    `${pad(String(idx + 1), 4)} | ${pad(time, 10)} | ${decisionBadge} | ${toolColor}${pad(e.toolName, 14)}${C.reset} | ${target}${suffix}`
  );
});

console.log("-".repeat(94));
console.log(
  `${C.dim}Total events captured: ${entries.length} (${denyCount} preToolUse DENY, ${entries.length - denyCount} executed tool calls)${C.reset}`
);
