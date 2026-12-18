import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  applyStamp,
  areas,
  isLockfile,
  isTest,
  kept,
  parseArgs,
  parseChanges,
  parsePrRef,
  redGreen,
  riskLabelChanges,
  signals,
  stampHead,
  verdict,
  type Run,
} from "./pr-proof.mts";

const HEAD = "b".repeat(40);
const run = (exit: number | null): Run => ({ exit, signal: null, ms: 1, timedOut: false, tail: "" });

test("parseChanges merges name-status and numstat", () => {
  const nameStatus = ["M", "src/a.ts", "A", "src/a.test.ts", "D", "old.ts", ""].join("\0");
  const numstat = ["3\t1\tsrc/a.ts", "10\t0\tsrc/a.test.ts", "0\t5\told.ts", ""].join("\0");
  assert.deepEqual(parseChanges(nameStatus, numstat), [
    { status: "M", path: "src/a.ts", added: 3, removed: 1 },
    { status: "A", path: "src/a.test.ts", added: 10, removed: 0 },
    { status: "D", path: "old.ts", added: 0, removed: 5 },
  ]);
});

test("signals counts production lines without tests and lockfiles", () => {
  const s = signals("a", "b", [
    { status: "M", path: "src/billing/total.ts", added: 20, removed: 5 },
    { status: "A", path: "src/billing/total.test.ts", added: 40, removed: 0 },
    { status: "M", path: "pnpm-lock.yaml", added: 300, removed: 10 },
    { status: "D", path: "src/legacy.ts", added: 0, removed: 30 },
  ]);
  assert.equal(s.productionFiles, 2);
  assert.equal(s.productionLines, 55);
  assert.deepEqual(s.tests, ["src/billing/total.test.ts"]);
  assert.deepEqual(s.lockfiles, ["pnpm-lock.yaml"]);
  assert.deepEqual(s.deleted, ["src/legacy.ts"]);
  assert.deepEqual(s.areas.map((a) => a.area), ["payment"]);
});

test("areas flags sensitive paths", () => {
  const found = (file: string) => areas([file]).map((a) => a.area);
  assert.deepEqual(found(".github/workflows/ci.yml"), ["CI workflow"]);
  assert.deepEqual(found("db/migrations/001_add.sql"), ["data migration"]);
  assert.deepEqual(found("src/hooks/useAuth.ts"), ["authentication or permissions"]);
  assert.deepEqual(found("api/openapi.yaml"), ["public contract"]);
  assert.deepEqual(found("apps/web/.env.example"), ["configuration or environment"]);
  assert.deepEqual(found("packages/core/package.json"), ["dependency manifest"]);
  assert.deepEqual(found("src/components/Button.tsx"), []);
});

test("isTest and isLockfile recognize common layouts", () => {
  for (const f of ["src/a.test.ts", "src/__tests__/a.ts", "pkg/a_test.go", "tests/test_api.py", "e2e/login.spec.ts"]) assert.ok(isTest(f), f);
  for (const f of ["src/attest.ts", "src/contest/a.ts"]) assert.ok(!isTest(f), f);
  assert.ok(isLockfile("apps/web/package-lock.json"));
  assert.ok(!isLockfile("lock.ts"));
});

test("kept matches files and directories, not prefixes", () => {
  assert.ok(kept("tests/a.ts", ["tests/"]));
  assert.ok(kept("src/a.test.ts", ["src/a.test.ts"]));
  assert.ok(!kept("tests-old/a.ts", ["tests"]));
});

test("verdict needs a passing green and a red that fails with an exit code", () => {
  assert.equal(verdict(run(0), run(1)), "proved");
  assert.equal(verdict(run(0), run(0)), "no-red");
  assert.equal(verdict(run(1), undefined), "green-failed");
  assert.equal(verdict({ ...run(0), timedOut: true }, undefined), "green-failed");
  assert.equal(verdict(run(0), run(null)), "red-error");
  assert.equal(verdict(run(0), { ...run(1), timedOut: true }), "red-error");
});

test("applyStamp puts the head on the first line and replaces an earlier stamp", () => {
  const first = applyStamp("Closes #1\n\nBody", "a".repeat(40));
  assert.equal(first, `<!-- pr-proof head=${"a".repeat(40)} -->\nCloses #1\n\nBody`);
  const second = applyStamp(first, HEAD);
  assert.equal(second.match(/pr-proof head=/g)?.length, 1);
  assert.equal(stampHead(second), HEAD);
  assert.ok(second.endsWith("Closes #1\n\nBody"));
  assert.equal(stampHead("no stamp"), undefined);
});

test("applyStamp drops the legacy issue-proof block and keeps a marker quoted further down", () => {
  const legacy = `<!-- issue-proof:start head=${"c".repeat(40)} -->\n> [!NOTE]\n<!-- issue-proof:end -->\n\nCloses #1`;
  assert.equal(applyStamp(legacy, HEAD), `<!-- pr-proof head=${HEAD} -->\nCloses #1`);
  const quoted = `Example:\n\n<!-- pr-proof head=${"c".repeat(40)} -->\n`;
  assert.equal(stampHead(quoted), undefined);
  const body = applyStamp(quoted, HEAD);
  assert.equal(stampHead(body), HEAD);
  assert.ok(body.includes(`head=${"c".repeat(40)}`));
});

test("riskLabelChanges writes the risco:* name and clears the legacy names", () => {
  assert.deepEqual(riskLabelChanges([], "medium"), { add: "risco:medio", remove: [] });
  assert.deepEqual(riskLabelChanges(["bug", "risk:low"], "high"), { add: "risco:alto", remove: ["risk:low"] });
  assert.deepEqual(riskLabelChanges(["autopilot:risco-alto", "risco:medio"], "low"), { add: "risco:baixo", remove: ["autopilot:risco-alto", "risco:medio"] });
  assert.deepEqual(riskLabelChanges(["risco:baixo"], "low"), { add: undefined, remove: [] });
  assert.deepEqual(riskLabelChanges(["risco:seguranca"], "low"), { add: "risco:baixo", remove: [] });
});

test("parsePrRef accepts PR URLs and owner/repo#number", () => {
  assert.deepEqual(parsePrRef("https://github.com/acme/app/pull/12/files"), { owner: "acme", repo: "app", number: 12 });
  assert.deepEqual(parsePrRef("acme/app#12"), { owner: "acme", repo: "app", number: 12 });
  assert.throws(() => parsePrRef("#12"));
});

test("parseArgs keeps the command after -- untouched", () => {
  const args = parseArgs(["red-green", "/repo", "/out", "--keep", "a.test.ts", "--keep", "b/", "--", "pnpm", "test", "--run"]);
  assert.deepEqual(args.positional, ["/repo", "/out"]);
  assert.deepEqual(args.keep, ["a.test.ts", "b/"]);
  assert.deepEqual(args.rest, ["pnpm", "test", "--run"]);
});

// --- red-green on a real repository ---

const dirs: string[] = [];
after(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); });

async function repo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pr-proof-"));
  dirs.push(dir);
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  await writeFile(path.join(dir, "sum.mjs"), "export const sum = (a, b) => a - b;\n");
  await writeFile(path.join(dir, "gone.mjs"), "export const gone = 1;\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  git("switch", "-q", "-c", "fix");
  await writeFile(path.join(dir, "sum.mjs"), "export { helper as sum } from './helper.mjs';\n");
  await writeFile(path.join(dir, "helper.mjs"), "export const helper = (a, b) => a + b;\n");
  await writeFile(path.join(dir, "sum.test.mjs"), "import { sum } from './sum.mjs';\nif (sum(1, 2) !== 3) { console.error('expected 3'); process.exit(1); }\n");
  git("rm", "-q", "gone.mjs");
  git("add", ".");
  git("commit", "-q", "-m", "fix");
  return dir;
}

test("redGreen proves a fix and returns the tree to the head", async () => {
  const dir = await repo();
  const out = path.join(dir, ".out");
  const headBefore = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"]).toString().trim();
  await redGreen(dir, out, "main", ["sum.test.mjs"], 30_000, [process.execPath, "sum.test.mjs"]);
  const result = JSON.parse(await readFile(path.join(out, "red-green.json"), "utf8"));
  assert.equal(result.verdict, "proved");
  assert.equal(result.green.exit, 0);
  assert.notEqual(result.red.exit, 0);
  assert.deepEqual(result.kept, ["sum.test.mjs"]);
  assert.deepEqual(result.reverted.sort(), ["A helper.mjs", "D gone.mjs", "M sum.mjs"]);
  assert.equal(execFileSync("git", ["-C", dir, "status", "--porcelain", "--untracked-files=no"]).toString(), "");
  assert.equal(execFileSync("git", ["-C", dir, "rev-parse", "HEAD"]).toString().trim(), headBefore);
  assert.match(await readFile(path.join(dir, "sum.mjs"), "utf8"), /helper/);
  await assert.rejects(readFile(path.join(dir, "gone.mjs"), "utf8"));
});

test("redGreen reports no-red when the kept test passes on the base too", async () => {
  const dir = await repo();
  const out = path.join(dir, ".out");
  await writeFile(path.join(dir, "noop.test.mjs"), "process.exit(0);\n");
  execFileSync("git", ["-C", dir, "add", "."]);
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", "noop"]);
  await redGreen(dir, out, "main", ["noop.test.mjs"], 30_000, [process.execPath, "noop.test.mjs"]);
  const result = JSON.parse(await readFile(path.join(out, "red-green.json"), "utf8"));
  assert.equal(result.verdict, "no-red");
});

test("redGreen refuses to overwrite a local copy of a file the PR stopped tracking", async () => {
  const dir = await repo();
  await writeFile(path.join(dir, ".gitignore"), "gone.mjs\n");
  execFileSync("git", ["-C", dir, "add", ".gitignore"]);
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", "ignore"]);
  await writeFile(path.join(dir, "gone.mjs"), "local secret\n");
  await assert.rejects(redGreen(dir, path.join(dir, ".out"), "main", ["sum.test.mjs"], 30_000, [process.execPath, "sum.test.mjs"]), /still exist on disk/);
  assert.equal(await readFile(path.join(dir, "gone.mjs"), "utf8"), "local secret\n");
});

test("redGreen reverts paths with glob characters literally", async () => {
  const dir = await repo();
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
  git("switch", "-q", "main");
  await mkdir(path.join(dir, "app", "[id]"), { recursive: true });
  await mkdir(path.join(dir, "app", "x"), { recursive: true });
  await writeFile(path.join(dir, "app", "[id]", "page.mjs"), "export const v = 1;\n");
  await writeFile(path.join(dir, "app", "x", "page.mjs"), "export const v = 'x';\n");
  git("add", ".");
  git("commit", "-q", "-m", "pages");
  git("switch", "-q", "-c", "glob");
  await writeFile(path.join(dir, "app", "[id]", "page.mjs"), "export const v = 2;\n");
  await writeFile(path.join(dir, "page.test.mjs"), "import { v } from './app/[id]/page.mjs';\nimport { v as x } from './app/x/page.mjs';\nif (v !== 2 || x !== 'x') process.exit(1);\n");
  git("add", ".");
  git("commit", "-q", "-m", "change");
  await redGreen(dir, path.join(dir, ".out"), "main", ["page.test.mjs"], 30_000, [process.execPath, "page.test.mjs"]);
  const result = JSON.parse(await readFile(path.join(dir, ".out", "red-green.json"), "utf8"));
  assert.equal(result.verdict, "proved");
  assert.deepEqual(result.reverted, ["M app/[id]/page.mjs"]);
  assert.equal(execFileSync("git", ["-C", dir, "status", "--porcelain", "--untracked-files=no"]).toString(), "");
});

test("redGreen refuses a dirty tree", async () => {
  const dir = await repo();
  await writeFile(path.join(dir, "sum.mjs"), "dirty\n");
  await assert.rejects(redGreen(dir, path.join(dir, ".out"), "main", ["sum.test.mjs"], 30_000, [process.execPath, "sum.test.mjs"]), /working tree has changes/);
});
