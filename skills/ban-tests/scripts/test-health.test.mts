import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { measure, parseArgs, parseJunit, render, summarize, type Case, type Run } from "./test-health.mts";

const dirs: string[] = [];
after(async () => { for (const dir of dirs) await rm(dir, { recursive: true, force: true }); });

const run = (cases: Case[] | undefined): Run => ({ exit: 0, ms: 1, timedOut: false, tail: "", cases, error: cases ? undefined : "the command wrote no JUnit report" });
const c = (id: string, status: Case["status"], seconds = 0.01): Case => ({ id, file: "a.test.ts", status, seconds });

test("parseJunit reads Vitest reports: file as classname, nested describe in the name", () => {
  const xml = `<?xml version="1.0"?>
<testsuites><testsuite name="src/cart.test.ts" tests="3">
  <testcase classname="src/cart.test.ts" name="cart &gt; applies the coupon" time="0.012"></testcase>
  <testcase classname="src/cart.test.ts" name="cart &gt; rejects expired coupon" time="1.5">
    <failure message="expected 0"><![CDATA[at <anonymous> <testcase name="fake"/>]]></failure>
  </testcase>
  <testcase classname="src/cart.test.ts" name="cart &gt; todo" time="0"><skipped/></testcase>
</testsuite></testsuites>`;
  assert.deepEqual(parseJunit(xml), [
    { id: "src/cart.test.ts > cart > applies the coupon", file: "src/cart.test.ts", status: "passed", seconds: 0.012 },
    { id: "src/cart.test.ts > cart > rejects expired coupon", file: "src/cart.test.ts", status: "failed", seconds: 1.5 },
    { id: "src/cart.test.ts > cart > todo", file: "src/cart.test.ts", status: "skipped", seconds: 0 },
  ]);
});

test("parseJunit reads pytest and gotestsum reports: self-closing cases, file attribute, error as failure", () => {
  const xml = `<testsuites><testsuite name="pytest">
<testcase classname="tests.test_orders" name="test_total" file="tests/test_orders.py" time="0.2"/>
<testcase classname="tests.test_orders" name="test_refund" time="0.3"><error message="boom"/></testcase>
</testsuite><testsuite name="example.com/pkg/clock" file="">
<testcase classname="example.com/pkg/clock" name="TestTick" time="2.0"/>
</testsuite></testsuites>`;
  assert.deepEqual(parseJunit(xml).map((x) => [x.id, x.file, x.status]), [
    ["tests/test_orders.py > pytest > tests.test_orders > test_total", "tests/test_orders.py", "passed"],
    ["pytest > tests.test_orders > test_refund", "tests.test_orders", "failed"],
    ["example.com/pkg/clock > TestTick", "example.com/pkg/clock", "passed"],
  ]);
});

test("parseJunit keeps node --test cases with the same name in different files and describes apart", () => {
  const xml = `<testsuites>
<testcase name="top" time="0.1" classname="test" file="/r/a.test.mjs"/>
<testsuite name="outer"><testsuite name="inner">
<testcase name="works" time="0.1" classname="outer.inner" file="/r/a.test.mjs"/>
</testsuite></testsuite>
<testcase name="top" time="0.1" classname="test" file="/r/b.test.mjs"/>
<testsuite name="other"><testsuite name="inner">
<testcase name="works" time="0.1" classname="other.inner" file="/r/a.test.mjs"/>
</testsuite></testsuite>
<!-- <testcase name="ghost"/> -->
</testsuites>`;
  assert.deepEqual(parseJunit(xml).map((x) => x.id), [
    "/r/a.test.mjs > test > top",
    "/r/a.test.mjs > outer > inner > works",
    "/r/b.test.mjs > test > top",
    "/r/a.test.mjs > other > inner > works",
  ]);
});

test("parseJunit makes file paths inside the repository relative, in the id too", () => {
  const xml = `<testsuites><testcase name="top" classname="test" file="/r/a.test.mjs"/><testcase name="x" classname="test" file="/other/b.test.mjs"/></testsuites>`;
  assert.deepEqual(parseJunit(xml, "/r").map((x) => [x.id, x.file]), [["a.test.mjs > test > top", "a.test.mjs"], ["/other/b.test.mjs > test > x", "/other/b.test.mjs"]]);
});

test("parseJunit drops a jest-junit classname that repeats the name", () => {
  const xml = `<testsuites><testsuite name="cart"><testcase classname="applies coupon" name="applies coupon" time="0.1"/></testsuite></testsuites>`;
  assert.deepEqual(parseJunit(xml).map((x) => [x.id, x.file]), [["cart > applies coupon", "applies coupon"]]);
});

test("parseJunit keeps cases after a CDATA that holds an unclosed comment", () => {
  const xml = `<testsuite name="s"><testcase classname="s" name="a"><failure><![CDATA[<!-- truncated]]></failure></testcase>
<testcase classname="s" name="b"/><!-- end --></testsuite>`;
  assert.deepEqual(parseJunit(xml).map((x) => [x.id, x.status]), [["s > a", "failed"], ["s > b", "passed"]]);
});

test("summarize separates tests that alternate from tests that always fail", () => {
  const health = summarize([
    run([c("a", "passed"), c("b", "failed"), c("s", "skipped")]),
    run([c("a", "failed"), c("b", "failed"), c("s", "skipped")]),
    run([c("a", "passed"), c("b", "failed"), c("s", "skipped")]),
  ], 10);
  assert.deepEqual(health.flaky.map((s) => [s.id, s.passed, s.failed]), [["a", 2, 1]]);
  assert.deepEqual(health.failing.map((s) => s.id), ["b"]);
});

test("summarize ranks slow tests by median, so one slow run does not lead the list", () => {
  const health = summarize([
    run([c("spike", "passed", 9), c("steady", "passed", 2)]),
    run([c("spike", "passed", 0.1), c("steady", "passed", 2)]),
    run([c("spike", "passed", 0.1), c("steady", "passed", 2)]),
  ], 1);
  assert.deepEqual(health.slow.map((s) => [s.id, s.medianSeconds, s.maxSeconds]), [["steady", 2, 2]]);
});

test("summarize ignores runs without a report and lists tests missing from a reported run", () => {
  const health = summarize([run([c("a", "passed"), c("b", "passed")]), run(undefined), run([c("a", "passed")])], 10);
  assert.equal(health.reported, 2);
  assert.deepEqual(health.partial.map((s) => s.id), ["b"]);
  assert.match(render(health, [run([]), run(undefined), run([])]), /sem relatorio \(the command wrote no JUnit report\)/);
});

test("render does not call a single reported run free of flaky tests", () => {
  const runs = [run([c("a", "passed")])];
  assert.match(render(summarize(runs, 10), runs), /Menos de 2 runs com relatorio: sem comparacao\./);
});

test("parseArgs requires the repo and the command and validates numbers and durations", () => {
  assert.deepEqual(parseArgs(["repo", "--runs", "5", "--budget", "90s", "--", "pnpm", "vitest", "--outputFile={junit}"]), {
    repo: "repo", runs: 5, budgetMs: 90_000, top: 10, command: ["pnpm", "vitest", "--outputFile={junit}"],
  });
  assert.throws(() => parseArgs(["repo"]), /missing command after --/);
  assert.throws(() => parseArgs(["--", "x"]), /missing <repo>/);
  assert.throws(() => parseArgs(["repo", "--runs", "0", "--", "x"]), /positive integer/);
  assert.throws(() => parseArgs(["repo", "--budget", "10", "--", "x"]), /invalid duration/);
});

async function fakeSuite(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "test-health-test-"));
  dirs.push(dir);
  // Fails "flips" on the second run only, counting runs in a file beside the script.
  await writeFile(path.join(dir, "suite.mjs"), `
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const counter = new URL("./count", import.meta.url);
const n = existsSync(counter) ? Number(readFileSync(counter, "utf8")) + 1 : 1;
writeFileSync(counter, String(n));
const out = process.argv[2] ?? process.env.TEST_HEALTH_JUNIT;
const flip = n === 2 ? '<testcase classname="s" name="flips" time="0.1"><failure/></testcase>' : '<testcase classname="s" name="flips" time="0.1"/>';
writeFileSync(out, '<testsuite name="s"><testcase classname="s" name="stable" time="0.5"/>' + flip + '</testsuite>');
`);
  return dir;
}

test("measure runs the command each time with a fresh report path, by placeholder or environment", async () => {
  const dir = await fakeSuite();
  const byPlaceholder = await measure({ repo: dir, runs: 3, budgetMs: 60_000, top: 10, command: [process.execPath, "suite.mjs", "{junit}"] });
  assert.deepEqual(summarize(byPlaceholder, 10).flaky.map((s) => s.id), ["s > flips"]);
  const byEnv = await measure({ repo: dir, runs: 2, budgetMs: 60_000, top: 10, command: [process.execPath, "suite.mjs"] });
  assert.equal(byEnv.filter((r) => r.cases).length, 2);
});

test("measure kills the run that passes the budget and starts no other", async () => {
  const dir = await fakeSuite();
  const runs = await measure({ repo: dir, runs: 3, budgetMs: 300, top: 10, command: [process.execPath, "-e", "setTimeout(() => {}, 10_000)"] });
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.timedOut, true);
  assert.equal(runs[0]!.cases, undefined);
});

test("measure ends the run when the command exits, killing processes it left behind", async () => {
  const dir = await fakeSuite();
  const leak = `require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: "inherit" }).unref(); require("node:child_process").execFileSync(process.execPath, ["suite.mjs", process.env.TEST_HEALTH_JUNIT]);`;
  const runs = await measure({ repo: dir, runs: 1, budgetMs: 8_000, top: 10, command: [process.execPath, "-e", leak] });
  assert.equal(runs[0]!.timedOut, false);
  assert.ok(runs[0]!.ms < 4_000, `run took ${runs[0]!.ms}ms`);
  assert.equal(runs[0]!.cases?.length, 2);
});
