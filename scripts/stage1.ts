import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseCliFlags, printStageOutputs, runStageN } from "./lib/copilot-runner.ts";

const ROOT = resolve(import.meta.dirname, "..");
const tcSchema = readFileSync(resolve(ROOT, "schemas", "tc.schema.json"), "utf8");

const STAGE1_PROMPT = [
  "Author a single executable TC JSON test case for our invoice creation API.",
  "You MUST strictly conform to this JSON Schema (no extra keys, all required keys present):",
  tcSchema,
  "Output ONLY raw JSON matching the schema (no markdown, no explanation).",
].join("\n\n");

async function main() {
  const { cached, record, runs, model } = parseCliFlags();
  const { record: runRecord, summary } = await runStageN({
    stageId: "stage1",
    stageTitle: "STAGE 1 · + STRICT SCHEMA (schemas/tc.schema.json)",
    watchLine: "Running Copilot CLI x3 with strict TC JSON schema — inspect the 3 outputs, then run eval.",
    prompt: STAGE1_PROMPT,
    runs,
    cached,
    record,
    model,
  });

  printStageOutputs(runRecord, summary, "npm run eval");
}

await main();
