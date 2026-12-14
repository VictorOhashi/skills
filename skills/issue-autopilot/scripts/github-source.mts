// Builds the issue list of an issue-autopilot run from a GitHub search: one reference per line,
// ready for `issue-autopilot.mts inspect --list`.
// Usage:
//   node github-source.mts collect <out-dir> --repo <owner/repo> --query "<filter>" [--mine] [--limit 30]
// Requires Node 22.18+ (type stripping) and an authenticated `gh`.
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { LABELS, labelNames, parseArgs, positiveNumber, searchIssues, viewerLogin, type LabelKey } from "./issue-autopilot.mts";

export type Mode = "open" | "mine";

/**
 * The user's filter picks the issues; the source adds the repository scope. Terms that could widen
 * the list past the repository, or that the mode sets itself (`author:` in `mine`), are dropped; boolean syntax is refused.
 * `open`: issues nobody holds, plus the run's own orphans. `mine`: issues assigned to the viewer,
 * plus issues the viewer wrote that nobody holds.
 */
export function searchQueries(repo: string, query: string, viewer: string, mode: Mode): string[] {
  if (/(^|\s)(OR|AND|NOT)(\s|$)|[()]/.test(query)) throw new Error("--query must be a plain filter, without OR, AND, NOT or parentheses");
  const own = query
    .split(/\s+/)
    .filter((t) => t && !/^-?(no:assignee|assignee:\S*|repo:\S*|org:\S*|user:\S*|owner:\S*|is:(open|closed|issue|pr|pull-request)|state:\S*)$/i.test(t))
    .filter((t) => mode !== "mine" || !/^-?author:\S*$/i.test(t))
    .join(" ");
  const scope = `repo:${repo} is:issue is:open${own ? ` ${own}` : ""}`;
  const quoted = (key: LabelKey): string[] => labelNames(key).map((name) => `"${name}"`);
  // Repeated `-label:` terms are AND: none of the names. A comma list in one `label:` is OR: any of them.
  const without = (keys: LabelKey[]): string => keys.flatMap(quoted).map((name) => `-label:${name}`).join(" ");
  const ours = Object.keys(LABELS) as LabelKey[];
  if (mode === "mine") {
    return [
      `${scope} assignee:${viewer} ${without(["blocked"])}`,
      `${scope} author:${viewer} no:assignee ${without(ours)}`,
    ];
  }
  return [
    `${scope} assignee:${viewer} label:${quoted("claimed").join(",")} ${without(["blocked"])}`,
    `${scope} no:assignee ${without(ours)}`,
  ];
}

const FIELDS = "number state repository { nameWithOwner }";

/** References of open issues in `repo`, in search order and without duplicates. */
export function refsOf(nodes: unknown[], repo: string): string[] {
  const refs = new Set<string>();
  for (const raw of nodes) {
    const node = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    const name = (node.repository as { nameWithOwner?: unknown } | undefined)?.nameWithOwner;
    if (typeof name !== "string" || name.toLowerCase() !== repo.toLowerCase() || node.state !== "OPEN") continue;
    refs.add(`${name}#${Number(node.number)}`);
  }
  return [...refs];
}

async function collect(dir: string, repo: string, query: string, mode: Mode, limit: number): Promise<number> {
  const viewer = await viewerLogin();
  const nodes: unknown[] = [];
  let truncated = false;
  for (const q of searchQueries(repo, query, viewer, mode)) {
    const result = await searchIssues(FIELDS, q, limit);
    truncated ||= result.truncated;
    nodes.push(...result.nodes);
  }
  const refs = refsOf(nodes, repo);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "list.txt");
  await writeFile(file, refs.map((r) => `${r}\n`).join(""));
  process.stdout.write(`${file}\n${refs.length} issues${truncated ? ", truncated: the search returned more than --limit" : ""}\n`);
  return 0;
}

const USAGE = 'Usage: github-source.mts collect <out-dir> --repo <owner/repo> --query "<filter>" [--mine] [--limit 30]\n';

async function main(argv: string[]): Promise<number> {
  const { command, positional, flags, switches } = parseArgs(argv, ["--mine"]);
  const [dir] = positional;
  if (command !== "collect" || !dir) {
    process.stderr.write(USAGE);
    return 1;
  }
  const repo = flags.get("--repo") ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("--repo expects owner/repo");
  const mode: Mode = switches.has("--mine") ? "mine" : "open";
  return collect(dir, repo, flags.get("--query") ?? "", mode, positiveNumber(flags.get("--limit") ?? "30", "--limit"));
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
