import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { writeRepoConfig } from "./council-config.mts";
import {
  AGY_READ_ONLY_SETTINGS,
  HARNESS_SPECS,
  captureCheckoutSnapshot,
  diffCheckoutSnapshots,
  main,
  parseAgyOutput,
  parseClaudeOutput,
  parseCodexRuntimeHeader,
  parseT3Capabilities,
  recordT3Round,
  resolvePanelSlots,
  runPanel,
  runProcess,
  validateT3Capabilities,
  type T3Capabilities,
} from "./council-panel.mts";

const exec = promisify(execFile);
const temps: string[] = [];
after(async () => {
  for (const dir of temps) await rm(dir, { recursive: true, force: true });
});

async function makeTemp(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

async function git(cwd: string, args: string[]): Promise<void> {
  await exec("git", ["-C", cwd, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
}

test("resolvePanelSlots selects other harnesses in multi mode and repeats when only 1 harness remains", () => {
  const allThree = { mode: "multi" as const, harnesses: ["codex", "claude", "antigravity"] as const };

  assert.deepEqual(
    resolvePanelSlots({ mode: allThree.mode, harnesses: [...allThree.harnesses] }, "codex").map((s) => [s.slotId, s.harness, s.model, s.effort, s.lens]),
    [
      ["claude", "claude", "opus", "medium", "full"],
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
      ["claude", "claude", "opus", "medium", "full"],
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
      ["claude-spec", "claude", "opus", "spec"],
      ["claude-standards", "claude", "opus", "standards"],
    ],
  );
});

test("validateT3Capabilities fails closed on malformed JSON, omitted models, missing options, or disabled providers", () => {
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

  // Absent options array on a listed model also fails closed.
  const noOptions = validateT3Capabilities(slots, "codex", {
    providers: [
      fullCaps.providers[0]!,
      {
        providerInstanceId: "antigravity",
        canRunChildTask: true,
        canRunCrossProviderChildTask: true,
        models: [{ id: "gemini-4-neon" }],
      },
    ],
  });
  assert.equal(noOptions.ready, false);
  assert.match(noOptions.unavailable[0]?.reason ?? "", /thought_level=medium/);

  // Numeric omittedModels > 0 must NOT bypass model confirmation.
  const omittedModel = validateT3Capabilities(slots, "codex", {
    providers: [
      fullCaps.providers[0]!,
      {
        providerInstanceId: "antigravity",
        canRunChildTask: true,
        canRunCrossProviderChildTask: true,
        omittedModels: 5,
        models: [],
      },
    ],
  });
  assert.equal(omittedModel.ready, false);
  assert.equal(omittedModel.unavailable[0]?.harness, "antigravity");
  assert.match(omittedModel.unavailable[0]?.reason ?? "", /5 omitted/);

  // Nullable model options on an unrelated provider must not abort the plan.
  const withNullableOther = validateT3Capabilities(slots, "codex", {
    providers: [
      ...fullCaps.providers,
      {
        providerInstanceId: "unrelated",
        canRunChildTask: false,
        canRunCrossProviderChildTask: false,
        models: [{ id: "other-model", options: null }],
      },
    ],
  });
  assert.equal(withNullableOther.ready, true);
  assert.equal(withNullableOther.available.length, 2);
});

test("validateT3Capabilities resolves the opus alias to the newest listed Opus and rejects a truncated catalog", () => {
  const slots = resolvePanelSlots({ mode: "single", harnesses: [] }, "claude");
  const options = [{ id: "effort", values: ["medium"] }];
  const claudeCaps = (ids: string[], omittedModels = 0) => ({
    providers: [{
      providerInstanceId: "claudeAgent",
      canRunChildTask: true,
      canRunCrossProviderChildTask: true,
      omittedModels,
      models: ids.map((id) => ({ id, options })),
    }],
  });

  const resolved = validateT3Capabilities(slots, "claude", claudeCaps(["claude-opus-5", "claude-opus-5-9", "claude-sonnet-6", "claude-opus-5-10", "claude-opus-4-8"]));
  assert.equal(resolved.ready, true);
  assert.deepEqual(resolved.available.map((s) => [s.model, s.t3Target.model]), [
    ["claude-opus-5-10", "claude-opus-5-10"],
    ["claude-opus-5-10", "claude-opus-5-10"],
  ]);

  const truncated = validateT3Capabilities(slots, "claude", claudeCaps(["claude-opus-5-5"], 10));
  assert.equal(truncated.ready, false);
  assert.match(truncated.unavailable[0]?.reason ?? "", /10 omitted.*search="opus"/);

  const noOpus = validateT3Capabilities(slots, "claude", claudeCaps(["claude-sonnet-6"]));
  assert.equal(noOpus.ready, false);
  assert.match(noOpus.unavailable[0]?.reason ?? "", /"opus" is not listed/);
});

test("CLI output parsers require active outputTokens for Claude and extract review text", () => {
  const claudeOk = parseClaudeOutput(
    JSON.stringify({
      is_error: false,
      result: "C1 PASS",
      session_id: "sess-1",
      modelUsage: {
        "claude-opus-5-5": { inputTokens: 10, outputTokens: 25 },
        "claude-haiku-5-5": { inputTokens: 1, outputTokens: 2 },
      },
    }),
    HARNESS_SPECS.claude.model,
  );
  assert.equal(claudeOk.review, "C1 PASS");
  assert.equal(claudeOk.confirmedModel, "claude-opus-5-5");

  assert.throws(
    () => parseClaudeOutput(JSON.stringify({ is_error: false, result: "ok" }), HARNESS_SPECS.claude.model),
    /did not emit modelUsage/,
  );
  assert.throws(
    () => parseClaudeOutput(
      JSON.stringify({ is_error: false, result: "ok", modelUsage: { "claude-opus-5-5": {}, "another-model": { outputTokens: 200 } } }),
      HARNESS_SPECS.claude.model,
    ),
    /active outputTokens/,
  );
  assert.throws(
    () => parseClaudeOutput(JSON.stringify({ is_error: false, result: "ok", modelUsage: { "claude-sonnet-5-5": { outputTokens: 10 } } }), HARNESS_SPECS.claude.model),
    /active outputTokens/,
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

async function waitUntilProcessDead(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

test("runProcess escalates SIGTERM to SIGKILL across process groups including grandchildren holding stdio", async () => {
  const base = await makeTemp("council-timeout-");
  const started = Date.now();
  const result = await runProcess("sh", ["-c", 'trap "" TERM; sleep 30'], {
    cwd: base,
    timeoutMs: 100,
    killGraceMs: 100,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.timedOut, true);
  assert.ok(elapsed < 3_000, `expected prompt SIGKILL escalation, took ${elapsed}ms`);

  // Grandchild holding inherited stdio must be killed with the process group on timeout.
  const pidFile = path.join(base, "grandchild.pid");
  const spawnGrandchild = `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const g = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
    g.unref();
    process.exit(0);
  `;
  const gcResult = await runProcess(process.execPath, ["-e", spawnGrandchild], {
    cwd: base,
    timeoutMs: 150,
    killGraceMs: 100,
  });
  assert.equal(gcResult.timedOut, true);
  const gcPid = Number((await readFile(pidFile, "utf8")).trim());
  assert.ok(Number.isInteger(gcPid) && gcPid > 0);
  assert.equal(await waitUntilProcessDead(gcPid), true, `expected grandchild pid ${gcPid} to be terminated`);

  // Parent receiving SIGINT must terminate its detached child process group instead of leaking orphans.
  const childPidFile = path.join(base, "sigint-child.pid");
  const panelUrl = new URL("./council-panel.mts", import.meta.url).href;
  const driverScript = path.join(base, "driver.mts");
  const childCode = `require("node:fs").writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
  await writeFile(driverScript, `
    import { runProcess } from ${JSON.stringify(panelUrl)};
    await runProcess(process.execPath, ["-e", ${JSON.stringify(childCode)}], {
      cwd: ${JSON.stringify(base)},
      timeoutMs: 30_000,
    });
  `);
  const parent = spawn(process.execPath, [driverScript], { cwd: base, stdio: "ignore" });
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (await access(childPidFile).then(() => true, () => false)) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  const childPid = Number((await readFile(childPidFile, "utf8")).trim());
  assert.ok(Number.isInteger(childPid) && childPid > 0);
  parent.kill("SIGINT");
  await new Promise((resolve) => parent.once("close", resolve));
  assert.equal(await waitUntilProcessDead(childPid), true, `expected detached child pid ${childPid} to exit on parent SIGINT`);
});

test("runPanel buffers sibling reviews until all finish, cleans pre-flight conflicts, detects checkout edits, and validates paths", async () => {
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

  // Pre-flight check fails before creating any sibling directory when the second slot already exists.
  await mkdir(path.join(roundDir, "antigravity"));
  let launched = 0;
  await assert.rejects(
    () => runPanel({
      slots,
      repo,
      roundDir,
      artifactsRoot: artifacts,
      briefing: "pre-flight",
      executeSlot: async () => { launched += 1; throw new Error("should not run"); },
    }),
    /EEXIST/,
  );
  assert.equal(launched, 0);
  await assert.rejects(() => access(path.join(roundDir, "claude")), /ENOENT/);
  await rm(path.join(roundDir, "antigravity"), { recursive: true });

  // Slower sibling must NOT see faster sibling's review.md on disk while running.
  let siblingExistedMidRun = false;
  const seenEvidence: Array<string | undefined> = [];
  const outcome = await runPanel({
    slots,
    repo,
    roundDir,
    artifactsRoot: artifacts,
    briefing: "Criteria:\n- C1: works",
    executeSlot: async (slot, _target, _briefing, evidence) => {
      seenEvidence.push(evidence);
      if (slot.harness === "antigravity") {
        await new Promise((r) => setTimeout(r, 40));
        siblingExistedMidRun = await access(path.join(roundDir, "claude", "review.md")).then(() => true, () => false);
        throw new Error("agy not authenticated");
      }
      return {
        review: `Verdict from ${slot.slotId}: C1 PASS`,
        runtime: {
          route: "cli",
          model: slot.model,
          confirmedModel: slot.model,
          modelVerification: "confirmed",
          effort: slot.effort,
          effortVerification: "unconfirmed-by-cli",
          isolation: "test-isolated",
          sessionId: "sess-test",
          exitCode: 0,
          ok: true,
        },
      };
    },
  });

  assert.equal(outcome.status, "partial");
  assert.equal(outcome.checkoutVerified, true);
  assert.equal(siblingExistedMidRun, false);
  assert.equal(seenEvidence.length, 2);
  assert.ok(seenEvidence.every((dir) => dir?.endsWith(`${path.sep}evidence`)));
  assert.match(await readFile(path.join(roundDir, "claude", "review.md"), "utf8"), /Verdict from claude: C1 PASS/);

  // All slots failing returns status: "failed".
  const roundFailed = path.join(runDir, "r-fail");
  const failedOutcome = await runPanel({
    slots,
    repo,
    roundDir: roundFailed,
    artifactsRoot: artifacts,
    briefing: "fail all",
    executeSlot: async () => { throw new Error("boom"); },
  });
  assert.equal(failedOutcome.status, "failed");
  assert.ok(failedOutcome.results.every((r) => !r.ok));

  // Checkout modification during a review aborts the round without writing reviews.
  const roundDirty = path.join(runDir, "r-dirty");
  const dirtyOutcome = await runPanel({
    slots,
    repo,
    roundDir: roundDirty,
    artifactsRoot: artifacts,
    briefing: "dirty test",
    executeSlot: async (slot, target) => {
      if (slot.harness === "claude") await writeFile(path.join(target, "rogue.txt"), "edited\n");
      return {
        review: "C1 PASS",
        runtime: {
          route: "cli",
          model: slot.model,
          confirmedModel: slot.model,
          modelVerification: "confirmed",
          effort: slot.effort,
          effortVerification: "confirmed",
          isolation: "test",
          exitCode: 0,
          ok: true,
        },
      };
    },
  });
  assert.equal(dirtyOutcome.status, "checkout_modified");
  assert.equal(dirtyOutcome.checkoutVerified, false);
  assert.ok((dirtyOutcome.changes ?? []).some((c) => c.includes("rogue.txt")));
  await assert.rejects(() => access(path.join(roundDirty, "claude")), /ENOENT/);
  await rm(path.join(repo, "rogue.txt"));

  // Round directory outside artifactsRoot or inside repo (including ..-prefixed subdir) is rejected.
  await assert.rejects(
    () => runPanel({ slots, repo, roundDir: path.join(base, "outside-r1"), artifactsRoot: artifacts, briefing: "test", executeSlot: async () => { throw new Error("no"); } }),
    /inside the profile artifacts/,
  );
  await assert.rejects(
    () => runPanel({ slots, repo, roundDir: path.join(repo, "r1"), artifactsRoot: repo, briefing: "test", executeSlot: async () => { throw new Error("no"); } }),
    /outside the reviewed repository|points into the reviewed repository/,
  );
  await mkdir(path.join(repo, "..council"));
  await assert.rejects(
    () => runPanel({ slots, repo, roundDir: path.join(repo, "..council", "r1"), artifactsRoot: repo, briefing: "test", executeSlot: async () => { throw new Error("no"); } }),
    /outside the reviewed repository|points into the reviewed repository/,
  );
  await rm(path.join(repo, "..council"), { recursive: true });

  // Symlinked roundDir inside artifactsRoot is rejected.
  const otherRun = path.join(artifacts, "council", "other-run");
  const symlinkRound = path.join(runDir, "r-link");
  await mkdir(otherRun, { recursive: true });
  await symlink(otherRun, symlinkRound);
  await assert.rejects(
    () => runPanel({ slots, repo, roundDir: symlinkRound, artifactsRoot: artifacts, briefing: "test", executeSlot: async () => { throw new Error("no"); } }),
    /not a regular directory/,
  );
});

test("checkout snapshots detect edits to untracked files and record-t3 verifies model, effort, and checkout integrity", async () => {
  const base = await makeTemp("council-t3-");
  const repo = path.join(base, "repo");
  const configDir = path.join(base, "config");
  const artifacts = path.join(base, "artifacts");
  const runDir = path.join(artifacts, "council", "20261203-1700-repo");
  const roundDir = path.join(runDir, "r1");
  await mkdir(repo, { recursive: true });
  await mkdir(runDir, { recursive: true });
  await git(repo, ["init", "-b", "main"]);
  await writeFile(path.join(repo, "tracked.txt"), "v1\n");
  await git(repo, ["add", "tracked.txt"]);
  await git(repo, ["commit", "-m", "init"]);
  await writeFile(path.join(repo, "untracked.txt"), "before\n");
  await writeFile(path.join(repo, "__proto__"), "proto-before\n");

  // Tracked file marked assume-unchanged must still be detected by checkout snapshot.
  await writeFile(path.join(repo, "assumed.txt"), "assumed-v1\n");
  await git(repo, ["add", "assumed.txt"]);
  await git(repo, ["commit", "-m", "add assumed"]);
  await git(repo, ["update-index", "--assume-unchanged", "assumed.txt"]);

  // Untracked nested Git repository must be snapshotted recursively instead of recorded as "dir".
  const nestedGit = path.join(repo, "nested-repo");
  await mkdir(nestedGit, { recursive: true });
  await git(nestedGit, ["init", "-b", "main"]);
  await writeFile(path.join(nestedGit, "inner.txt"), "inner-v1\n");

  // Submodule with trailing space in path must be preserved literally in snapshot.
  const subDir = path.join(repo, "module ");
  await mkdir(subDir, { recursive: true });
  await git(subDir, ["init", "-b", "main"]);
  await writeFile(path.join(subDir, "sub.txt"), "sub-v1\n");
  await writeFile(path.join(repo, ".gitmodules"), '[submodule "spaced"]\n\tpath = "module "\n\turl = https://example.com/spaced.git\n');

  const snapBefore = await captureCheckoutSnapshot(repo);
  assert.ok(snapBefore.submodules.some(([name]) => name === "module "));
  await writeFile(path.join(repo, "untracked.txt"), "modified-content\n");
  await writeFile(path.join(repo, "__proto__"), "proto-after\n");
  await writeFile(path.join(repo, "assumed.txt"), "assumed-v2\n");
  await writeFile(path.join(nestedGit, "inner.txt"), "inner-v2\n");
  await writeFile(path.join(subDir, "sub.txt"), "sub-v2\n");
  const snapAfter = await captureCheckoutSnapshot(repo);
  const diff = diffCheckoutSnapshots(snapBefore, snapAfter);
  assert.ok(diff.some((item) => item.includes("untracked file modified: untracked.txt")));
  assert.ok(diff.some((item) => item.includes("untracked file modified: __proto__")));
  assert.ok(diff.some((item) => item.includes("assumed.txt")));
  assert.ok(diff.some((item) => item.includes("submodule nested-repo: untracked file modified: inner.txt")));
  assert.ok(diff.some((item) => item.includes("submodule module : untracked file modified: sub.txt")));

  // Invalid .gitmodules path pointing to "." or escaping the repository is rejected immediately.
  const badRepo = path.join(base, "bad-gitmodules");
  await mkdir(badRepo, { recursive: true });
  await git(badRepo, ["init", "-b", "main"]);
  await writeFile(path.join(badRepo, ".gitmodules"), '[submodule "self"]\n\tpath = .\n\turl = https://example.com/self.git\n');
  await assert.rejects(() => captureCheckoutSnapshot(badRepo), /Invalid submodule path in \.gitmodules/);

  // Restore modified files and test recordT3Round with confirmed, mismatched, and invalid typed inputs.
  await writeFile(path.join(repo, "untracked.txt"), "before\n");
  await writeFile(path.join(repo, "__proto__"), "proto-before\n");
  await writeFile(path.join(repo, "assumed.txt"), "assumed-v1\n");
  await writeFile(path.join(nestedGit, "inner.txt"), "inner-v1\n");
  await writeFile(path.join(subDir, "sub.txt"), "sub-v1\n");

  // Same-SHA branch switch must be detected by checkout snapshot.
  const snapBeforeBranch = await captureCheckoutSnapshot(repo);
  await git(repo, ["checkout", "-b", "rogue-branch"]);
  const snapAfterBranch = await captureCheckoutSnapshot(repo);
  assert.ok(diffCheckoutSnapshots(snapBeforeBranch, snapAfterBranch).some((item) => item.includes("git status changed")));
  await git(repo, ["checkout", "main"]);
  await git(repo, ["branch", "-D", "rogue-branch"]);

  // Uninitialized submodule directory (present in .gitmodules without its own .git) must be hashed directly.
  const uninitRepo = path.join(base, "uninit-sub-repo");
  const uninitVendor = path.join(uninitRepo, "vendor");
  await mkdir(uninitVendor, { recursive: true });
  await git(uninitRepo, ["init", "-b", "main"]);
  await writeFile(path.join(uninitRepo, ".gitmodules"), '[submodule "vendor"]\n\tpath = vendor\n\turl = https://example.com/vendor.git\n');
  await git(uninitRepo, ["add", ".gitmodules"]);
  await git(uninitRepo, ["commit", "-m", "add uninit submodule"]);
  const uninitBefore = await captureCheckoutSnapshot(uninitRepo);
  await writeFile(path.join(uninitVendor, "evil.txt"), "sneaky\n");
  const uninitAfter = await captureCheckoutSnapshot(uninitRepo);
  assert.ok(diffCheckoutSnapshots(uninitBefore, uninitAfter).some((item) => item.includes("vendor") && item.includes("evil.txt")));

  // Subfolder --repo must anchor snapshot at Git top-level and reject writing snapshot inside the repo root.
  const pkgSub = path.join(repo, "pkg");
  await mkdir(pkgSub, { recursive: true });
  await assert.rejects(
    () => main(["snapshot", "--repo", pkgSub, "--out", path.join(repo, "in-root-snap.json")], () => {}),
    /inside the reviewed repository/,
  );
  const subSnapBefore = await captureCheckoutSnapshot(pkgSub);
  await writeFile(path.join(repo, "untracked.txt"), "root-change-via-sub\n");
  const subSnapAfter = await captureCheckoutSnapshot(pkgSub);
  assert.ok(diffCheckoutSnapshots(subSnapBefore, subSnapAfter).some((item) => item.includes("untracked.txt")));
  await writeFile(path.join(repo, "untracked.txt"), "before\n");
  await rm(pkgSub, { recursive: true });

  const slots = resolvePanelSlots({ mode: "multi", harnesses: ["codex", "claude", "antigravity"] }, "antigravity");
  await assert.rejects(
    () => recordT3Round({
      slots,
      repo,
      roundDir: path.join(runDir, "r-bad-ok"),
      artifactsRoot: artifacts,
      beforeSnapshot: snapBefore,
      slotResults: [{ slotId: "codex", status: "failed", ok: "false" as unknown as boolean, summary: "C1 PASS" }],
    }),
    /non-boolean ok/,
  );
  await assert.rejects(
    () => recordT3Round({
      slots,
      repo,
      roundDir: path.join(runDir, "r-bad-model"),
      artifactsRoot: artifacts,
      beforeSnapshot: snapBefore,
      slotResults: [{ slotId: "codex", status: "completed", executedModel: 123 as unknown as string, summary: "C1 PASS" }],
    }),
    /invalid executedModel/,
  );
  const wrongOptType = await recordT3Round({
    slots: [slots[0]!],
    repo,
    roundDir: path.join(runDir, "r-bad-opt"),
    artifactsRoot: artifacts,
    beforeSnapshot: snapBefore,
    slotResults: [{
      slotId: "codex",
      status: "completed",
      executedModel: "gpt-6.2-sol",
      options: [{ id: "reasoningEffort", value: 123 }],
      summary: "C1 PASS",
    }],
  });
  assert.equal(wrongOptType.results[0]?.ok, false);
  assert.equal(wrongOptType.results[0]?.runtime.effortVerification, "mismatch");
  const recorded = await recordT3Round({
    slots,
    repo,
    roundDir,
    artifactsRoot: artifacts,
    beforeSnapshot: snapBefore,
    slotResults: [
      {
        slotId: "codex",
        status: "completed",
        childThreadId: "thread-codex",
        providerInstanceId: "codex",
        executedModel: "gpt-6.2-sol",
        options: [{ id: "reasoningEffort", value: "medium" }],
        summary: "## Criteria\n- C1: PASS",
      },
      {
        slotId: "claude",
        status: "completed",
        childThreadId: "thread-claude",
        providerInstanceId: "claudeAgent",
        executedModel: "claude-sonnet-5-5",
        options: [{ id: "effort", value: "medium" }],
        summary: "## Criteria\n- C1: PASS",
      },
    ],
  });
  assert.equal(recorded.status, "partial");
  assert.equal(recorded.checkoutVerified, true);
  assert.equal(recorded.results[0]?.ok, true);
  assert.equal(recorded.results[0]?.runtime.modelVerification, "confirmed");
  assert.equal(recorded.results[0]?.runtime.effortVerification, "confirmed");
  assert.equal(recorded.results[1]?.ok, false);
  assert.equal(recorded.results[1]?.runtime.modelVerification, "mismatch");
  assert.match(recorded.results[1]?.runtime.error ?? "", /Model mismatch/);

  const opusRecorded = await recordT3Round({
    slots: [slots[1]!],
    repo,
    roundDir: path.join(runDir, "r-opus"),
    artifactsRoot: artifacts,
    beforeSnapshot: snapBefore,
    slotResults: [{ slotId: "claude", status: "completed", executedModel: "claude-opus-5-6", summary: "C1 PASS" }],
  });
  assert.equal(opusRecorded.results[0]?.ok, true);
  assert.equal(opusRecorded.results[0]?.runtime.modelVerification, "confirmed");
  assert.equal(opusRecorded.results[0]?.runtime.confirmedModel, "claude-opus-5-6");

  // CLI record-t3 returns exit code 4 when an untracked file changed after snapshot.
  await writeRepoConfig(configDir, repo, { mode: "multi", harnesses: ["codex", "claude", "antigravity"] });
  const snapFile = path.join(base, "before.json");
  const resultsFile = path.join(base, "results.json");
  const lines: string[] = [];
  assert.equal(await main(["snapshot", "--repo", repo, "--out", snapFile], (l) => lines.push(l)), 0);
  await writeFile(path.join(repo, "untracked.txt"), "tampered\n");
  await writeFile(resultsFile, JSON.stringify([{ slotId: "codex", status: "completed", summary: "ok" }]));
  assert.equal(
    await main([
      "record-t3", "--repo", repo, "--host", "antigravity",
      "--round-dir", path.join(runDir, "r2"), "--before", snapFile, "--results", resultsFile,
      "--config-dir", configDir, "--artifacts-root", artifacts,
    ], (l) => lines.push(l)),
    4,
  );
  assert.equal(JSON.parse(lines.at(-1) ?? "").status, "checkout_modified");
});

test("CLI plan requires --capabilities for t3, rejects symlinked capabilities and in-repo snapshot paths, and returns ready when valid", async () => {
  const base = await makeTemp("council-plan-");
  const repo = path.join(base, "repo");
  const configDir = path.join(base, "config");
  const capsFile = path.join(base, "caps.json");
  const snapFile = path.join(base, "snap.json");
  await mkdir(repo, { recursive: true });

  const lines: string[] = [];
  assert.equal(await main(["plan", "--repo", repo, "--host", "claude", "--runtime", "t3", "--config-dir", configDir], (l) => lines.push(l)), 2);
  assert.equal(JSON.parse(lines.at(-1) ?? "").status, "not_configured");

  await writeRepoConfig(configDir, repo, { mode: "multi", harnesses: ["codex", "claude", "antigravity"] });
  const orphanSnap = path.join(base, "orphan-dir", "snap.json");
  await assert.rejects(
    () => main(["plan", "--repo", repo, "--host", "claude", "--runtime", "t3", "--snapshot-out", orphanSnap, "--config-dir", configDir], () => {}),
    /--capabilities <file> is required/,
  );
  await assert.rejects(() => access(path.join(base, "orphan-dir")), /ENOENT/);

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

  // Snapshot path inside the reviewed repo must be rejected before creating directories.
  await assert.rejects(
    () => main(["plan", "--repo", repo, "--host", "claude", "--runtime", "t3", "--capabilities", capsFile, "--snapshot-out", path.join(repo, "sub", "snap.json"), "--config-dir", configDir], () => {}),
    /inside the reviewed repository/,
  );
  await assert.rejects(() => access(path.join(repo, "sub")), /ENOENT/);

  assert.equal(
    await main(["plan", "--repo", repo, "--host", "claude", "--runtime", "t3", "--capabilities", capsFile, "--snapshot-out", snapFile, "--config-dir", configDir], (l) => lines.push(l)),
    0,
  );
  const plan = JSON.parse(lines.at(-1) ?? "");
  assert.equal(plan.status, "ready");
  assert.equal(plan.snapshotPath, snapFile);
  assert.deepEqual(plan.slots.map((s: { harness: string }) => s.harness), ["codex", "antigravity"]);
});
