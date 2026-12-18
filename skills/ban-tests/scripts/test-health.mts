// Runs a test command several times, reads the JUnit XML report of each run and lists the tests that
// alternate between pass and fail, the ones that fail in every run, and the slowest ones by median duration.
// The command writes its report to the path in {junit} (replaced in each argument) or in $TEST_HEALTH_JUNIT.
// Usage: node test-health.mts <repo> [--runs 3] [--budget 10m] [--top 10] -- <command> [args...]
// Requires Node 22.18+ (type stripping).
import { spawn } from "node:child_process";
import { realpathSync, rmSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type Status = "passed" | "failed" | "skipped";
/** One test case of one JUnit report. */
export type Case = { id: string; file: string; status: Status; seconds: number };
export type Run = { exit: number | null; ms: number; timedOut: boolean; tail: string; cases: Case[] | undefined; error: string | undefined };
export type TestStats = { id: string; file: string; seen: number; passed: number; failed: number; medianSeconds: number; maxSeconds: number };
export type Health = {
  runs: number;
  reported: number;
  flaky: TestStats[];
  failing: TestStats[];
  slow: TestStats[];
  totalSeconds: number;
  partial: TestStats[];
};
export type Args = { repo: string; runs: number; budgetMs: number; top: number; command: string[] };

const PLACEHOLDER = "{junit}";
const ENV_VAR = "TEST_HEALTH_JUNIT";
const TAG = /<(\/?)(testsuite|testcase|failure|error|skipped)\b((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>/g;
const ATTR = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) => {
    if (code[0] === "#") return String.fromCodePoint(code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10));
    return ENTITIES[code] ?? whole;
  });
}

function attrs(source: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const m of source.matchAll(ATTR)) found[m[1]!] = decode(m[2] ?? m[3] ?? "");
  return found;
}

/** An absolute file path inside the repository, made relative to it; anything else as written. */
function relative(repo: string | undefined, file: string): string {
  if (!repo || !path.isAbsolute(file)) return file;
  const rel = path.relative(path.resolve(repo), file);
  return rel && !rel.startsWith("..") ? rel : file;
}

/** Test cases of a JUnit XML report, as Vitest, Jest (jest-junit), pytest, gotestsum and JUnit write it; file paths inside `repo` become relative. */
export function parseJunit(xml: string, repo?: string): Case[] {
  const body = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  const suites: Record<string, string>[] = [];
  const cases: Case[] = [];
  let open: Case | undefined;
  for (const m of body.matchAll(TAG)) {
    const [, closing, tag, rawAttrs, selfClosing] = m;
    if (tag === "testsuite") {
      if (closing) suites.pop();
      else if (!selfClosing) suites.push(attrs(rawAttrs!));
      continue;
    }
    if (tag === "testcase") {
      if (closing) { open = undefined; continue; }
      const a = attrs(rawAttrs!);
      const name = a.name ?? "";
      const names = suites.map((x) => x.name ?? "").filter(Boolean);
      const file = relative(repo, a.file || suites.findLast((x) => x.file)?.file || "");
      // node --test writes the describe path as a dotted classname; jest-junit repeats the name as classname.
      const classname = a.classname === names.join(".") ? "" : a.classname ?? "";
      const scope = [...new Set([file, ...names, classname].filter((x) => x && x !== name))];
      const item: Case = {
        id: [...scope, name].join(" > "),
        file: file || a.classname || names.at(-1) || "",
        status: "passed",
        seconds: Number(a.time) || 0,
      };
      cases.push(item);
      open = selfClosing ? undefined : item;
      continue;
    }
    if (!open || closing) continue;
    if (tag === "skipped") { if (open.status === "passed") open.status = "skipped"; }
    else open.status = "failed";
  }
  return cases;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Aggregates the reports of every run; a test is identified by its id, and repeated ids in one run count apart. */
export function summarize(runs: Run[], top: number): Health {
  const byId = new Map<string, { file: string; statuses: Status[]; seconds: number[] }>();
  const reports = runs.filter((r) => r.cases);
  for (const run of reports) {
    for (const c of run.cases!) {
      const entry = byId.get(c.id) ?? { file: c.file, statuses: [], seconds: [] };
      entry.statuses.push(c.status);
      if (c.status !== "skipped") entry.seconds.push(c.seconds);
      byId.set(c.id, entry);
    }
  }
  const stats: TestStats[] = [...byId].map(([id, e]) => ({
    id,
    file: e.file,
    seen: e.statuses.length,
    passed: e.statuses.filter((s) => s === "passed").length,
    failed: e.statuses.filter((s) => s === "failed").length,
    medianSeconds: e.seconds.length ? median(e.seconds) : 0,
    maxSeconds: e.seconds.length ? Math.max(...e.seconds) : 0,
  }));
  const timed = stats.filter((s) => s.passed + s.failed > 0);
  return {
    runs: runs.length,
    reported: reports.length,
    flaky: stats.filter((s) => s.passed > 0 && s.failed > 0),
    failing: stats.filter((s) => s.failed > 0 && s.passed === 0),
    slow: [...timed].sort((a, b) => b.medianSeconds - a.medianSeconds).slice(0, top),
    totalSeconds: timed.reduce((sum, s) => sum + s.medianSeconds, 0),
    partial: stats.filter((s) => s.seen < reports.length),
  };
}

const seconds = (value: number): string => `${value.toFixed(value < 10 ? 2 : 1)}s`;
const row = (s: TestStats): string => `- ${s.id} (${s.file}): ${s.passed} pass, ${s.failed} fail em ${s.seen} runs; mediana ${seconds(s.medianSeconds)}, max ${seconds(s.maxSeconds)}`;

export function render(health: Health, runs: Run[]): string {
  const lines = [`# Saude dos testes`, ``, `Runs: ${health.reported} com relatorio de ${health.runs} executados.`];
  runs.forEach((r, i) => {
    const state = r.timedOut ? "timeout" : `exit ${r.exit}`;
    lines.push(`- run ${i + 1}: ${state}, ${seconds(r.ms / 1000)}, ${r.cases ? `${r.cases.length} testes` : `sem relatorio (${r.error})`}`);
    if (!r.cases && r.tail) lines.push("", "```text", r.tail, "```");
  });
  const section = (title: string, items: TestStats[], empty: string): void => {
    lines.push(``, `## ${title}`, ``, ...(items.length ? items.map(row) : [empty]));
  };
  section("Alternam entre pass e fail", health.flaky, health.reported < 2 ? "Menos de 2 runs com relatorio: sem comparacao." : "Nenhum.");
  section("Falham em todos os runs", health.failing, "Nenhum.");
  const share = (s: TestStats): string => health.totalSeconds ? ` (${Math.round((100 * s.medianSeconds) / health.totalSeconds)}% da soma das medianas)` : "";
  lines.push(``, `## Mais lentos pela mediana`, ``, `Soma das medianas: ${seconds(health.totalSeconds)}.`);
  lines.push(...(health.slow.length ? health.slow.map((s) => `${row(s)}${share(s)}`) : ["Nenhum teste com duracao."]));
  section("Ausentes em algum run com relatorio", health.partial, "Nenhum.");
  return `${lines.join("\n")}\n`;
}

/** Process group of the run now running, killed on timeout and on SIGINT or SIGTERM. */
let activeGroup: number | undefined;

function killGroup(pid: number | undefined): void {
  if (!pid) return;
  try { process.kill(-pid, "SIGKILL"); } catch { /* the group already exited */ }
}

const TAIL_LINES = 20;

function tail(text: string): string {
  return text.trimEnd().split("\n").slice(-TAIL_LINES).join("\n");
}

function runOnce(argv: string[], cwd: string, junit: string, timeoutMs: number): Promise<Omit<Run, "cases" | "error">> {
  const [bin, ...args] = argv.map((arg) => arg.replaceAll(PLACEHOLDER, junit));
  const started = Date.now();
  return new Promise((resolve) => {
    let timedOut = false;
    let output = "";
    const child = spawn(bin!, args, { cwd, stdio: ["ignore", "pipe", "pipe"], detached: true, env: { ...process.env, [ENV_VAR]: junit } });
    activeGroup = child.pid;
    const keep = (chunk: Buffer): void => { output = (output + chunk.toString("utf8")).slice(-16_000); };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => { timedOut = true; killGroup(child.pid); }, timeoutMs);
    const done = (exit: number | null): void => {
      clearTimeout(timer);
      activeGroup = undefined;
      resolve({ exit, ms: Date.now() - started, timedOut, tail: tail(output) });
    };
    child.on("error", (error) => { output += `\n${error.message}`; done(127); });
    // A process left behind by the test command would hold the pipes open until the budget ends.
    child.on("exit", () => killGroup(child.pid));
    child.on("close", (exit) => done(exit));
  });
}

/** Temporary folder of the reports, removed on SIGINT or SIGTERM too. */
let reportDir: string | undefined;

/** Runs the command up to `runs` times, starting no run after the budget ends and killing the one that passes it. */
export async function measure(args: Args): Promise<Run[]> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "test-health-"));
  reportDir = dir;
  const deadline = Date.now() + args.budgetMs;
  const runs: Run[] = [];
  try {
    for (let i = 0; i < args.runs && Date.now() < deadline; i++) {
      const junit = path.join(dir, `run-${i + 1}.xml`);
      const run = await runOnce(args.command, args.repo, junit, deadline - Date.now());
      const xml = await readFile(junit, "utf8").catch(() => undefined);
      const cases = xml === undefined ? undefined : parseJunit(xml, args.repo);
      const error = xml === undefined ? "the command wrote no JUnit report" : cases!.length ? undefined : "the JUnit report has no test cases";
      runs.push({ ...run, cases: error ? undefined : cases, error });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
    reportDir = undefined;
  }
  return runs;
}

function duration(value: string): number {
  const m = /^(\d+)(s|m|h)$/.exec(value);
  if (!m) throw new Error(`invalid duration: ${value} (use 90s, 10m or 1h)`);
  return Number(m[1]) * { s: 1_000, m: 60_000, h: 3_600_000 }[m[2] as "s" | "m" | "h"];
}

function count(name: string, value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} needs a positive integer`);
  return n;
}

export function parseArgs(argv: string[]): Args {
  const split = argv.indexOf("--");
  if (split < 0 || split === argv.length - 1) throw new Error("missing command after --");
  const command = argv.slice(split + 1);
  const options = argv.slice(0, split);
  const parsed: Args = { repo: "", runs: 3, budgetMs: duration("10m"), top: 10, command };
  for (let i = 0; i < options.length; i++) {
    const option = options[i]!;
    if (!option.startsWith("--")) {
      if (parsed.repo) throw new Error(`unexpected argument: ${option}`);
      parsed.repo = option;
      continue;
    }
    const value = options[++i];
    if (value === undefined) throw new Error(`${option} needs a value`);
    if (option === "--runs") parsed.runs = count("runs", value);
    else if (option === "--budget") parsed.budgetMs = duration(value);
    else if (option === "--top") parsed.top = count("top", value);
    else throw new Error(`unknown option: ${option}`);
  }
  if (!parsed.repo) throw new Error("missing <repo>");
  if (!command.some((arg) => arg.includes(PLACEHOLDER))) {
    process.stderr.write(`note: no ${PLACEHOLDER} in the command; it must write the report to $${ENV_VAR}\n`);
  }
  return parsed;
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const runs = await measure({ ...args, repo: path.resolve(args.repo) });
  process.stdout.write(render(summarize(runs, args.top), runs));
  return runs.some((r) => r.cases) ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      killGroup(activeGroup);
      if (reportDir) rmSync(reportDir, { recursive: true, force: true });
      process.exit(signal === "SIGINT" ? 130 : 143);
    });
  }
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    },
  );
}
