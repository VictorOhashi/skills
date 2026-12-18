// Mechanical parts of a PR proof: risk signals of the diff, the red-green run (tests from the head
// against production code from the base), the head stamp of the PR body and the risk label.
// Usage:
//   node pr-proof.mts signals <repo> <out-dir> [--base <ref>]
//   node pr-proof.mts red-green <repo> <out-dir> [--base <ref>] --keep <path>... [--timeout 15m] -- <command> [args...]
//   node pr-proof.mts stamp <body.md> --head <sha>
//   node pr-proof.mts label <owner/repo#number> --head <sha> --risk low|medium|high
//   node pr-proof.mts status <owner/repo#number>
// Requires Node 22.18+ (type stripping), git and, for label and status, an authenticated `gh`.
import { execFile, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

export type Change = { status: "A" | "M" | "D"; path: string; added: number; removed: number };

/**
 * Path heuristics shared in spirit with `send` (pr-state.mts) and `review-loop` (review-scope.mts).
 * Skills cannot import each other's scripts: keep the three copies of the first five areas in sync.
 */
const AREAS: [string, RegExp[]][] = [
  ["CI workflow", [/(^|\/)(\.github\/(workflows|actions)|\.circleci)\/|(^|\/)(\.gitlab-ci\.ya?ml|Jenkinsfile)$/]],
  ["infrastructure or deploy", [/(^|\/)(infra|terraform|k8s|kubernetes|helm|charts|deploy)\/|\.tf$|(^|\/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml)$/]],
  ["data migration", [/(^|\/)migrations?\/|\.sql$/]],
  ["authentication or permissions", [
    /(^|[/_.-])(o?auth2?(n|z|enticat\w*|ori[sz]\w*)?|permissions?|rbac|acl)([/_.-]|$)/i,
    /(^|[/a-z0-9])(O?Auth2?(n|z|enticat\w*|ori[sz]\w*)?|Permissions?)([A-Z/_.-]|$)/,
  ]],
  ["payment", [/(^|[/_.-])(payments?|billing)([/_.-]|$)/i, /(^|[/a-z0-9])(Payments?|Billing)([A-Z/_.-]|$)/]],
  ["public contract", [/(^|\/)(openapi|swagger)[^/]*\.(ya?ml|json)$|\.proto$|\.graphqls?$|(^|\/)schema\.(graphql|prisma)$/i]],
  ["configuration or environment", [/(^|\/)\.env[^/]*$|(^|\/)(config|configs|settings)\/|(^|\/)[^/]*\.config\.[cm]?[jt]s$/i]],
  ["dependency manifest", [/(^|\/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|go\.mod|Cargo\.toml|Gemfile|pom\.xml|build\.gradle(\.kts)?)$/]],
];

const LOCKFILE = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|poetry\.lock|uv\.lock|go\.sum|Cargo\.lock|Gemfile\.lock)$/;
const TEST = /(^|\/)(__tests__|tests?|spec|e2e)\/|[._-](test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/;

export function areas(files: string[]): { area: string; files: string[] }[] {
  return AREAS.flatMap(([area, patterns]) => {
    const hits = files.filter((f) => patterns.some((p) => p.test(f)));
    return hits.length ? [{ area, files: hits }] : [];
  });
}

export const isTest = (file: string): boolean => TEST.test(file);
export const isLockfile = (file: string): boolean => LOCKFILE.test(file);

/** Merges `git diff --name-status -z --no-renames` and `--numstat -z --no-renames` outputs. */
export function parseChanges(nameStatus: string, numstat: string): Change[] {
  const stats = new Map<string, { added: number; removed: number }>();
  for (const record of numstat.split("\0").filter(Boolean)) {
    const [added, removed, file] = record.split("\t");
    if (file) stats.set(file, { added: Number(added) || 0, removed: Number(removed) || 0 });
  }
  const parts = nameStatus.split("\0").filter(Boolean);
  const changes: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const code = parts[i]?.[0];
    const file = parts[i + 1] ?? "";
    const status = code === "A" || code === "D" ? code : "M";
    changes.push({ status, path: file, ...(stats.get(file) ?? { added: 0, removed: 0 }) });
  }
  return changes;
}

export type Signals = {
  base: string;
  head: string;
  files: number;
  added: number;
  removed: number;
  productionLines: number;
  productionFiles: number;
  tests: string[];
  lockfiles: string[];
  deleted: string[];
  areas: { area: string; files: string[] }[];
};

export function signals(base: string, head: string, changes: Change[]): Signals {
  const production = changes.filter((c) => !isTest(c.path) && !isLockfile(c.path));
  return {
    base,
    head,
    files: changes.length,
    added: changes.reduce((n, c) => n + c.added, 0),
    removed: changes.reduce((n, c) => n + c.removed, 0),
    productionLines: production.reduce((n, c) => n + c.added + c.removed, 0),
    productionFiles: production.length,
    tests: changes.filter((c) => isTest(c.path) && c.status !== "D").map((c) => c.path),
    lockfiles: changes.filter((c) => isLockfile(c.path)).map((c) => c.path),
    deleted: changes.filter((c) => c.status === "D").map((c) => c.path),
    areas: areas(changes.map((c) => c.path)),
  };
}

const code = (v: string): string => `\`${v.replace(/`/g, "'")}\``;
const list = (files: string[], max = 8): string => files.length
  ? `${files.slice(0, max).map(code).join(", ")}${files.length > max ? `, +${files.length - max}` : ""}`
  : "none";

export function renderSignals(s: Signals): string {
  return [
    `# pr-proof signals ${s.base.slice(0, 12)}..${s.head.slice(0, 12)}`,
    "",
    `- Files: ${s.files} (+${s.added} -${s.removed}); production: ${s.productionFiles} files, ${s.productionLines} lines (tests and lockfiles excluded)`,
    `- Tests changed: ${list(s.tests)}`,
    `- Lockfiles: ${list(s.lockfiles)}`,
    `- Deleted: ${list(s.deleted)}`,
    `- Path signals: ${s.areas.length ? s.areas.map((a) => `${a.area} (${list(a.files, 5)})`).join("; ") : "none"}`,
    "",
    "Path signals are heuristics: confirm each one in the diff, and look for sensitive areas the paths do not show.",
    "",
  ].join("\n");
}

// --- red-green ---

/** True when `file` is one of `keep` or inside a kept directory. */
export function kept(file: string, keep: string[]): boolean {
  return keep.some((k) => {
    const dir = k.replace(/\/+$/, "");
    return file === dir || file.startsWith(`${dir}/`);
  });
}

export type Run = { exit: number | null; signal: string | null; ms: number; timedOut: boolean; tail: string };
export type Verdict = "proved" | "no-red" | "red-error" | "green-failed";

/**
 * Green must pass and red must fail with an exit code. A red that passes means the tests do not catch
 * the change; a red that timed out or died by signal proves nothing.
 */
export function verdict(green: Run, red: Run | undefined): Verdict {
  if (green.exit !== 0 || green.timedOut) return "green-failed";
  if (!red || red.timedOut || red.exit === null) return "red-error";
  return red.exit !== 0 ? "proved" : "no-red";
}

export function tail(output: string, lines = 60): string {
  return output.split("\n").slice(-lines).join("\n").trimEnd();
}

// --- PR body stamp ---

/** Only a stamp on the first line is ours; a marker quoted further down is the author's text. */
export const STAMP = /^\s*<!-- pr-proof head=([0-9a-f]{7,40}) -->[^\S\n]*(?:\n|$)/;
/** Block of the old `issue-proof` skill at the top of the body; drop this once no open PR carries one. */
const LEGACY_BLOCK = /^\s*<!-- issue-proof:start head=[0-9a-f]{7,40} -->[\s\S]*?<!-- issue-proof:end -->\s*/;

/** Puts the stamp of `head` on the first line of the body, replacing an older stamp or legacy block; the rest is kept. */
export function applyStamp(body: string, head: string): string {
  const rest = body.replace(LEGACY_BLOCK, "").replace(STAMP, "").replace(/^\s+/, "");
  return `<!-- pr-proof head=${head} -->\n${rest}`;
}

export function stampHead(body: string): string | undefined {
  return STAMP.exec(body)?.[1];
}

export const RISKS = ["low", "medium", "high"] as const;
export type Risk = (typeof RISKS)[number];
export const RISK_LABELS: Record<Risk, { name: string; color: string; description: string }> = {
  low: { name: "risco:baixo", color: "0e8a16", description: "Origem: skill pr-proof. Risco de merge baixo" },
  medium: { name: "risco:medio", color: "fbca04", description: "Origem: skill pr-proof. Risco de merge médio" },
  high: { name: "risco:alto", color: "d93f0b", description: "Origem: skill pr-proof. Risco de merge alto" },
};

/** Legacy prefixes, removed when a PR gets its label; delete them once no open PR carries one. */
const LEGACY_RISK_PREFIXES: readonly string[] = ["autopilot:risco-", "risk:"];

/** A risk label under its current name or a legacy one; other `risco:` labels of the repository are not ours. */
export const isRiskLabel = (name: string): boolean =>
  Object.values(RISK_LABELS).some((l) => l.name === name) || LEGACY_RISK_PREFIXES.some((prefix) => name.startsWith(prefix));

/** The label edits that leave the PR with only the current label of `risk`. */
export function riskLabelChanges(labels: readonly string[], risk: Risk): { add: string | undefined; remove: string[] } {
  const name = RISK_LABELS[risk].name;
  return { add: labels.includes(name) ? undefined : name, remove: labels.filter((l) => isRiskLabel(l) && l !== name) };
}

// --- git, gh and processes ---

const exec = promisify(execFile);

async function cmd(bin: string, args: string[], cwd?: string): Promise<string> {
  const { stdout } = await exec(bin, args, { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** Literal pathspecs: changed paths like `app/[id]/page.tsx` must not match as globs. */
const git = (repo: string, args: string[]): Promise<string> => cmd("git", ["--literal-pathspecs", "-C", repo, ...args]);
const gh = (args: string[]): Promise<string> => cmd("gh", args);

async function resolveRange(repo: string, baseRef: string | undefined): Promise<{ root: string; base: string; head: string }> {
  const root = (await git(repo, ["rev-parse", "--show-toplevel"])).trim();
  let ref = baseRef;
  if (!ref) {
    ref = (await git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).catch(() => "")).trim();
    if (!ref) throw new Error("origin/HEAD is not set; pass --base <ref of the base branch>");
  }
  const base = (await git(root, ["merge-base", "HEAD", ref])).trim();
  const head = (await git(root, ["rev-parse", "HEAD"])).trim();
  return { root, base, head };
}

async function changes(root: string, base: string, head: string): Promise<Change[]> {
  const nameStatus = await git(root, ["diff", "--name-status", "-z", "--no-renames", base, head]);
  const numstat = await git(root, ["diff", "--numstat", "-z", "--no-renames", base, head]);
  return parseChanges(nameStatus, numstat);
}

/** Process group of the command now running, killed on timeout and on SIGINT or SIGTERM. */
let activeGroup: number | undefined;

function killGroup(pid: number | undefined): void {
  if (!pid) return;
  try { process.kill(-pid, "SIGKILL"); } catch { /* the group already exited */ }
}

function runCommand(argv: string[], cwd: string, timeoutMs: number): Promise<Run> {
  const [bin, ...args] = argv;
  if (!bin) throw new Error("missing command after --");
  const started = Date.now();
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    const child = spawn(bin, args, { cwd, stdio: ["ignore", "pipe", "pipe"], detached: true });
    activeGroup = child.pid;
    const keep = (chunk: Buffer): void => { output = tail(output + chunk.toString("utf8"), 400); };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, timeoutMs);
    const done = (exit: number | null, signal: string | null): void => {
      clearTimeout(timer);
      activeGroup = undefined;
      resolve({ exit, signal, ms: Date.now() - started, timedOut, tail: tail(output) });
    };
    child.on("error", (error) => { output += `\n${error.message}`; done(127, null); });
    child.on("close", (exit, signal) => done(exit, signal));
  });
}

async function dirty(root: string): Promise<string> {
  return (await git(root, ["status", "--porcelain", "--untracked-files=no"])).trim();
}

const NOT_RESTORED = "the tree did not return to the head; do not commit, inspect git status and restore the head first";

/** Puts every reverted path back to the head; the tree must end clean. */
async function restore(root: string, reverted: Change[]): Promise<void> {
  try {
    const paths = reverted.map((c) => c.path);
    await git(root, ["reset", "-q", "HEAD", "--", ...paths]);
    const inHead = reverted.filter((c) => c.status !== "D").map((c) => c.path);
    if (inHead.length) await git(root, ["checkout", "HEAD", "--", ...inHead]);
    for (const c of reverted.filter((r) => r.status === "D")) await rm(path.join(root, c.path), { force: true });
  } catch (error) {
    throw new Error(`${NOT_RESTORED}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Paths the head deleted but that still exist on disk (an untracked or ignored copy): red would overwrite them. */
async function localCopies(root: string, reverted: Change[]): Promise<string[]> {
  const found: string[] = [];
  for (const c of reverted.filter((r) => r.status === "D")) {
    if (await lstat(path.join(root, c.path)).then(() => true, () => false)) found.push(c.path);
  }
  return found;
}

export async function redGreen(repo: string, outDir: string, baseRef: string | undefined, keep: string[], timeoutMs: number, command: string[]): Promise<number> {
  const { root, base, head } = await resolveRange(repo, baseRef);
  const before = await dirty(root);
  if (before) throw new Error(`the working tree has changes; commit or set them aside first:\n${before}`);
  const all = await changes(root, base, head);
  const reverted = all.filter((c) => !kept(c.path, keep));
  if (!reverted.length) throw new Error("nothing to revert: every changed file is kept; red needs production code from the base");
  if (!all.some((c) => kept(c.path, keep))) throw new Error("no changed file matches --keep; pass the tests that prove the change");
  const copies = await localCopies(root, reverted);
  if (copies.length) throw new Error(`files deleted by the PR still exist on disk and red would overwrite them; move them away or --keep them: ${copies.join(", ")}`);

  const green = await runCommand(command, root, timeoutMs);
  let red: Run | undefined;
  if (green.exit === 0) {
    // The signal only stops the command; the finally below restores once and then exits.
    let interrupted = false;
    const stopOnSignal = (): void => {
      interrupted = true;
      killGroup(activeGroup);
    };
    process.once("SIGINT", stopOnSignal);
    process.once("SIGTERM", stopOnSignal);
    try {
      for (const c of reverted) {
        if (c.status === "A") await rm(path.join(root, c.path), { force: true });
        else await git(root, ["checkout", base, "--", c.path]);
      }
      red = await runCommand(command, root, timeoutMs);
    } finally {
      await restore(root, reverted);
      process.off("SIGINT", stopOnSignal);
      process.off("SIGTERM", stopOnSignal);
    }
    if (interrupted) throw new Error("interrupted: the tree is back at the head and red did not finish");
    const after = await dirty(root);
    if (after) throw new Error(`${NOT_RESTORED}:\n${after}`);
  }

  const result = {
    base,
    head,
    command,
    kept: all.filter((c) => kept(c.path, keep)).map((c) => c.path),
    reverted: reverted.map((c) => `${c.status} ${c.path}`),
    green,
    red,
    verdict: verdict(green, red),
  };
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "red-green.json"), `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${path.join(outDir, "red-green.json")}\nverdict: ${result.verdict} (green exit ${green.exit}${red ? `, red exit ${red.exit}` : ""})\n`);
  return 0;
}

async function signalsCommand(repo: string, outDir: string, baseRef: string | undefined): Promise<number> {
  const { root, base, head } = await resolveRange(repo, baseRef);
  const result = signals(base, head, await changes(root, base, head));
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "signals.json"), `${JSON.stringify(result, null, 2)}\n`);
  await writeFile(path.join(outDir, "signals.md"), renderSignals(result));
  process.stdout.write(`${path.join(outDir, "signals.md")}\n`);
  return 0;
}

export type PrRef = { owner: string; repo: string; number: number };

export function parsePrRef(arg: string): PrRef {
  const text = arg.trim();
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(text)
    ?? /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(text);
  if (!match?.[1] || !match[2] || !match[3]) throw new Error(`Expected owner/repo#number or a PR URL, got: ${arg}`);
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

async function readPr(ref: PrRef): Promise<{ head: string; body: string; labels: string[] }> {
  const pr = obj(JSON.parse(await gh(["api", `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`])));
  const labels = (Array.isArray(pr.labels) ? pr.labels : []).map((l) => str(obj(l).name));
  return { head: str(obj(pr.head).sha), body: str(pr.body), labels };
}

const HEAD_WAIT_MS = 180_000;
const HEAD_POLL_MS = 15_000;

async function stamp(bodyFile: string, head: string): Promise<number> {
  const body = await readFile(bodyFile, "utf8");
  if (!body.trim()) throw new Error("the body file is empty");
  await writeFile(bodyFile, applyStamp(body, head));
  process.stdout.write(`${bodyFile}: stamped head ${head.slice(0, 12)}\n`);
  return 0;
}

async function label(arg: string, head: string, risk: Risk): Promise<number> {
  const ref = parsePrRef(arg);
  let pr = await readPr(ref);
  // GitHub shows a fresh push late: wait for it before calling the head changed.
  for (let waited = 0; pr.head !== head && waited < HEAD_WAIT_MS; waited += HEAD_POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, HEAD_POLL_MS));
    pr = await readPr(ref);
  }
  if (pr.head !== head) {
    process.stdout.write(`head changed: the PR is at ${pr.head}, the proof covers ${head}; prove the new head\n`);
    return 2;
  }
  const wanted = RISK_LABELS[risk];
  const exists = await gh(["api", `repos/${ref.owner}/${ref.repo}/labels/${encodeURIComponent(wanted.name)}`]).then(() => true, () => false);
  if (!exists) await gh(["api", "-X", "POST", `repos/${ref.owner}/${ref.repo}/labels`, "-f", `name=${wanted.name}`, "-f", `color=${wanted.color}`, "-f", `description=${wanted.description}`]);
  const issue = `repos/${ref.owner}/${ref.repo}/issues/${ref.number}`;
  const changes = riskLabelChanges(pr.labels, risk);
  for (const old of changes.remove) await gh(["api", "-X", "DELETE", `${issue}/labels/${encodeURIComponent(old)}`]);
  if (changes.add) await gh(["api", "-X", "POST", `${issue}/labels`, "-f", `labels[]=${changes.add}`]);
  process.stdout.write(`${ref.owner}/${ref.repo}#${ref.number}: ${wanted.name} (head ${head.slice(0, 12)})\n`);
  return 0;
}

async function status(arg: string): Promise<number> {
  const pr = await readPr(parsePrRef(arg));
  const proven = stampHead(pr.body);
  const state = !proven ? "missing" : pr.head.startsWith(proven) ? "current" : "stale";
  process.stdout.write(`${JSON.stringify({ state, head: pr.head, proven: proven ?? null, risk: pr.labels.find(isRiskLabel) ?? null })}\n`);
  return 0;
}

// --- CLI ---

export type Args = { command: string; positional: string[]; flags: Map<string, string>; keep: string[]; rest: string[] };

export function parseArgs(argv: string[]): Args {
  const [command = "", ...tokens] = argv;
  const split = tokens.indexOf("--");
  const own = split === -1 ? tokens : tokens.slice(0, split);
  const rest = split === -1 ? [] : tokens.slice(split + 1);
  const positional: string[] = [];
  const flags = new Map<string, string>();
  const keep: string[] = [];
  for (let i = 0; i < own.length; i++) {
    const arg = own[i] ?? "";
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const value = own[++i];
    if (value === undefined) throw new Error(`${arg} expects a value`);
    if (arg === "--keep") keep.push(value);
    else flags.set(arg, value);
  }
  return { command, positional, flags, keep, rest };
}

export function parseDuration(text: string): number {
  const match = /^(\d+(?:\.\d+)?)(s|m|h)$/.exec(text.trim());
  if (!match?.[1] || !match[2]) throw new Error(`Expected a duration like 90s, 15m or 1h, got: ${text}`);
  return Number(match[1]) * { s: 1_000, m: 60_000, h: 3_600_000 }[match[2] as "s" | "m" | "h"];
}

const USAGE = `Usage: pr-proof.mts signals <repo> <out-dir> [--base <ref>]
       pr-proof.mts red-green <repo> <out-dir> [--base <ref>] --keep <path>... [--timeout 15m] -- <command> [args...]
       pr-proof.mts stamp <body.md> --head <sha>
       pr-proof.mts label <owner/repo#number> --head <sha> --risk low|medium|high
       pr-proof.mts status <owner/repo#number>
`;

async function main(argv: string[]): Promise<number> {
  const { command, positional, flags, keep, rest } = parseArgs(argv);
  const [first, second] = positional;
  if (command === "signals" && first && second) return signalsCommand(path.resolve(first), path.resolve(second), flags.get("--base"));
  if (command === "red-green" && first && second) {
    if (!keep.length) throw new Error("red-green expects at least one --keep <test path>");
    if (!rest.length) throw new Error("red-green expects the test command after --");
    return redGreen(path.resolve(first), path.resolve(second), flags.get("--base"), keep, parseDuration(flags.get("--timeout") ?? "15m"), rest);
  }
  if ((command === "stamp" || command === "label") && first) {
    const head = flags.get("--head") ?? "";
    if (!/^[0-9a-f]{40}$/.test(head)) throw new Error("--head expects the full 40-character SHA");
    if (command === "stamp") return stamp(path.resolve(first), head);
    const risk = flags.get("--risk") as Risk;
    if (!RISKS.includes(risk)) throw new Error(`--risk expects one of ${RISKS.join(", ")}`);
    return label(first, head, risk);
  }
  if (command === "status" && first) return status(first);
  process.stderr.write(USAGE);
  return 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
