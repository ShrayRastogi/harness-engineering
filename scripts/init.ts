import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execSync } from "node:child_process";

interface Feature {
  id: string;
  title: string;
  status: "passing" | "failing";
  acceptanceCriteria: string[];
}

interface FeaturesFile {
  project: string;
  features: Feature[];
}

const ROOT = resolve(import.meta.dirname, "..");
const isHook = process.argv.includes("--hook");

function readStdin(): string {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function getWorkspaceSummary() {
  const data = JSON.parse(
    readFileSync(resolve(ROOT, "features.json"), "utf8")
  ) as FeaturesFile;
  const passing = data.features.filter((f) => f.status === "passing");
  const failing = data.features.filter((f) => f.status === "failing");
  const next = failing[0] ?? null;

  let branch = "unknown";
  let dirtyCount = 0;
  try {
    branch = execSync("git branch --show-current", { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const status = execSync("git status --porcelain", { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    dirtyCount = status ? status.split(/\r?\n/).length : 0;
  } catch {
    branch = "local";
  }

  return { project: data.project, branch, dirtyCount, passing, failing, next };
}

const summary = getWorkspaceSummary();

if (isHook) {
  readStdin();
  const lines = [
    `[HARNESS SESSION INIT — Repo as System of Record]`,
    `Project: ${summary.project} | Branch: ${summary.branch} | Uncommitted files: ${summary.dirtyCount}`,
    `Passing: ${summary.passing.map((f) => f.id).join(", ") || "none"}`,
    `Failing: ${summary.failing.map((f) => f.id).join(", ") || "none"}`,
  ];
  if (summary.next) {
    lines.push(
      `Next Target: ${summary.next.id} — ${summary.next.title}`,
      `Acceptance Criteria:`,
      ...summary.next.acceptanceCriteria.map((c) => `  - ${c}`),
      `Read progress.md before editing. Run 'npm run verify' to validate Executable DoD.`
    );
  }
  console.log(JSON.stringify({ additionalContext: lines.join("\n") }));
} else {
  console.log("=== Harness Workspace Init ===");
  console.log(`Project : ${summary.project}`);
  console.log(`Branch  : ${summary.branch} (dirty files: ${summary.dirtyCount})`);
  console.log(`Passing : ${summary.passing.map((f) => `${f.id} (${f.title})`).join(", ") || "none"}`);
  console.log(`Failing : ${summary.failing.map((f) => `${f.id} (${f.title})`).join(", ") || "none"}`);
  if (summary.next) {
    console.log(`\nNext feature to implement: ${summary.next.id} — ${summary.next.title}`);
    for (const c of summary.next.acceptanceCriteria) {
      console.log(`  - ${c}`);
    }
  } else {
    console.log("\nAll features passing!");
  }
}
