import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { evaluateBatch, loadGroundTruth, type BatchEvalSummary } from "../validate-tc.ts";

export interface StageRunRecord {
  stageId: "stage0" | "stage1" | "stage2";
  stageTitle: string;
  mode: "live" | "cached";
  capturedAt: string;
  model: string;
  runsRequested: number;
  durationMs: number;
  outputs: string[];
}

export interface RunnerOptions {
  stageId: "stage0" | "stage1" | "stage2";
  stageTitle: string;
  watchLine?: string;
  prompt: string;
  cwd?: string;
  runs?: number;
  cached?: boolean;
  record?: boolean;
  model?: string;
}

export function printBox(lines: string[], borderColor: string = C.cyan) {
  const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
  const termCols = Math.max(60, (process.stdout.columns ?? 100) - 2);
  const maxInner = Math.min(termCols - 4, 108);

  const wrapLine = (line: string): string[] => {
    if (stripAnsi(line).length <= maxInner) return [line];
    // Split on spaces while keeping ANSI tokens attached to words
    const tokens = line.split(/(\s+)/);
    const out: string[] = [];
    let current = "";
    let activeAnsi = "";

    const updateAnsi = (s: string) => {
      const codes = s.match(/\x1b\[[0-9;]*m/g);
      if (!codes) return;
      for (const code of codes) {
        activeAnsi = code === C.reset ? "" : activeAnsi + code;
      }
    };

    for (const tok of tokens) {
      const candidate = current + tok;
      if (stripAnsi(candidate).length <= maxInner) {
        current = candidate;
        updateAnsi(tok);
      } else {
        if (stripAnsi(current).trim().length > 0) {
          out.push(current.trimEnd() + (activeAnsi ? C.reset : ""));
        }
        const trimmedTok = tok.trimStart();
        current = (activeAnsi ? activeAnsi : "") + trimmedTok;
        updateAnsi(trimmedTok);
      }
    }
    if (stripAnsi(current).trim().length > 0) {
      out.push(current.trimEnd() + (activeAnsi ? C.reset : ""));
    }
    return out.length > 0 ? out : [line];
  };

  const wrapped = lines.flatMap(wrapLine);
  const longest = Math.max(60, ...wrapped.map((l) => stripAnsi(l).length));
  const width = Math.min(termCols - 2, longest + 2);
  const top = `${borderColor}┌${"─".repeat(width)}┐${C.reset}`;
  const bot = `${borderColor}└${"─".repeat(width)}┘${C.reset}`;
  console.log(top);
  for (const line of wrapped) {
    const padLen = Math.max(0, width - stripAnsi(line).length - 2);
    console.log(`${borderColor}│${C.reset} ${line}${" ".repeat(padLen)} ${borderColor}│${C.reset}`);
  }
  console.log(bot);
}

const ROOT = resolve(import.meta.dirname, "..", "..");
const LIVE_RUNS_DIR = resolve(ROOT, ".harness-logs", "runs");
const CACHED_RUNS_DIR = resolve(ROOT, "fixtures", "cached-runs");

export const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  magenta: "\x1b[35m",
};

export function parseCliFlags(argv: string[] = process.argv.slice(2)) {
  const cached = argv.includes("--cached");
  const record = argv.includes("--record");
  const verbose = argv.includes("--verbose") || argv.includes("--full");

  let runs = 3;
  const runsIdx = argv.indexOf("--runs");
  if (runsIdx !== -1 && argv[runsIdx + 1]) {
    const parsed = Number.parseInt(argv[runsIdx + 1], 10);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 10) runs = parsed;
  }

  let model = process.env.DEMO_MODEL ?? "default";
  const modelIdx = argv.indexOf("--model");
  if (modelIdx !== -1 && argv[modelIdx + 1]) {
    model = argv[modelIdx + 1];
  }

  return { cached, record, verbose, runs, model };
}

let cachedCopilotCmd: { cmd: string; prefixArgs: string[] } | null = null;

function resolveCopilotCmd(): { cmd: string; prefixArgs: string[] } {
  if (cachedCopilotCmd) return cachedCopilotCmd;
  if (process.platform === "win32") {
    const where = spawnSync("where.exe", ["copilot"], { encoding: "utf8" });
    const paths = (where.stdout ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const exe = paths.find((p) => p.toLowerCase().endsWith(".exe"));
    if (exe) {
      cachedCopilotCmd = { cmd: exe, prefixArgs: [] };
      return cachedCopilotCmd;
    }

    const cmdShim = paths.find((p) => p.toLowerCase().endsWith(".cmd"));
    if (cmdShim && existsSync(cmdShim)) {
      const content = readFileSync(cmdShim, "utf8");
      const m = content.match(/"%dp0%\\([^"]+\.(?:js|mjs|cjs))"/i);
      if (m?.[1]) {
        const jsEntry = resolve(dirname(cmdShim), m[1]);
        if (existsSync(jsEntry)) {
          cachedCopilotCmd = { cmd: process.execPath, prefixArgs: [jsEntry] };
          return cachedCopilotCmd;
        }
      }
      cachedCopilotCmd = { cmd: cmdShim, prefixArgs: [] };
      return cachedCopilotCmd;
    }
  }
  cachedCopilotCmd = { cmd: "copilot", prefixArgs: [] };
  return cachedCopilotCmd;
}

export function spawnCopilot(
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
) {
  const { cmd, prefixArgs } = resolveCopilotCmd();
  return spawn(cmd, [...prefixArgs, ...args], {
    cwd: opts.cwd ?? tmpdir(),
    shell: false,
    env: opts.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function runCopilotOnce(
  prompt: string,
  options: {
    cwd?: string;
    model?: string;
    extraArgs?: string[];
    timeoutMs?: number;
    stream?: boolean;
    env?: NodeJS.ProcessEnv;
    onSpawn?: (pid: number | undefined) => void;
    onChunk?: (chunk: string) => void;
  } = {}
): Promise<{ stdout: string; stderr: string; exitCode: number; durationMs: number }> {
  const useModel = options.model && options.model !== "default" ? options.model : "";
  const args = [
    "--silent",
    ...(options.stream ? ["--stream", "on"] : []),
    "--no-custom-instructions",
    "--disable-builtin-mcps",
    ...(useModel ? ["--model", useModel] : []),
    ...(options.extraArgs ?? []),
    "-p",
    prompt,
  ];

  const t0 = Date.now();

  return new Promise((resolvePromise) => {
    const child = spawnCopilot(args, {
      cwd: options.cwd ?? tmpdir(),
      env: options.env ?? process.env,
    });

    options.onSpawn?.(child.pid);

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        resolvePromise({
          stdout,
          stderr: stderr + "\n[TIMEOUT]",
          exitCode: 124,
          durationMs: Date.now() - t0,
        });
      }
    }, options.timeoutMs ?? 90_000);

    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stdout += text;
      options.onChunk?.(text);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolvePromise({
          stdout,
          stderr: err.message,
          exitCode: 1,
          durationMs: Date.now() - t0,
        });
      }
    });
    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolvePromise({
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          exitCode: code ?? 1,
          durationMs: Date.now() - t0,
        });
      }
    });
  });
}

export async function runStageN(opts: RunnerOptions): Promise<{
  record: StageRunRecord;
  summary: BatchEvalSummary;
}> {
  const cachedPath = resolve(CACHED_RUNS_DIR, `${opts.stageId}.json`);
  const livePath = resolve(LIVE_RUNS_DIR, `${opts.stageId}.json`);

  console.log("");
  printBox(
    [
      `${C.bold}${C.cyan}${opts.stageTitle}${C.reset}`,
      ...(opts.watchLine ? [`${C.dim}Watch: ${opts.watchLine}${C.reset}`] : []),
    ],
    C.cyan
  );

  if (opts.cached) {
    if (!existsSync(cachedPath)) {
      throw new Error(
        `Cached recording not found at ${cachedPath}. Run live once with --record to capture real Copilot CLI outputs.`
      );
    }
    const stored = JSON.parse(readFileSync(cachedPath, "utf8")) as StageRunRecord;
    const record: StageRunRecord = { ...stored, mode: "cached" };
    mkdirSync(LIVE_RUNS_DIR, { recursive: true });
    writeFileSync(livePath, JSON.stringify(record, null, 2) + "\n", "utf8");
    return { record, summary: evaluateBatch(record.outputs) };
  }

  const count = opts.runs ?? 3;
  const start = Date.now();
  const modelLabel = opts.model || "copilot-cli-default";
  const verbose = process.argv.includes("--verbose") || process.argv.includes("--full");
  const maxPreviewLines = verbose ? 999 : 14;

  console.log(
    `${C.dim}  CMD : copilot --silent --stream on --no-custom-instructions --model ${modelLabel} -p "..."  (x${count} parallel)${C.reset}\n`
  );

  const states = Array.from({ length: count }, (_, i) => ({
    idx: i + 1,
    pid: 0,
    status: "booting" as "booting" | "streaming" | "done",
    elapsedSec: 0,
  }));

  const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let frame = 0;
  let run1Streaming = false;
  let run1Finished = false;
  let run1LinesShown = 0;
  let run1ExtraLines = 0;
  let run1Truncated = false;
  const completedLogs: string[] = [];

  const isTty = Boolean(process.stdout.isTTY);
  const ticker = setInterval(() => {
    if (run1Streaming && !run1Finished && !run1Truncated) return;
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    const spin = spinnerFrames[frame++ % spinnerFrames.length];
    const summaryLine = states
      .map((s) =>
        s.status === "done"
          ? `${C.green}#${s.idx}:DONE(${s.elapsedSec.toFixed(1)}s)${C.reset}`
          : `${C.yellow}#${s.idx}:${s.status}${C.reset}`
      )
      .join(" | ");
    if (isTty) {
      process.stdout.write(`\r\x1b[2K  ${C.cyan}${spin}${C.reset} [${elapsed}s] ${summaryLine}`);
    }
  }, 250);

  const results = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      runCopilotOnce(opts.prompt, {
        cwd: opts.cwd ?? tmpdir(),
        model: opts.model || undefined,
        stream: true,
        onSpawn: (pid) => {
          states[i].pid = pid ?? 0;
        },
        onChunk: (chunk) => {
          if (i === 0) {
            if (!run1Streaming) {
              run1Streaming = true;
              states[0].status = "streaming";
              if (isTty) process.stdout.write("\r\x1b[2K");
              console.log(`${C.bold}${C.magenta}  Live Stream (Run #1 — Copilot authoring test case):${C.reset}`);
            }
            if (!run1Truncated) {
              const newlines = (chunk.match(/\n/g) ?? []).length;
              if (run1LinesShown + newlines <= maxPreviewLines) {
                process.stdout.write(`${C.dim}${chunk}${C.reset}`);
                run1LinesShown += newlines;
              } else {
                const parts = chunk.split("\n");
                const allowed = Math.max(0, maxPreviewLines - run1LinesShown);
                if (allowed > 0) {
                  process.stdout.write(`${C.dim}${parts.slice(0, allowed).join("\n")}\n${C.reset}`);
                }
                run1ExtraLines += parts.length - allowed;
                run1Truncated = true;
              }
            } else {
              run1ExtraLines += (chunk.match(/\n/g) ?? []).length;
            }
          } else {
            states[i].status = "streaming";
          }
        },
      }).then((r) => {
        states[i].status = "done";
        states[i].elapsedSec = r.durationMs / 1000;
        const out =
          r.exitCode !== 0 && !r.stdout
            ? `[CLI_ERROR exit=${r.exitCode} run=${i + 1}] ${r.stderr}`
            : r.stdout;
        const msg = `${C.green}✓ Run #${i + 1} (${states[i].elapsedSec.toFixed(1)}s)${C.reset}`;
        if (i === 0) {
          run1Finished = true;
          if (run1Truncated) {
            console.log(`${C.dim}  ... (+${run1ExtraLines} more lines — pass --verbose to print full JSON)${C.reset}`);
          } else {
            process.stdout.write("\n");
          }
          completedLogs.unshift(msg);
        } else {
          completedLogs.push(msg);
        }
        return out;
      })
    )
  );

  clearInterval(ticker);
  if (isTty) process.stdout.write("\r\x1b[2K");
  console.log(`  ${completedLogs.join("   ")}`);

  const durationMs = Date.now() - start;
  const record: StageRunRecord = {
    stageId: opts.stageId,
    stageTitle: opts.stageTitle,
    mode: "live",
    capturedAt: new Date().toISOString(),
    model: modelLabel,
    runsRequested: count,
    durationMs,
    outputs: results,
  };

  mkdirSync(LIVE_RUNS_DIR, { recursive: true });
  writeFileSync(livePath, JSON.stringify(record, null, 2) + "\n", "utf8");

  if (opts.record) {
    mkdirSync(CACHED_RUNS_DIR, { recursive: true });
    writeFileSync(cachedPath, JSON.stringify(record, null, 2) + "\n", "utf8");
  }

  return { record, summary: evaluateBatch(record.outputs) };
}

export function loadSavedStageRun(
  stageId: "stage0" | "stage1" | "stage2",
  preferCached = false
): StageRunRecord | null {
  const target = preferCached
    ? resolve(CACHED_RUNS_DIR, `${stageId}.json`)
    : resolve(LIVE_RUNS_DIR, `${stageId}.json`);
  if (!existsSync(target)) return null;
  const parsed = JSON.parse(readFileSync(target, "utf8")) as StageRunRecord;
  return preferCached ? { ...parsed, mode: "cached" } : parsed;
}

export function printStageOutputs(
  record: StageRunRecord,
  summary: BatchEvalSummary,
  nextCmd = "npm run eval"
) {
  const verbose = process.argv.includes("--verbose") || process.argv.includes("--full");
  const maxLines = verbose ? 999 : 8;
  const modeTag =
    record.mode === "cached"
      ? `${C.yellow}[CACHED REAL RUNS — ${record.capturedAt.slice(0, 10)}]${C.reset}`
      : `${C.green}[LIVE COPILOT CLI — ${(record.durationMs / 1000).toFixed(1)}s]${C.reset}`;

  console.log(`\n  ${modeTag}   ${C.dim}(Showing trimmed outputs from ${summary.totalRuns} independent Copilot runs — pass --verbose for full JSON)${C.reset}\n`);

  for (const r of summary.runs) {
    const formatted = r.parsed
      ? JSON.stringify(r.parsed, null, 2)
      : (record.outputs[r.runIndex - 1] ?? "").trim();
    const lines = formatted.split(/\r?\n/);
    const shown = lines.slice(0, maxLines);
    const remaining = Math.max(0, lines.length - shown.length);

    console.log(
      `  ${C.bold}${C.magenta}Run #${r.runIndex}${C.reset} ${C.dim}(${r.topLevelKeys.length} top-level keys: ${r.topLevelKeys.slice(0, 6).join(", ")}${r.topLevelKeys.length > 6 ? ", …" : ""})${C.reset}`
    );
    for (const line of shown) {
      console.log(`    ${C.dim}${line}${C.reset}`);
    }
    if (remaining > 0) {
      console.log(`    ${C.dim}... (+${remaining} more lines)${C.reset}`);
    }
    console.log("");
  }

  if (nextCmd) {
    printBox(
      [
        `${C.bold}SAVED:${C.reset} ${summary.totalRuns} Copilot outputs written to .harness-logs/runs/${record.stageId}.json`,
        `${C.bold}NEXT :${C.reset} ${C.cyan}${C.bold}${nextCmd}${C.reset} ${C.dim}(run eval to measure drift / policy compliance and get the next harness signal)${C.reset}`,
      ],
      C.cyan
    );
    console.log("");
  }
}

export function printDriftMatrix(summary: BatchEvalSummary, verbose = false) {
  const pad = (s: string, n: number) =>
    s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n, " ");

  console.log(
    `  ${C.bold}${C.yellow}DIAGNOSTIC · STRUCTURAL DRIFT (${summary.uniqueKeyShapes} incompatible JSON key shapes across ${summary.totalRuns} runs):${C.reset}`
  );
  const allKeys = Array.from(
    new Set(summary.runs.flatMap((r) => r.topLevelKeys))
  ).sort();
  const driftingKeys = allKeys.filter(
    (k) => summary.runs.filter((r) => r.topLevelKeys.includes(k)).length < summary.runs.length
  );
  const consistentKeys = allKeys.filter(
    (k) => summary.runs.filter((r) => r.topLevelKeys.includes(k)).length === summary.runs.length
  );
  const orderedKeys = [...driftingKeys, ...consistentKeys];
  const shownKeys = verbose ? orderedKeys : orderedKeys.slice(0, 8);

  const header =
    `  ${C.bold}${pad("JSON Key", 22)}` +
    summary.runs.map((r) => ` | ${pad(`Run #${r.runIndex}`, 10)}`).join("") +
    C.reset;
  console.log(header);
  console.log("  " + "-".repeat(22 + summary.runs.length * 13));

  for (const key of shownKeys) {
    const presentCount = summary.runs.filter((r) => r.topLevelKeys.includes(key)).length;
    const consistent = presentCount === summary.runs.length;
    const keyCell = consistent
      ? `${C.green}${pad(key, 22)}${C.reset}`
      : `${C.yellow}${pad(key, 22)}${C.reset}`;
    const cells = summary.runs
      .map((r) => {
        const has = r.topLevelKeys.includes(key);
        if (has) {
          return ` | ${consistent ? C.green : C.yellow}${pad("✓ present", 10)}${C.reset}`;
        }
        return ` | ${C.red}${pad("✗ missing", 10)}${C.reset}`;
      })
      .join("");
    console.log(`  ${keyCell}${cells}`);
  }
  if (orderedKeys.length > shownKeys.length) {
    console.log(
      `  ${C.dim}(+${orderedKeys.length - shownKeys.length} more keys — pass --verbose to inspect all)${C.reset}`
    );
  }
  console.log("");
}

export function printGroundTruthMatrix(summary: BatchEvalSummary) {
  const pad = (s: string, n: number) =>
    s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n, " ");
  const { policy, endpointSpec } = loadGroundTruth("invoices");
  const colW = 19;

  console.log(
    `  ${C.bold}${C.cyan}DIAGNOSTIC · CONTRACT VALUES vs. GROUND TRUTH (api-spec.json + test-policy.json):${C.reset}`
  );
  const header =
    `  ${C.bold}${pad("Contract Field", 17)} | ${pad("GROUND TRUTH", 21)}` +
    summary.runs.map((r) => ` | ${pad(`Run #${r.runIndex}`, colW)}`).join("") +
    C.reset;
  console.log(header);
  console.log("  " + "-".repeat(41 + summary.runs.length * (colW + 3)));

  const rows: Array<{
    label: string;
    expected: string;
    getVal: (p: Record<string, unknown> | null) => string;
    matches: (p: Record<string, unknown> | null) => boolean;
  }> = [
    {
      label: "endpoint",
      expected: endpointSpec.endpoint,
      getVal: (p) => String(p?.endpoint ?? "—"),
      matches: (p) => p?.endpoint === endpointSpec.endpoint,
    },
    {
      label: "expectedStatus",
      expected: String(endpointSpec.expectedStatus),
      getVal: (p) => String(p?.expectedStatus ?? "—"),
      matches: (p) => p?.expectedStatus === endpointSpec.expectedStatus,
    },
    {
      label: "requiredFields",
      expected: endpointSpec.requiredFields.join(","),
      getVal: (p) => (Array.isArray(p?.requiredFields) ? p.requiredFields.join(",") : "—"),
      matches: (p) => {
        const actual = Array.isArray(p?.requiredFields)
          ? [...p.requiredFields].map(String).sort()
          : [];
        return JSON.stringify(actual) === JSON.stringify([...endpointSpec.requiredFields].sort());
      },
    },
    {
      label: "allowSilentRetry",
      expected: String(policy.allowSilentRetry),
      getVal: (p) => String((p?.policy as Record<string, unknown> | undefined)?.allowSilentRetry ?? "—"),
      matches: (p) =>
        (p?.policy as Record<string, unknown> | undefined)?.allowSilentRetry === policy.allowSilentRetry,
    },
    {
      label: "maxLatencyMs",
      expected: `${policy.maxLatencyMs}`,
      getVal: (p) => String((p?.policy as Record<string, unknown> | undefined)?.maxLatencyMs ?? "—"),
      matches: (p) =>
        (p?.policy as Record<string, unknown> | undefined)?.maxLatencyMs === policy.maxLatencyMs,
    },
  ];

  for (const row of rows) {
    const cells = summary.runs
      .map((r) => {
        const v = row.getVal(r.parsed);
        const ok = row.matches(r.parsed);
        const display = `${ok ? "✓" : "✗"} ${v}`;
        return ` | ${ok ? C.green : C.red}${pad(display, colW)}${C.reset}`;
      })
      .join("");
    console.log(`  ${pad(row.label, 17)} | ${C.cyan}${pad(row.expected, 21)}${C.reset}${cells}`);
  }
  console.log("");
}

export function printStageReport(
  record: StageRunRecord,
  summary: BatchEvalSummary,
  takeaway: string,
  nextCmd?: string
) {
  const verbose = process.argv.includes("--verbose") || process.argv.includes("--full");
  const modeTag =
    record.mode === "cached"
      ? `${C.yellow}[CACHED REAL RUNS — ${record.capturedAt.slice(0, 10)}]${C.reset}`
      : `${C.green}[LIVE COPILOT CLI — ${(record.durationMs / 1000).toFixed(1)}s]${C.reset}`;

  const pad = (s: string, n: number) =>
    s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n, " ");

  console.log(`\n  ${modeTag}\n`);

  // Single high-signal visual per stage (no duplicate summary table)
  if (summary.structuralDrift && summary.validJsonCount > 0) {
    console.log(
      `  ${C.bold}${C.yellow}STRUCTURAL DRIFT — Same prompt, ${summary.uniqueKeyShapes} incompatible JSON key shapes:${C.reset}`
    );
    const allKeys = Array.from(
      new Set(summary.runs.flatMap((r) => r.topLevelKeys))
    ).sort();
    // Put drifting keys first so the contrast pops immediately
    const driftingKeys = allKeys.filter(
      (k) => summary.runs.filter((r) => r.topLevelKeys.includes(k)).length < summary.runs.length
    );
    const consistentKeys = allKeys.filter(
      (k) => summary.runs.filter((r) => r.topLevelKeys.includes(k)).length === summary.runs.length
    );
    const orderedKeys = [...driftingKeys, ...consistentKeys];
    const shownKeys = verbose ? orderedKeys : orderedKeys.slice(0, 9);

    const header =
      `  ${C.bold}${pad("JSON Key", 22)}` +
      summary.runs.map((r) => ` | ${pad(`Run #${r.runIndex}`, 10)}`).join("") +
      C.reset;
    console.log(header);
    console.log("  " + "-".repeat(22 + summary.runs.length * 13));

    for (const key of shownKeys) {
      const presentCount = summary.runs.filter((r) => r.topLevelKeys.includes(key)).length;
      const consistent = presentCount === summary.runs.length;
      const keyCell = consistent
        ? `${C.green}${pad(key, 22)}${C.reset}`
        : `${C.yellow}${pad(key, 22)}${C.reset}`;
      const cells = summary.runs
        .map((r) => {
          const has = r.topLevelKeys.includes(key);
          if (has) {
            return ` | ${consistent ? C.green : C.yellow}${pad("✓ present", 10)}${C.reset}`;
          }
          return ` | ${C.red}${pad("✗ missing", 10)}${C.reset}`;
        })
        .join("");
      console.log(`  ${keyCell}${cells}`);
    }
    if (orderedKeys.length > shownKeys.length) {
      console.log(
        `  ${C.dim}(+${orderedKeys.length - shownKeys.length} more keys — pass --verbose to inspect all)${C.reset}`
      );
    }
    console.log("");
  } else if (summary.schemaValidCount > 0) {
    const { policy, endpointSpec } = loadGroundTruth("invoices");
    const colW = 19;
    console.log(
      `  ${C.bold}${C.cyan}CONTRACT VALUES vs. GROUND TRUTH (config/api-spec.json + config/test-policy.json):${C.reset}`
    );
    const header =
      `  ${C.bold}${pad("Contract Field", 17)} | ${pad("GROUND TRUTH", 21)}` +
      summary.runs.map((r) => ` | ${pad(`Run #${r.runIndex}`, colW)}`).join("") +
      C.reset;
    console.log(header);
    console.log("  " + "-".repeat(41 + summary.runs.length * (colW + 3)));

    const rows: Array<{
      label: string;
      expected: string;
      getVal: (p: Record<string, unknown> | null) => string;
      matches: (p: Record<string, unknown> | null) => boolean;
    }> = [
      {
        label: "endpoint",
        expected: endpointSpec.endpoint,
        getVal: (p) => String(p?.endpoint ?? "—"),
        matches: (p) => p?.endpoint === endpointSpec.endpoint,
      },
      {
        label: "expectedStatus",
        expected: String(endpointSpec.expectedStatus),
        getVal: (p) => String(p?.expectedStatus ?? "—"),
        matches: (p) => p?.expectedStatus === endpointSpec.expectedStatus,
      },
      {
        label: "requiredFields",
        expected: endpointSpec.requiredFields.join(","),
        getVal: (p) => (Array.isArray(p?.requiredFields) ? p.requiredFields.join(",") : "—"),
        matches: (p) => {
          const actual = Array.isArray(p?.requiredFields)
            ? [...p.requiredFields].map(String).sort()
            : [];
          return JSON.stringify(actual) === JSON.stringify([...endpointSpec.requiredFields].sort());
        },
      },
      {
        label: "allowSilentRetry",
        expected: String(policy.allowSilentRetry),
        getVal: (p) => String((p?.policy as Record<string, unknown> | undefined)?.allowSilentRetry ?? "—"),
        matches: (p) =>
          (p?.policy as Record<string, unknown> | undefined)?.allowSilentRetry === policy.allowSilentRetry,
      },
      {
        label: "maxLatencyMs",
        expected: `${policy.maxLatencyMs}`,
        getVal: (p) => String((p?.policy as Record<string, unknown> | undefined)?.maxLatencyMs ?? "—"),
        matches: (p) =>
          (p?.policy as Record<string, unknown> | undefined)?.maxLatencyMs === policy.maxLatencyMs,
      },
    ];

    for (const row of rows) {
      const cells = summary.runs
        .map((r) => {
          const v = row.getVal(r.parsed);
          const ok = row.matches(r.parsed);
          const display = `${ok ? "✓" : "✗"} ${v}`;
          return ` | ${ok ? C.green : C.red}${pad(display, colW)}${C.reset}`;
        })
        .join("");
      console.log(`  ${pad(row.label, 17)} | ${C.cyan}${pad(row.expected, 21)}${C.reset}${cells}`);
    }
    console.log("");
  }

  if (verbose) {
    for (const r of summary.runs) {
      console.log(`${C.bold}--- Full JSON Output: Run #${r.runIndex} ---${C.reset}`);
      console.log(
        r.parsed ? JSON.stringify(r.parsed, null, 2) : record.outputs[r.runIndex - 1]
      );
      console.log("");
    }
  }

  const pct = (n: number) => `${n}/${summary.totalRuns} (${Math.round((n / summary.totalRuns) * 100)}%)`;
  const driftBadge =
    summary.validJsonCount === 0
      ? `${C.red}${C.bold}INVALID JSON${C.reset}`
      : summary.structuralDrift
        ? `${C.red}${C.bold}${summary.uniqueKeyShapes} distinct shapes${C.reset}`
        : `${C.green}${C.bold}0 drift${C.reset}`;
  const schemaBadge = `${summary.schemaValidCount === summary.totalRuns ? C.green : C.red}${C.bold}${pct(summary.schemaValidCount)}${C.reset}`;
  const policyBadge = `${summary.policyGroundedCount === summary.totalRuns ? C.green : C.red}${C.bold}${pct(summary.policyGroundedCount)}${C.reset}`;

  console.log(`  ${C.bold}SCORE:${C.reset}  Drift = ${driftBadge}   |   TC Schema = ${schemaBadge}   |   Grounded & Policy = ${policyBadge}\n`);

  const boxColor =
    summary.policyGroundedCount === summary.totalRuns
      ? C.green
      : summary.schemaValidCount === summary.totalRuns
        ? C.yellow
        : C.red;

  const boxLines = [`${C.bold}TAKEAWAY:${C.reset} ${takeaway}`];
  if (nextCmd) boxLines.push(`${C.dim}NEXT    :${C.reset} ${C.bold}${nextCmd}${C.reset}`);
  printBox(boxLines, boxColor);
  console.log("");
}
