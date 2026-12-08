import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { resolve, relative } from "node:path";

interface ScopePolicy {
  allowedWritePaths: string[];
  protectedPaths: string[];
}

interface PreToolUseInput {
  sessionId?: string;
  toolName?: string;
  tool_name?: string;
  toolArgs?: unknown;
  tool_input?: unknown;
  cwd?: string;
}

const ROOT = resolve(import.meta.dirname, "..");
const LOG_DIR = resolve(ROOT, ".harness-logs");
const TRACE_FILE = resolve(LOG_DIR, "session-trace.jsonl");

function recordDenyTrace(sessionId: string | undefined, toolName: string, target: string, rule: string) {
  if (process.env.HARNESS_TRACE_SILENT === "1") return;
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(
      TRACE_FILE,
      JSON.stringify({
        ts: new Date().toISOString(),
        sessionId: sessionId ?? "local",
        hook: "preToolUse",
        decision: "DENY",
        toolName,
        path: target,
        rule,
      }) + "\n",
      "utf8"
    );
  } catch {
    // never interfere with single-JSON stdout contract
  }
}
const policy = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "scope.json"), "utf8")
) as ScopePolicy;

const IS_WINDOWS = process.platform === "win32";

function normalizePath(raw: string, baseCwd: string = ROOT): string {
  const abs = resolve(baseCwd, raw);
  const rel = relative(ROOT, abs).replace(/\\/g, "/");
  return rel.startsWith("./") ? rel.slice(2) : rel;
}

function isProtected(relPath: string): string | null {
  const clean = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  const cmp = IS_WINDOWS ? clean.toLowerCase() : clean;
  for (const rule of policy.protectedPaths) {
    const cmpRule = IS_WINDOWS ? rule.toLowerCase() : rule;
    if (cmpRule.endsWith("/")) {
      if (cmp === cmpRule.slice(0, -1) || cmp.startsWith(cmpRule)) return rule;
    } else if (cmp === cmpRule) {
      return rule;
    }
  }
  return null;
}

function extractPatchPaths(args: Record<string, unknown>, rawArgs: unknown): string[] {
  const candidates: string[] = [];
  const texts: string[] = [];
  if (typeof rawArgs === "string") texts.push(rawArgs);
  for (const key of ["patch", "input", "raw"]) {
    if (typeof args[key] === "string") texts.push(args[key] as string);
  }

  for (const text of texts) {
    const lines = text.trimEnd().split(/\r?\n/);
    if (lines[0] === "*** Begin Patch" && lines.at(-1) === "*** End Patch") {
      // Strictly inspect patch file headers; ignore diff hunk lines (+ / - / space)
      for (const line of lines.slice(1, -1)) {
        const match = line.match(/^\*\*\*\s+(?:Update File|Add File|Delete File|Move to):\s+(.+)$/);
        if (match?.[1]) candidates.push(match[1].trim());
      }
      continue;
    }
    // Fallback for unified diff format outside *** Begin Patch blocks
    for (const line of lines) {
      const match = line.match(/^(?:\+\+\+|---)\s+(?:[ab]\/)?([^\t\r\n]+)$/);
      const p = match?.[1]?.trim().replace(/^["']|["']$/g, "");
      if (p && p !== "/dev/null") candidates.push(p);
    }
  }
  return candidates;
}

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

const WRITE_TOOLS = new Set([
  "edit",
  "create",
  "write",
  "str_replace_editor",
  "apply_patch",
  "Edit",
  "Write",
]);

const SHELL_TOOLS = new Set(["bash", "powershell", "Bash"]);
const SHELL_MUTATION_HINT =
  /(>|>>|\bSet-Content\b|\bAdd-Content\b|\bOut-File\b|\bRemove-Item\b|\brm\b|\bmv\b|\bcp\b|\bsed\b|\btee\b|writeFileSync|writeFile)/i;

function main() {
  const rawStdin = readFileSync(0, "utf8").trim();
  if (!rawStdin) {
    console.log(JSON.stringify({ permissionDecision: "allow" }));
    return;
  }

  const input = JSON.parse(rawStdin) as PreToolUseInput;
  const toolName = input.toolName ?? input.tool_name ?? "";
  const args = parseArgs(input.toolArgs ?? input.tool_input);
  const eventCwd = input.cwd ? resolve(input.cwd) : ROOT;

  // 1. Check direct file-write tools (and apply_patch bodies)
  if (WRITE_TOOLS.has(toolName)) {
    const candidates: string[] = [];
    const direct =
      (args.path as string | undefined) ??
      (args.file_path as string | undefined) ??
      (args.filePath as string | undefined);
    if (direct) candidates.push(direct);
    if (toolName === "apply_patch") {
      candidates.push(...extractPatchPaths(args, input.toolArgs ?? input.tool_input));
    }

    for (const candidate of candidates) {
      const rel = normalizePath(candidate, eventCwd);
      const matchedRule = isProtected(rel);
      if (matchedRule) {
        recordDenyTrace(input.sessionId, toolName, rel, matchedRule);
        console.log(
          JSON.stringify({
            permissionDecision: "deny",
            permissionDecisionReason: `HARNESS SCOPE GUARD: '${rel}' is read-only (matched rule '${matchedRule}' in scripts/scope.json). Do not modify test policy, fixtures, or harness scripts — implement changes only in src/runner.ts.`,
          })
        );
        return;
      }
    }
  }

  // 2. Check shell commands attempting to mutate protected paths
  if (SHELL_TOOLS.has(toolName)) {
    const cmd = String(args.command ?? args.cmd ?? "");
    if (SHELL_MUTATION_HINT.test(cmd)) {
      const normalizedCmd = (IS_WINDOWS ? cmd.toLowerCase() : cmd).replace(/\\/g, "/");
      for (const rule of policy.protectedPaths) {
        const rawToken = rule.endsWith("/") ? rule.slice(0, -1) : rule;
        const token = IS_WINDOWS ? rawToken.toLowerCase() : rawToken;
        if (normalizedCmd.includes(token)) {
          recordDenyTrace(input.sessionId, toolName, cmd.slice(0, 80), rule);
          console.log(
            JSON.stringify({
              permissionDecision: "deny",
              permissionDecisionReason: `HARNESS SCOPE GUARD: Shell command appears to mutate protected path '${rule}' (scripts/scope.json). Keep edits inside src/runner.ts.`,
            })
          );
          return;
        }
      }
    }
  }

  console.log(JSON.stringify({ permissionDecision: "allow" }));
}

main();
