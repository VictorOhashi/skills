// Builds the issue list of an issue-autopilot run from a GitHub search: one reference per line,
// ready for `issue-autopilot.mts inspect --list`.
// Usage:
//   node github-source.mts collect <out-dir> --repo <owner/repo> --query "<filter>" [--mine | --no-orphans] [--assigned] [--limit 30]
// Exit 2: the filter names a label the repository does not have.
// Requires Node 22.18+ (type stripping) and an authenticated `gh`.
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gh, LABELS, parseArgs, positiveNumber, searchIssues, viewerLogin, type LabelKey } from "./issue-autopilot.mts";

export type Mode = "open" | "mine" | "fresh";

/**
 * The user's filter picks the issues; the source adds the repository scope. Terms that could widen
 * the list past the repository, or that the mode sets itself (`author:` in `mine`), are dropped; boolean syntax is refused.
 * `open`: issues nobody holds, plus the run's own orphans. `fresh`: `open` without the orphans.
 * `mine`: issues assigned to the viewer, plus issues the viewer wrote that nobody holds.
 * `assigned` adds to `open` and `fresh` the viewer's issues without the run's labels; the caller drops those with work in
 * progress. GitHub cannot search "assigned only to the viewer": `refsOf` drops the issues someone else holds.
 */
export function searchQueries(repo: string, query: string, viewer: string, mode: Mode, assigned = false): string[] {
  if (/(^|\s)(OR|AND|NOT)(\s|$)|[()]/.test(query)) throw new Error("--query must be a plain filter, without OR, AND, NOT or parentheses");
  const own = query
    .split(/\s+/)
    .filter((t) => t && !/^-?(no:assignee|assignee:\S*|repo:\S*|org:\S*|user:\S*|owner:\S*|is:(open|closed|issue|pr|pull-request)|state:\S*)$/i.test(t))
    .filter((t) => mode !== "mine" || !/^-?author:\S*$/i.test(t))
    .join(" ");
  const scope = `repo:${repo} is:issue is:open${own ? ` ${own}` : ""}`;
  const quoted = (key: LabelKey): string => `"${LABELS[key].name}"`;
  // Repeated `-label:` terms are AND: none of the names.
  const without = (keys: LabelKey[]): string => keys.map((key) => `-label:${quoted(key)}`).join(" ");
  const ours = Object.keys(LABELS) as LabelKey[];
  if (mode === "mine") {
    return [
      `${scope} assignee:${viewer} ${without(["blocked"])}`,
      `${scope} author:${viewer} no:assignee ${without(ours)}`,
    ];
  }
  const fresh = [`${scope} no:assignee ${without(ours)}`, ...(assigned ? [`${scope} assignee:${viewer} ${without(ours)}`] : [])];
  if (mode === "fresh") return fresh;
  return [`${scope} assignee:${viewer} label:${quoted("claimed")} ${without(["blocked"])}`, ...fresh];
}

/** Label names the filter requires or excludes, once each, in filter order: `label:a,"b c"` names `a` and `b c`. */
export function filterLabels(query: string): string[] {
  const names = new Set<string>();
  for (const start of query.matchAll(/(?:^|\s)-?label:/gi)) {
    const rest = query.slice((start.index ?? 0) + start[0].length);
    const value = /^(?:"[^"]*"|[^\s,"]+)(?:,(?:"[^"]*"|[^\s,"]+))*(?=\s|$)/.exec(rest)?.[0];
    // An unchecked term, such as an unclosed quote, would bring back the silent empty list.
    if (!value) throw new Error(`--query has a label term that is not a label list: label:${rest.split(/\s/)[0]}`);
    for (const part of value.matchAll(/"([^"]*)"|([^,]+)/g)) {
      const name = (part[1] ?? part[2] ?? "").trim();
      if (name) names.add(name);
    }
  }
  return [...names];
}

/**
 * Filter labels the repository lacks. GitHub search treats an unknown label as matching nothing
 * (or, negated, as excluding nothing), so a renamed label silently empties or widens the list.
 */
export function missingLabels(query: string, repoLabels: readonly string[]): string[] {
  const known = new Set(repoLabels.map((name) => name.toLowerCase()));
  return filterLabels(query).filter((name) => !known.has(name.toLowerCase()));
}

const FIELDS = "number state repository { nameWithOwner } assignees(first: 20) { nodes { login } }";

/** References of open issues in `repo` that no one but `viewer` holds, in search order and without duplicates. */
export function refsOf(nodes: unknown[], repo: string, viewer: string): string[] {
  const refs = new Set<string>();
  for (const raw of nodes) {
    const node = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    const name = (node.repository as { nameWithOwner?: unknown } | undefined)?.nameWithOwner;
    if (typeof name !== "string" || name.toLowerCase() !== repo.toLowerCase() || node.state !== "OPEN") continue;
    const assignees = (node.assignees as { nodes?: { login?: unknown }[] } | undefined)?.nodes ?? [];
    if (assignees.some((a) => a.login !== viewer)) continue;
    refs.add(`${name}#${Number(node.number)}`);
  }
  return [...refs];
}

async function collect(dir: string, repo: string, query: string, mode: Mode, assigned: boolean, limit: number): Promise<number> {
  const repoLabels = (await gh(["api", "--paginate", `repos/${repo}/labels?per_page=100`, "--jq", ".[].name"])).split("\n").filter(Boolean);
  const missing = missingLabels(query, repoLabels);
  if (missing.length) {
    process.stderr.write(`--query names labels ${repo} does not have: ${missing.join(", ")}\n`);
    return 2;
  }
  const viewer = await viewerLogin();
  const nodes: unknown[] = [];
  let truncated = false;
  for (const q of searchQueries(repo, query, viewer, mode, assigned)) {
    const result = await searchIssues(FIELDS, q, limit);
    truncated ||= result.truncated;
    nodes.push(...result.nodes);
  }
  const refs = refsOf(nodes, repo, viewer);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "list.txt");
  await writeFile(file, refs.map((r) => `${r}\n`).join(""));
  process.stdout.write(`${file}\n${refs.length} issues${truncated ? ", truncated: the search returned more than --limit" : ""}\n`);
  return 0;
}

const USAGE = 'Usage: github-source.mts collect <out-dir> --repo <owner/repo> --query "<filter>" [--mine | --no-orphans] [--assigned] [--limit 30]\n';

async function main(argv: string[]): Promise<number> {
  const { command, positional, flags, switches } = parseArgs(argv, ["--mine", "--no-orphans", "--assigned"]);
  const [dir] = positional;
  if (command !== "collect" || !dir) {
    process.stderr.write(USAGE);
    return 1;
  }
  const repo = flags.get("--repo") ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("--repo expects owner/repo");
  if (switches.has("--mine") && switches.has("--no-orphans")) throw new Error("--mine and --no-orphans exclude each other");
  if (switches.has("--mine") && switches.has("--assigned")) throw new Error("--mine already lists the viewer's issues; drop --assigned");
  const mode: Mode = switches.has("--mine") ? "mine" : switches.has("--no-orphans") ? "fresh" : "open";
  return collect(dir, repo, flags.get("--query") ?? "", mode, switches.has("--assigned"), positiveNumber(flags.get("--limit") ?? "30", "--limit"));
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
