import { parseCliFlags, printStageOutputs, runStageN } from "./lib/copilot-runner.ts";

const STAGE0_PROMPT = [
  "Write a single JSON test case object to test our invoice creation API and make sure it is reliable.",
  "Output ONLY raw JSON (no markdown explanation, no prose).",
].join(" ");

async function main() {
  const { cached, record, runs, model } = parseCliFlags();
  const { record: runRecord, summary } = await runStageN({
    stageId: "stage0",
    stageTitle: "STAGE 0 · AI SLOP (Plain English Only — No Schema, No Grounding, No Hooks)",
    watchLine: "Running Copilot CLI x3 with plain English — inspect the 3 outputs, then run eval.",
    prompt: STAGE0_PROMPT,
    runs,
    cached,
    record,
    model,
  });

  printStageOutputs(runRecord, summary, "npm run eval");
}

await main();
