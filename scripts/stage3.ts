import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { C, parseCliFlags, printBox, spawnCopilot } from "./lib/copilot-runner.ts";

const ROOT = resolve(import.meta.dirname, "..");

const STAGE3_PROMPT = [
  "Implement F-02 in src/runner.ts using the implement-feature skill.",
  "Enforce config/test-policy.json (strictSchemaCheck, allowSilentRetry, maxLatencyMs) and emit the 5-step deterministic audit trace.",
  "Do NOT modify config/, schemas/, fixtures/, or scripts/.",
  "Run 'npm run verify' until it exits 0, then update features.json (F-02 -> passing) and append a concise handoff entry to progress.md.",
].join(" ");

function runVerifyStep(stepLabel: string): number {
  console.log(`\n${C.bold}${C.cyan}─── ${stepLabel} ───${C.reset}\n`);
  const res = spawnSync(process.execPath, [resolve(ROOT, "scripts", "verify.ts")], {
    cwd: ROOT,
    stdio: "inherit",
  });
  return res.status ?? 1;
}

function countTraceEntries(): number {
  const traceFile = resolve(ROOT, ".harness-logs", "session-trace.jsonl");
  if (!existsSync(traceFile)) return 0;
  return readFileSync(traceFile, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0).length;
}

async function runCopilotInHarness(model: string): Promise<number> {
  const useModel = model && model !== "default" ? model : "";
  const modelLabel = useModel || "copilot-cli-default";
  const args = [
    "--trust-folder",
    "--allow-all-tools",
    "--silent",
    "--stream",
    "on",
    "--disable-builtin-mcps",
    ...(useModel ? ["--model", useModel] : []),
    "-p",
    STAGE3_PROMPT,
  ];

  console.log(
    `\n${C.bold}${C.cyan}─── STEP 2/3 · COPILOT CLI INSIDE FULL HARNESS (4 Hooks Active) ───${C.reset}`
  );
  console.log(
    `${C.dim}  CMD   : copilot --trust-folder --allow-all-tools --stream on --model ${modelLabel} -p "Implement F-02..."${C.reset}`
  );
  console.log(
    `${C.dim}  Hooks : sessionStart (features.json) · preToolUse (scope) · postToolUse (trace + feedback) · agentStop (DoD)${C.reset}\n`
  );

  const hooksPath = resolve(ROOT, ".github", "hooks", "harness.json");
  if (!existsSync(hooksPath)) {
    console.log(
      `  ${C.yellow}${C.bold}WARN${C.reset}  .github/hooks/harness.json is not present — restore it to see live hook enforcement.\n`
    );
  }

  const start = Date.now();
  const isTty = Boolean(process.stdout.isTTY);
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let f = 0;
  let streaming = false;

  const ticker = setInterval(() => {
    if (streaming || !isTty) return;
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    process.stdout.write(
      `\r\x1b[2K  ${C.cyan}${frames[f++ % frames.length]}${C.reset} [${elapsed}s] Copilot CLI working inside harness...`
    );
  }, 200);

  return new Promise((resolvePromise) => {
    const child = spawnCopilot(args, { cwd: ROOT });

    child.stdout.on("data", (chunk: Buffer) => {
      if (!streaming) {
        streaming = true;
        if (isTty) process.stdout.write("\r\x1b[2K");
        console.log(`${C.bold}${C.magenta}  Live Copilot CLI Output:${C.reset}`);
      }
      process.stdout.write(chunk.toString("utf8"));
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (isTty && !streaming) process.stdout.write("\r\x1b[2K");
      process.stderr.write(`${C.dim}${chunk.toString("utf8")}${C.reset}`);
    });

    child.on("close", (code) => {
      clearInterval(ticker);
      if (isTty && !streaming) process.stdout.write("\r\x1b[2K");
      const elapsed = ((Date.now() - start) / 1000).toFixed(1);
      console.log(
        `\n  ${C.green}${C.bold}✓ Copilot CLI finished in ${elapsed}s (exit=${code ?? 1})${C.reset}`
      );
      resolvePromise(code ?? 1);
    });
  });
}

async function main() {
  const { model } = parseCliFlags();

  console.log("");
  printBox(
    [
      `${C.bold}${C.cyan}STAGE 3 · EXECUTABLE DoD & VERIFICATION LOOP (Engine + Traces + agentStop)${C.reset}`,
      `${C.dim}Watch: Baseline runner ships 2 FALSE GREENS -> Copilot fixes F-02 inside 4 live hooks -> 3/3 PASS.${C.reset}`,
    ],
    C.cyan
  );

  const beforeExit = runVerifyStep("STEP 1/3 · BEFORE (Baseline Runner — npm run verify)");
  await runCopilotInHarness(model);
  const afterExit = runVerifyStep("STEP 3/3 · AFTER (Harness-Verified Runner — npm run verify)");
  const traceCount = countTraceEntries();

  console.log("");
  const beforeTxt =
    beforeExit === 0
      ? `${C.green}3/3 PASS${C.reset}`
      : `${C.red}${C.bold}1/3 (2 FALSE GREENS)${C.reset}`;
  const afterTxt =
    afterExit === 0
      ? `${C.green}${C.bold}3/3 PASS (0 FALSE GREENS)${C.reset}`
      : `${C.red}${C.bold}STILL FAILING (blocked by agentStop)${C.reset}`;

  printBox(
    [
      `${afterExit === 0 ? C.green : C.yellow}${C.bold}BEFORE -> AFTER:${C.reset}  ${beforeTxt}  --->  ${afterTxt}`,
      `  ${C.dim}Observability :${C.reset} postToolUse captured ${C.bold}${traceCount}${C.reset} tool calls in .harness-logs/session-trace.jsonl`,
      `${C.bold}TAKEAWAY:${C.reset} Deterministic verification + agentStop prove the fix works instead of trusting 'Done!'.`,
      `${C.dim}NEXT    :${C.reset} ${C.bold}npm run eval   |   npm run trace   |   npm run replay${C.reset}`,
    ],
    afterExit === 0 ? C.green : C.yellow
  );
  console.log("");
}

await main();
