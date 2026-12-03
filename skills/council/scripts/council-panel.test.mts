import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { writeRepoConfig } from "./council-config.mts";
import {
  AGY_READ_ONLY_SETTINGS,
  HARNESS_SPECS,
  main,
  parseAgyOutput,
  parseClaudeOutput,
  parseCodexRuntimeHeader,
  parseT3Capabilities,
  resolvePanelSlots,
  runPanel,
  validateT3Capabilities,
  type T3Capabilities,
} from "./council-panel.mts";

const temps: string[] = [];
after(async () => {
  for (const dir of temps) await rm(dir, { recursive: true, force: true });
});

async function makeTemp(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

test("resolvePanelSlots selects other harnesses in multi mode and repeats when only 1 harness remains", () => {
  const allThree = { mode: "multi" as const, harnesses: ["codex", "claude", "antigravity"] as const };

  assert.deepEqual(
    resolvePanelSlots({ mode: allThree.mode, harnesses: [...allThree.harnesses] }, "codex").map((s) => [s.slotId, s.harness, s.model, s.effort, s.lens]),
    [
      ["claude", "claude", "claude-opus-5-5", "medium", "full"],
      ["antigravity", "antigravity", "gemini-4-neon", "medium", "full"],
    ],
  );
  assert.deepEqual(
    resolvePanelSlots({ mode: allThree.mode, harnesses: [...allThree.harnesses] }, "claude").map((s) => [s.slotId, s.harness, s.model, s.effort, s.lens]),
    [
      ["codex", "codex", "gpt-6.2-sol", "medium", "full"],
      ["antigravity", "antigravity", "gemini-4-neon", "medium", "full"],
    ],
  );
  assert.deepEqual(
    resolvePanelSlots({ mode: allThree.mode, harnesses: [...allThree.harnesses] }, "antigravity").map((s) => [s.slotId, s.harness, s.model, s.effort, s.lens]),
    [
      ["codex", "codex", "gpt-6.2-sol", "medium", "full"],
      ["claude", "claude", "claude-opus-5-5", "medium", "full"],
    ],
  );

  assert.deepEqual(
    resolvePanelSlots({ mode: "multi", harnesses: ["codex", "claude"] }, "codex").map((s) => [s.slotId, s.harness, s.lens]),
    [
      ["claude-spec", "claude", "spec"],
      ["claude-standards", "claude", "standards"],
    ],
  );
  assert.deepEqual(
    resolvePanelSlots({ mode: "multi", harnesses: ["codex", "claude"] }, "antigravity").map((s) => [s.slotId, s.harness, s.lens]),
    [
      ["codex", "codex", "full"],
      ["claude", "claude", "full"],
    ],
  );
  assert.deepEqual(
    resolvePanelSlots({ mode: "single", harnesses: [] }, "claude").map((s) => [s.slotId, s.harness, s.model, s.lens]),
    [
      ["claude-spec", "claude", "claude-opus-5-5", "spec"],
      ["claude-standards", "claude", "claude-opus-5-5", "standards"],
    ],
  );
});

test("validateT3Capabilities fails closed on malformed JSON, missing options, or disabled providers", () => {
  const slots = resolvePanelSlots({ mode: "multi", harnesses: ["codex", "claude", "antigravity"] }, "codex");
  const fullCaps: T3Capabilities = {
    providers: [
      {
        providerInstanceId: "claudeAgent",
        canRunChildTask: true,
        canRunCrossProviderChildTask: true,
        omittedModels: 0,
        constraints: [],
        models: [{ id: "claude-opus-5-5", options: [{ id: "effort", values: ["low", "medium", "high"] }] }],
      },
      {
        providerInstanceId: "antigravity",
        canRunChildTask: true,
        canRunCrossProviderChildTask: true,
        omittedModels: 0,
        constraints: [],
        models: [{ id: "gemini-4-neon", options: [{ id: "thought_level", values: ["low", "medium", "high"] }] }],
      },
    ],
  };
  const ok = validateT3Capabilities(slots, "codex", fullCaps);
  assert.equal(ok.ready, true);
  assert.equal(ok.available.length, 2);

  assert.throws(() => parseT3Capabilities(null), /providers array/);
  assert.throws(() => parseT3Capabilities({ providers: {} }), /providers array/);
  assert.throws(() => parseT3Capabilities({ providers: [{ providerInstanceId: "codex", models: null }] }), /non-array models/);

  // Missing required option key fails closed.
  const missingOption = validateT3Capabilities(slots, "codex", {
    providers: [
      fullCaps.providers[0]!,
      {
        providerInstanceId: "antigravity",
        canRunChildTask: true,
        canRunCrossProviderChildTask: true,
        models: [{ id: "gemini-4-neon", options: [{ id: "other", values: ["medium"] }] }],
      },
    ],
  });
  assert.equal(missingOption.ready, false);
  assert.equal(missingOption.unavailable[0]?.harness, "antigravity");
  assert.match(missingOption.unavailable[0]?.reason ?? "", /thought_level=medium/);

  // Non-numeric omittedModels must not bypass model check.
  const fakeOmitted = validateT3Capabilities(slots, "codex", {
    providers: [
      fullCaps.providers[0]!,
      {
        providerInstanceId: "antigravity",
        canRunChildTask: true,
        canRunCrossProviderChildTask: true,
        omittedModels: "1",
        models: [],
      },
    ],
  });
  assert.equal(fakeOmitted.ready, false);
  assert.equal(fakeOmitted.unavailable[0]?.harness, "antigravity");
});

test("CLI output parsers fail closed on unconfirmed Claude model and extract review text", () => {
  const claudeOk = parseClaudeOutput(
    JSON.stringify({
      is_error: false,
      result: "C1 PASS",
      session_id: "sess-1",
      modelUsage: { "claude-opus-5-5": { inputTokens: 10 }, "claude-haiku-5-5": { inputTokens: 1 } },
    }),
    HARNESS_SPECS.claude.model,
  );
  assert.equal(claudeOk.review, "C1 PASS");
  assert.equal(claudeOk.confirmedModel, "claude-opus-5-5");

  assert.throws(
    () => parseClaudeOutput(JSON.stringify({ is_error: false, result: "ok" }), "claude-opus-5-5"),
    /did not emit modelUsage/,
  );
  assert.throws(
    () => parseClaudeOutput(JSON.stringify({ is_error: false, result: "ok", modelUsage: {} }), "claude-opus-5-5"),
    /did not confirm model claude-opus-5-5/,
  );
  assert.throws(
    () => parseClaudeOutput(JSON.stringify({ is_error: false, result: "ok", modelUsage: { "claude-sonnet-5-5": {} } }), "claude-opus-5-5"),
    /did not confirm model claude-opus-5-5/,
  );

  const agyOk = parseAgyOutput(JSON.stringify({ conversation_id: "conv-1", status: "SUCCESS", response: "C1 PASS\n" }));
  assert.equal(agyOk.review, "C1 PASS");
  assert.equal(agyOk.sessionId, "conv-1");
  assert.throws(() => parseAgyOutput(JSON.stringify({ status: "ERROR", response: "" })), /status: ERROR/);

  const codexHeader = parseCodexRuntimeHeader(
    "Reading prompt from stdin...\nOpenAI Codex v0.1.0\n--------\nmodel: gpt-6.2-sol\nreasoning effort: medium\nsandbox: read-only\napproval: never\nsession id: abc-123\n--------\n",
  );
  assert.equal(codexHeader?.get("model"), "gpt-6.2-sol");
  assert.equal(codexHeader?.get("reasoning effort"), "medium");
  assert.equal(codexHeader?.get("sandbox"), "read-only");

  assert.ok(AGY_READ_ONLY_SETTINGS.permissions.deny.includes("write_file(*)"));
  assert.ok(AGY_READ_ONLY_SETTINGS.permissions.deny.includes("edit_file(*)"));
  assert.ok(AGY_READ_ONLY_SETTINGS.permissions.deny.includes("run_command(*)"));
  assert.ok(!AGY_READ_ONLY_SETTINGS.permissions.allow.some((rule) => /write|edit|delete|command|subagent/i.test(rule)));
});

test("runPanel exposes only evidence subdir, rejects symlinked roundDir, and pre-reserves slots before execution", async () => {
  const base = await makeTemp("council-run-");
  const repo = path.join(base, "repo");
  const artifacts = path.join(base, "artifacts");
  const runDir = path.join(artifacts, "council", "20261203-1630-repo");
  const roundDir = path.join(runDir, "r1");
  const evidenceDir = path.join(roundDir, "evidence");
  await mkdir(repo, { recursive: true });
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(path.join(evidenceDir, "diff.patch"), "+hello\n");

  const slots = resolvePanelSlots({ mode: "multi", harnesses: ["codex", "claude", "antigravity"] }, "codex");
  const seenEvidence: Array<string | undefined> = [];
  const outcome = await runPanel({
    slots,
    repo,
    roundDir,
    artifactsRoot: artifacts,
    briefing: "Criteria:\n- C1: works",
    executeSlot: async (slot, _target, _briefing, evidence) => {
      seenEvidence.push(evidence);
      if (slot.harness === "antigravity") throw new Error("agy not authenticated");
      return {
        review: `Verdict from ${slot.slotId}: C1 PASS`,
        runtime: {
          model: slot.model,
          confirmedModel: slot.model,
          modelVerification: "confirmed",
          effort: slot.effort,
          isolation: "test-isolated",
          sessionId: "sess-test",
          exitCode: 0,
          ok: true,
        },
      };
    },
  });

  assert.equal(outcome.status, "partial");
  assert.equal(seenEvidence.length, 2);
  assert.ok(seenEvidence.every((dir) => dir?.endsWith(`${path.sep}evidence`)));
  assert.match(await readFile(path.join(roundDir, "claude", "review.md"), "utf8"), /Verdict from claude: C1 PASS/);

  // Existing slot dir fails before launching any executor (no leaked subprocesses).
  let launched = 0;
  await assert.rejects(
    () => runPanel({
      slots,
      repo,
      roundDir,
      artifactsRoot: artifacts,
      briefing: "retry",
      executeSlot: async () => { launched += 1; throw new Error("should not run"); },
    }),
    /EEXIST/,
  );
  assert.equal(launched, 0);

  // Symlinked roundDir inside artifactsRoot is rejected.
  const otherRun = path.join(artifacts, "council", "other-run");
  const symlinkRound = path.join(runDir, "r-link");
  await mkdir(otherRun, { recursive: true });
  await symlink(otherRun, symlinkRound);
  await assert.rejects(
    () => runPanel({
      slots,
      repo,
      roundDir: symlinkRound,
      artifactsRoot: artifacts,
      briefing: "test",
      executeSlot: async () => { throw new Error("should not run"); },
    }),
    /not a regular directory/,
  );
});

test("CLI plan requires --capabilities for t3, rejects symlinked capabilities, and returns ready when valid", async () => {
  const base = await makeTemp("council-plan-");
  const repo = path.join(base, "repo");
  const configDir = path.join(base, "config");
  const capsFile = path.join(base, "caps.json");
  await mkdir(repo, { recursive: true });

  const lines: string[] = [];
  assert.equal(await main(["plan", "--repo", repo, "--host", "claude", "--runtime", "t3", "--config-dir", configDir], (l) => lines.push(l)), 2);
  assert.equal(JSON.parse(lines.at(-1) ?? "").status, "not_configured");

  await writeRepoConfig(configDir, repo, { mode: "multi", harnesses: ["codex", "claude", "antigravity"] });
  await assert.rejects(
    () => main(["plan", "--repo", repo, "--host", "claude", "--runtime", "t3", "--config-dir", configDir], () => {}),
    /--capabilities <file> is required/,
  );

  await writeFile(capsFile, JSON.stringify({
    providers: [
      { providerInstanceId: "codex", canRunChildTask: true, canRunCrossProviderChildTask: true, models: [{ id: "gpt-6.2-sol", options: [{ id: "reasoningEffort", values: ["medium"] }] }] },
      { providerInstanceId: "antigravity", canRunChildTask: true, canRunCrossProviderChildTask: true, models: [{ id: "gemini-4-neon", options: [{ id: "thought_level", values: ["medium"] }] }] },
    ],
  }));
  const capsLink = path.join(base, "caps-link.json");
  await symlink(capsFile, capsLink);
  await assert.rejects(
    () => main(["plan", "--repo", repo, "--host", "claude", "--runtime", "t3", "--capabilities", capsLink, "--config-dir", configDir], () => {}),
    /not a regular file/,
  );

  assert.equal(
    await main(["plan", "--repo", repo, "--host", "claude", "--runtime", "t3", "--capabilities", capsFile, "--config-dir", configDir], (l) => lines.push(l)),
    0,
  );
  const plan = JSON.parse(lines.at(-1) ?? "");
  assert.equal(plan.status, "ready");
  assert.deepEqual(plan.slots.map((s: { harness: string }) => s.harness), ["codex", "antigravity"]);
});
