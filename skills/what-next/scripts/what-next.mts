// Lists the open GitHub issues and PRs assigned to the viewer, or authored by the viewer with no
// assignee, with idle time and GitHub-side signals, and stamps the last triage time at the end of
// an item's body.
// Usage:
//   node what-next.mts collect <out-dir> [--owner <org-or-user>]... [--stale 12h] [--now <ISO>]
//   node what-next.mts stamp <out-dir> <owner/repo#number | URL>... [--dry-run]
// Requires Node 22.18+ (type stripping) and an authenticated `gh`.
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

export type Ref = { owner: string; repo: string; number: number };
export type Stamp = { at: string; activity: string };
export type Item = {
  kind: "Issue" | "PullRequest";
  repo: string;
  number: number;
  title: string;
  url: string;
  roles: ("author" | "assignee")[];
  createdAt: string;
  updatedAt: string;
  activityAt: string;
  idleHours: number;
  stale: boolean;
  stamp: Stamp | undefined;
  signals: string[];
  keys: string[];
};

const MAX_ITEMS = 500;
const STAMP_WINDOW_MS = 5 * 60 * 1000;
const ISO = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z`;
/** Only a well-formed block at the very end of the body is ours; a quoted marker elsewhere is user text. */
const BLOCK = new RegExp(String.raw`(?:\r?\n)*<!-- what-next at=(${ISO}) activity=(${ISO}) -->\r?\n<sub>[^\r\n<]*</sub>\r?\n<!-- what-next:end -->\s*$`);

/** Accepts `owner/repo#123` or an issue/PR URL. A bare number is rejected: the repo must be explicit. */
export function parseRef(arg: string): Ref {
  const text = arg.trim();
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)(?:[/?#].*)?$/.exec(text)
    ?? /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(text);
  if (!match?.[1] || !match[2] || !match[3]) throw new Error(`Expected owner/repo#number or an issue/PR URL, got: ${arg}`);
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}

export function parseDuration(text: string): number {
  const match = /^(\d+(?:\.\d+)?)(m|h|d)$/.exec(text.trim());
  if (!match?.[1] || !match[2]) throw new Error(`Expected a duration like 30m, 12h or 2d, got: ${text}`);
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2] as "m" | "h" | "d"];
  return Number(match[1]) * unit;
}

export function parseStamp(body: string): Stamp | undefined {
  const match = BLOCK.exec(body);
  return match?.[1] && match[2] ? { at: match[1], activity: match[2] } : undefined;
}

/** `2026-12-10 14:32 (UTC-03:00)` in the given offset (minutes east of UTC). */
export function formatLocal(date: Date, offsetMinutes: number): string {
  const local = new Date(date.getTime() + offsetMinutes * 60_000).toISOString();
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  const offset = `${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
  return `${local.slice(0, 10)} ${local.slice(11, 16)} (UTC${sign}${offset})`;
}

/** Replaces the what-next block at the end of the body, or appends one. The rest of the body is kept byte for byte. */
export function applyStamp(body: string, now: Date, activity: string, offsetMinutes: number): string {
  const match = BLOCK.exec(body);
  const rest = (match ? body.slice(0, match.index) : body).trimEnd();
  const block = [
    `<!-- what-next at=${now.toISOString()} activity=${activity} -->`,
    `<sub>what-next · ${formatLocal(now, offsetMinutes)}</sub>`,
    "<!-- what-next:end -->",
  ].join("\n");
  return rest ? `${rest}\n\n${block}\n` : `${block}\n`;
}

/**
 * Stamping edits the body and moves `updatedAt`. When `updatedAt` is within a few minutes of the
 * stamp, the item had no activity of its own since then: use the activity the stamp carried,
 * or a later comment or commit.
 */
export function activityAt(updatedAt: string, stamp: Stamp | undefined, others: (string | undefined)[]): string {
  if (!stamp || Date.parse(updatedAt) > Date.parse(stamp.at) + STAMP_WINDOW_MS) return updatedAt;
  return [stamp.activity, ...others].filter((v): v is string => !!v).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
}

export function checkboxes(body: string): { done: number; total: number } {
  const done = body.match(/^\s*[-*] \[[xX]\] /gm)?.length ?? 0;
  const open = body.match(/^\s*[-*] \[ \] /gm)?.length ?? 0;
  return { done, total: done + open };
}

// --- GitHub response parsing: the payload is untrusted until converted here. ---

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const nodes = (v: unknown): Json[] => arr(obj(v).nodes).map(obj);

export function parseNode(raw: unknown, viewer: string, now: Date, staleMs: number): Item | undefined {
  const node = obj(raw);
  const kind = node.__typename;
  if (kind !== "Issue" && kind !== "PullRequest") return undefined;
  const repo = str(obj(node.repository).nameWithOwner);
  const number = Number(node.number);
  const body = str(node.body);
  const updatedAt = str(node.updatedAt);
  const stamp = parseStamp(body);
  const lastComment = str(nodes(node.comments)[0]?.createdAt) || undefined;
  const lastCommit = str(obj(nodes(node.commits)[0]?.commit).committedDate) || undefined;
  const activity = activityAt(updatedAt, stamp, [lastComment, lastCommit]);
  const idleMs = now.getTime() - Date.parse(activity);
  const roles: Item["roles"] = [];
  if (str(obj(node.author).login) === viewer) roles.push("author");
  if (nodes(node.assignees).some((a) => str(a.login) === viewer)) roles.push("assignee");

  const signals: string[] = [];
  const keys = [str(node.url), `${repo}#${number}`, `#${number}`];
  const boxes = checkboxes(body.replace(BLOCK, ""));
  if (boxes.total > 0) signals.push(`checkboxes ${boxes.done}/${boxes.total}`);
  if (kind === "Issue") {
    for (const pr of nodes(node.closedByPullRequestsReferences)) {
      const prRepo = obj(pr.repository);
      const base = str(pr.baseRefName);
      const offDefault = base && base !== str(obj(prRepo.defaultBranchRef).name) ? ` into ${base}` : "";
      signals.push(`pr ${str(prRepo.nameWithOwner)}#${Number(pr.number)} ${str(pr.state).toLowerCase()}${offDefault}`);
    }
  } else {
    const head = str(node.headRefName);
    if (head) keys.push(head);
    if (node.isDraft === true) signals.push("draft");
    const checks = str(obj(obj(nodes(node.commits)[0]?.commit).statusCheckRollup).state);
    if (checks) signals.push(`checks ${checks.toLowerCase()}`);
    if (str(node.reviewDecision)) signals.push(`review ${str(node.reviewDecision).toLowerCase()}`);
    if (node.mergeable === "CONFLICTING") signals.push("conflict");
    for (const issue of nodes(node.closingIssuesReferences)) signals.push(`closes #${Number(issue.number)}`);
  }

  return {
    kind,
    repo,
    number,
    title: str(node.title),
    url: str(node.url),
    roles,
    createdAt: str(node.createdAt),
    updatedAt,
    activityAt: activity,
    idleHours: Math.round(idleMs / 360_000) / 10,
    stale: idleMs >= staleMs,
    stamp,
    signals,
    keys,
  };
}

/** Stale items first, then the longest idle. */
export function render(items: Item[], staleText: string, truncated = false): string {
  const sorted = [...items].sort((a, b) => Number(b.stale) - Number(a.stale) || b.idleHours - a.idleHours);
  const lines = [
    `# what-next: ${items.length} items, ${items.filter((i) => i.stale).length} idle for ${staleText} or more`,
    "",
    ...(truncated ? [`Truncated: the search stopped at ${MAX_ITEMS} items per search query. Narrow it with --owner.`, ""] : []),
    "| Item | Kind | Role | Idle (h) | Stale | Signals | Title |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const i of sorted) {
    const title = i.title.replaceAll("|", "\\|");
    lines.push(`| [${i.repo}#${i.number}](${i.url}) | ${i.kind === "Issue" ? "issue" : "pr"} | ${i.roles.join(", ")} | ${i.idleHours} | ${i.stale ? "yes" : "no"} | ${i.signals.join("; ")} | ${title} |`);
  }
  return `${lines.join("\n")}\n`;
}

// --- gh calls ---

const run = promisify(execFile);

async function gh(args: string[]): Promise<string> {
  const { stdout } = await run("gh", args, { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

const SEARCH = `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 50, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on Issue {
        number title url body createdAt updatedAt
        repository { nameWithOwner } author { login } assignees(first: 20) { nodes { login } }
        comments(last: 1) { nodes { createdAt } }
        closedByPullRequestsReferences(first: 10, includeClosedPrs: true) {
          nodes { number state baseRefName repository { nameWithOwner defaultBranchRef { name } } }
        }
      }
      ... on PullRequest {
        number title url body createdAt updatedAt isDraft headRefName reviewDecision mergeable
        repository { nameWithOwner } author { login } assignees(first: 20) { nodes { login } }
        comments(last: 1) { nodes { createdAt } }
        commits(last: 1) { nodes { commit { committedDate statusCheckRollup { state } } } }
        closingIssuesReferences(first: 10) { nodes { number } }
      }
    }
  }
}`;

async function search(query: string): Promise<{ nodes: unknown[]; truncated: boolean }> {
  const out: unknown[] = [];
  let after: string | undefined;
  do {
    const args = ["api", "graphql", "-f", `query=${SEARCH}`, "-f", `q=${query}`];
    if (after) args.push("-f", `after=${after}`);
    const result = obj(obj(JSON.parse(await gh(args))).data).search;
    out.push(...arr(obj(result).nodes));
    const page = obj(obj(result).pageInfo);
    after = page.hasNextPage === true ? str(page.endCursor) : undefined;
  } while (after && out.length < MAX_ITEMS);
  return { nodes: out, truncated: !!after };
}

/** An item the viewer authored but someone else is assigned to belongs to that person: only unassigned authored items count. */
export function searchQueries(viewer: string, owners: string[]): string[] {
  const scope = owners.map((o) => ` user:${o}`).join("");
  return [`author:${viewer} no:assignee`, `assignee:${viewer}`].map((role) => `is:open archived:false ${role}${scope}`);
}

async function collect(outDir: string, owners: string[], staleText: string, now: Date): Promise<number> {
  const staleMs = parseDuration(staleText);
  const viewer = (await gh(["api", "user", "--jq", ".login"])).trim();
  const byUrl = new Map<string, Item>();
  let truncated = false;
  for (const query of searchQueries(viewer, owners)) {
    const result = await search(query);
    truncated ||= result.truncated;
    for (const node of result.nodes) {
      const item = parseNode(node, viewer, now, staleMs);
      if (item) byUrl.set(item.url, item);
    }
  }
  const items = [...byUrl.values()];
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "items.json"), `${JSON.stringify({ viewer, now: now.toISOString(), stale: staleText, truncated, items }, null, 2)}\n`);
  await writeFile(path.join(outDir, "items.md"), render(items, staleText, truncated));
  process.stdout.write(`${path.join(outDir, "items.md")}\n${items.length} items, ${items.filter((i) => i.stale).length} stale\n`);
  return 0;
}

async function stamp(outDir: string, refs: string[], dryRun: boolean): Promise<number> {
  const saved = obj(JSON.parse(await readFile(path.join(outDir, "items.json"), "utf8")));
  const items = arr(saved.items).map(obj);
  let failed = 0;
  for (const arg of refs) {
    try {
      const ref = parseRef(arg);
      const item = items.find((i) => str(i.repo) === `${ref.owner}/${ref.repo}` && Number(i.number) === ref.number);
      if (!item) throw new Error("not in items.json; run collect first");
      const endpoint = `repos/${ref.owner}/${ref.repo}/issues/${ref.number}`;
      const current = str(obj(JSON.parse(await gh(["api", endpoint]))).body);
      // Taken per item: a stamp older than STAMP_WINDOW_MS at PATCH time would count as activity.
      const now = new Date();
      const body = applyStamp(current, now, str(item.activityAt), -now.getTimezoneOffset());
      if (dryRun) {
        process.stdout.write(`${arg}: would set\n${body.slice(body.lastIndexOf("<!-- what-next at="))}`);
        continue;
      }
      const input = path.join(outDir, `stamp-${ref.owner}-${ref.repo}-${ref.number}.json`);
      await writeFile(input, JSON.stringify({ body }));
      await gh(["api", "-X", "PATCH", endpoint, "--input", input, "--jq", ".html_url"]);
      process.stdout.write(`${arg}: stamped\n`);
    } catch (error) {
      process.stderr.write(`${arg}: failed: ${error instanceof Error ? error.message : String(error)}\n`);
      failed++;
    }
  }
  return failed ? 1 : 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, outDir, ...rest] = argv;
  if (!outDir || (command !== "collect" && command !== "stamp")) {
    process.stderr.write("Usage: what-next.mts collect <out-dir> [--owner <org>]... [--stale 12h] [--now <ISO>]\n"
      + "       what-next.mts stamp <out-dir> <owner/repo#number | URL>... [--dry-run]\n");
    return 1;
  }
  const owners: string[] = [];
  const positional: string[] = [];
  let staleText = "12h";
  let now = new Date();
  let dryRun = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? "";
    if (arg === "--owner") owners.push(rest[++i] ?? "");
    else if (arg === "--stale") staleText = rest[++i] ?? "";
    else if (arg === "--now") now = new Date(rest[++i] ?? "");
    else if (arg === "--dry-run") dryRun = true;
    else positional.push(arg);
  }
  if (Number.isNaN(now.getTime())) throw new Error("--now expects an ISO date");
  if (owners.some((o) => !/^[\w.-]+$/.test(o))) throw new Error("--owner expects a GitHub user or org name");
  if (command === "collect") return collect(outDir, owners, staleText, now);
  if (!positional.length) throw new Error("stamp expects at least one owner/repo#number or URL");
  return stamp(outDir, positional, dryRun);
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
