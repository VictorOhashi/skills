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

  // Mismatched repoRoot inside config JSON is rejected on both read and write.
  await rm(setOut.configPath);
  await writeFile(setOut.configPath, JSON.stringify({ ...setOut.config, repoRoot: "/elsewhere/repo" }));
  await assert.rejects(() => readRepoConfig(configDir, repo), /repoRoot mismatch/);
  await assert.rejects(() => writeRepoConfig(configDir, repo, { mode: "single" }), /repoRoot mismatch/);

  // Symlinked configDir is rejected on read and write.
  const linkedConfigDir = path.join(base, "linked-config");
  await symlink(configDir, linkedConfigDir);
  await assert.rejects(() => readRepoConfig(linkedConfigDir, repo), /not a directory/);
  await assert.rejects(() => writeRepoConfig(linkedConfigDir, repo, { mode: "single" }), /not a directory/);

  // Config directory inside the reviewed repository (directly, with ..-prefixed subdir, via subfolder --repo, or via ancestor symlink) is rejected.
  await assert.rejects(() => readRepoConfig(repo, repo), /inside the reviewed repository/);
  await assert.rejects(() => readRepoConfig(path.join(repo, "..council"), repo), /inside the reviewed repository/);
  await assert.rejects(() => writeRepoConfig(path.join(repo, ".cfg"), repo, { mode: "single" }), /inside the reviewed repository/);
  await assert.rejects(() => writeRepoConfig(path.join(repo, "..council"), repo, { mode: "single" }), /inside the reviewed repository/);
  const gitRepo = path.join(base, "git-sub-test");
  const subDir = path.join(gitRepo, "nested", "pkg");
  await mkdir(subDir, { recursive: true });
  await git(gitRepo, ["init", "-b", "main"]);
  await assert.rejects(() => readRepoConfig(path.join(gitRepo, "..council"), subDir), /inside the reviewed repository/);
  await assert.rejects(() => writeRepoConfig(path.join(gitRepo, "..council"), subDir, { mode: "single" }), /inside the reviewed repository/);
  const linkToRepo = path.join(base, "link-to-repo");
  await symlink(repo, linkToRepo);
  await assert.rejects(() => writeRepoConfig(path.join(linkToRepo, "subcfg"), repo, { mode: "single" }), /inside the reviewed repository/);
  await assert.rejects(() => readFile(path.join(repo, "subcfg")), /ENOENT/);

  // Repo keys use 16 hex chars of SHA-256 to avoid short-prefix collisions.
  assert.match(buildRepoKey("app", "/tmp/council-repo-13957/app"), /^app-[0-9a-f]{16}$/);
  assert.notEqual(
    buildRepoKey("app", "/tmp/council-repo-13957/app"),
    buildRepoKey("app", "/tmp/council-repo-79007/app"),
  );
});
