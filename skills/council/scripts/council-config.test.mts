import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import {
  buildRepoKey,
  main,
  parseConfig,
  parseHarnesses,
  readRepoConfig,
  resolveRepoIdentity,
  validateConfigInput,
  writeRepoConfig,
} from "./council-config.mts";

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

test("parseHarnesses deduplicates valid harnesses and rejects unknown names", () => {
  assert.deepEqual(parseHarnesses("codex, claude, codex, antigravity"), ["codex", "claude", "antigravity"]);
  assert.throws(() => parseHarnesses("codex,cursor"), /Invalid harness "cursor"/);
});

test("validateConfigInput enforces single vs multi constraints", () => {
  assert.deepEqual(validateConfigInput("single", []), []);
  assert.throws(() => validateConfigInput("single", ["claude"]), /does not accept --harnesses/);
  assert.throws(() => validateConfigInput("multi", ["claude"]), /at least 2 harnesses/);
  assert.deepEqual(validateConfigInput("multi", ["codex", "claude"]), ["codex", "claude"]);
});

test("worktrees share the same repository config outside the repository", async () => {
  const base = await makeTemp("council-repo-");
  const repo = path.join(base, "my-app");
  const worktree = path.join(base, "my-app-wt");
  const configDir = path.join(base, "config");
  await mkdir(repo, { recursive: true });
  await git(repo, ["init", "-b", "main"]);
  await writeFile(path.join(repo, "README.md"), "# app\n");
  await git(repo, ["add", "README.md"]);
  await git(repo, ["commit", "-m", "init"]);
  await git(repo, ["worktree", "add", "-b", "feat/x", worktree]);

  const idMain = await resolveRepoIdentity(repo);
  const idWorktree = await resolveRepoIdentity(worktree);
  assert.deepEqual(idMain, idWorktree);

  const before = await readRepoConfig(configDir, worktree);
  assert.equal(before.config, null);

  const saved = await writeRepoConfig(
    configDir,
    repo,
    { mode: "multi", harnesses: ["codex", "claude", "antigravity"] },
    new Date("2026-12-03T16:00:00Z"),
  );
  assert.ok(saved.configPath.startsWith(configDir + path.sep));
  const afterRead = await readRepoConfig(configDir, worktree);
  assert.deepEqual(afterRead.config, saved.config);
  assert.equal(afterRead.configPath, saved.configPath);
});

test("two repositories with the same basename get distinct config keys", async () => {
  const base = await makeTemp("council-dup-");
  const first = path.join(base, "a", "app");
  const second = path.join(base, "b", "app");
  await mkdir(first, { recursive: true });
  await mkdir(second, { recursive: true });

  const id1 = await resolveRepoIdentity(first);
  const id2 = await resolveRepoIdentity(second);
  assert.equal(id1.repoName, "app");
  assert.equal(id2.repoName, "app");
  assert.notEqual(id1.repoKey, id2.repoKey);
  assert.notEqual(buildRepoKey("app", "/a/app"), buildRepoKey("app", "/b/app"));
});

test("CLI get and set round-trip JSON and reject symlinked config files", async () => {
  const base = await makeTemp("council-cli-");
  const repo = path.join(base, "project");
  const configDir = path.join(base, "config");
  await mkdir(repo, { recursive: true });

  const lines: string[] = [];
  assert.equal(await main(["get", "--repo", repo, "--config-dir", configDir], (l) => lines.push(l)), 0);
  assert.equal(JSON.parse(lines.at(-1) ?? "").configured, false);

  assert.equal(
    await main(["set", "--repo", repo, "--mode", "multi", "--harnesses", "codex,claude", "--config-dir", configDir], (l) => lines.push(l)),
    0,
  );
  const setOut = JSON.parse(lines.at(-1) ?? "");
  assert.equal(setOut.configured, true);
  assert.deepEqual(setOut.config.harnesses, ["codex", "claude"]);

  const raw = JSON.parse(await readFile(setOut.configPath, "utf8"));
  assert.deepEqual(parseConfig(raw), setOut.config);

  const other = path.join(base, "outside.json");
  await writeFile(other, "{}");
  await rm(setOut.configPath);
  await symlink(other, setOut.configPath);
  await assert.rejects(() => readRepoConfig(configDir, repo), /not a regular file/);
  await assert.rejects(() => writeRepoConfig(configDir, repo, { mode: "single" }), /not a regular file/);

  // Mismatched repoRoot inside config JSON is rejected.
  await rm(setOut.configPath);
  await writeFile(setOut.configPath, JSON.stringify({ ...setOut.config, repoRoot: "/elsewhere/repo" }));
  await assert.rejects(() => readRepoConfig(configDir, repo), /repoRoot mismatch/);

  // Symlinked configDir is rejected on read.
  const linkedConfigDir = path.join(base, "linked-config");
  await symlink(configDir, linkedConfigDir);
  await assert.rejects(() => readRepoConfig(linkedConfigDir, repo), /not a directory/);
});
