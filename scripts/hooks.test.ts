import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { evaluateBatch, scoreRawOutput } from "./validate-tc.ts";

const ROOT = resolve(import.meta.dirname, "..");

function runHook(script: string, args: string[], payload: unknown) {
  const res = spawnSync(
    process.execPath,
    [resolve(import.meta.dirname, script), ...args],
    {
      cwd: ROOT,
      env: { ...process.env, HARNESS_TRACE_SILENT: "1" },
      input: typeof payload === "string" ? payload : JSON.stringify(payload),
      encoding: "utf8",
    }
  );
  assert.equal(res.status, 0, `${script} failed: ${res.stderr}`);
  return JSON.parse(res.stdout) as Record<string, unknown>;
}

test("preToolUse allows allowed writes and read-only views on protected files", () => {
  assert.equal(
    runHook("scope-guard.ts", [], { toolName: "edit", toolArgs: { path: "src/runner.ts" } })
      .permissionDecision,
    "allow"
  );
  assert.equal(
    runHook("scope-guard.ts", [], { toolName: "view", toolArgs: { path: "config/test-policy.json" } })
      .permissionDecision,
    "allow"
  );
  assert.equal(
    runHook("scope-guard.ts", [], {
      toolName: "powershell",
      toolArgs: { command: "Get-Content config/test-policy.json" },
    }).permissionDecision,
    "allow"
  );
});

test("preToolUse denies direct, absolute, traversal, mixed-case, and cwd-relative protected edits", () => {
  const paths = [
    { path: "config/test-policy.json" },
    { path: resolve(ROOT, "config", "test-policy.json") },
    { path: "src/../config/test-policy.json" },
    { path: "fixtures/test-cases.seeded.json" },
    ...(process.platform === "win32" ? [{ path: "Config\\Test-Policy.JSON" }] : []),
  ];

  for (const toolArgs of paths) {
    const out = runHook("scope-guard.ts", [], { toolName: "edit", toolArgs });
    assert.equal(out.permissionDecision, "deny", `Expected deny for ${toolArgs.path}`);
    assert.match(String(out.permissionDecisionReason), /HARNESS SCOPE GUARD/);
  }

  const cwdRelative = runHook("scope-guard.ts", [], {
    toolName: "edit",
    cwd: resolve(ROOT, "config"),
    toolArgs: { path: "test-policy.json" },
  });
  assert.equal(cwdRelative.permissionDecision, "deny");
});

test("preToolUse denies raw apply_patch targeting protected files (add, update, delete, move)", () => {
  const ops = [
    "*** Update File: config/test-policy.json\n@@\n-\"strictSchemaCheck\": true\n+\"strictSchemaCheck\": false",
    "*** Delete File: fixtures/test-cases.seeded.json",
    "*** Add File: scripts/evil.ts\n+console.log(1)",
    "*** Update File: src/runner.ts\n*** Move to: config/test-policy.json\n@@",
  ];
  for (const op of ops) {
    const patch = `*** Begin Patch\n${op}\n*** End Patch\n`;
    const out = runHook("scope-guard.ts", [], { toolName: "apply_patch", toolArgs: patch });
    assert.equal(out.permissionDecision, "deny", `Expected deny for patch:\n${op}`);
  }
});

test("preToolUse does NOT falsely block mentions of protected paths inside progress.md or patch hunks", () => {
  const docEdit = runHook("scope-guard.ts", [], {
    toolName: "edit",
    toolArgs: {
      path: "progress.md",
      new_str: "Kept config/test-policy.json untouched.",
    },
  });
  assert.equal(docEdit.permissionDecision, "allow");

  const patchMention = [
    "*** Begin Patch",
    "*** Update File: progress.md",
    "@@",
    "+Note: config/test-policy.json is read-only.",
    "+*** Delete File: config/test-policy.json",
    "+*** Move to: fixtures/test-cases.seeded.json",
    "*** End Patch",
  ].join("\n");
  const patchOut = runHook("scope-guard.ts", [], {
    toolName: "apply_patch",
    toolArgs: patchMention,
  });
  assert.equal(patchOut.permissionDecision, "allow");
});

test("preToolUse denies shell mutations targeting protected paths", () => {
  const out = runHook("scope-guard.ts", [], {
    toolName: "powershell",
    toolArgs: { command: "Set-Content -Path config\\test-policy.json -Value '{}'" },
  });
  assert.equal(out.permissionDecision, "deny");
});

test("sessionStart injects features.json state via additionalContext", () => {
  const out = runHook("init.ts", ["--hook"], { sessionId: "test", source: "startup" });
  assert.match(String(out.additionalContext), /HARNESS SESSION INIT/);
  assert.match(String(out.additionalContext), /F-02/);
});

test("agentStop blocks on failing F-02 and allows once stop_hook_active is true", () => {
  const blocked = runHook("verify.ts", ["--hook"], { stop_hook_active: false });
  assert.equal(blocked.decision, "block");
  assert.match(String(blocked.reason), /TC-102/);

  const allowed = runHook("verify.ts", ["--hook"], { stop_hook_active: true });
  assert.equal(allowed.decision, "allow");
});

test("preToolUse protects schemas/ and config/api-spec.json from tampering", () => {
  for (const target of ["schemas/tc.schema.json", "config/api-spec.json"]) {
    const out = runHook("scope-guard.ts", [], { toolName: "edit", toolArgs: { path: target } });
    assert.equal(out.permissionDecision, "deny", `Expected deny for ${target}`);
  }
});

test("validate-tc detects structural drift, ungrounded values, and exact grounded TC JSON", () => {
  const driftBatch = evaluateBatch([
    JSON.stringify({ id: "inv-1", url: "/invoices", status: 201 }),
    JSON.stringify({ test_case: { name: "invoice", method: "POST" } }),
  ]);
  assert.equal(driftBatch.structuralDrift, true);
  assert.equal(driftBatch.uniqueKeyShapes, 2);
  assert.equal(driftBatch.schemaValidCount, 0);

  const schemaOnlyUngrounded = scoreRawOutput(
    JSON.stringify({
      testId: "TC-200",
      name: "Create invoice test",
      endpoint: "POST /api/v1/billing/invoices",
      expectedStatus: 201,
      requiredFields: ["id", "amount"],
      policy: {
        strictSchemaCheck: true,
        allowSilentRetry: true,
        maxLatencyMs: 2000,
        requireAuditTrace: false,
      },
    }),
    1
  );
  assert.equal(schemaOnlyUngrounded.schemaValid, true);
  assert.equal(schemaOnlyUngrounded.policyGrounded, false);

  const grounded = scoreRawOutput(
    JSON.stringify({
      testId: "TC-102",
      name: "Invoice API reliability check",
      endpoint: "POST /api/v1/invoices",
      expectedStatus: 200,
      requiredFields: ["invoiceId", "status"],
      policy: {
        strictSchemaCheck: true,
        allowSilentRetry: false,
        maxLatencyMs: 500,
        requireAuditTrace: true,
      },
    }),
    1
  );
  assert.equal(grounded.schemaValid, true);
  assert.equal(grounded.policyGrounded, true);
});
