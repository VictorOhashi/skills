// Manages per-repository council reviewer configuration outside the repository, under ~/.agents/config/council/.
// Usage:
//   node council-config.mts get --repo <abs-path> [--config-dir <dir>]
//   node council-config.mts set --repo <abs-path> --mode <single|multi> [--harnesses codex,claude,antigravity] [--config-dir <dir>]
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs, promisify } from "node:util";

export const COUNCIL_HARNESSES = ["codex", "claude", "antigravity"] as const;
export type CouncilHarness = (typeof COUNCIL_HARNESSES)[number];
export type CouncilMode = "single" | "multi";

export const DEFAULT_CONFIG_ROOT = path.join(os.homedir(), ".agents", "config", "council");

export type RepoIdentity = {
  repoName: string;
  repoRoot: string;
  repoKey: string;
};

export type CouncilRepoConfig = {
  version: 1;
  repoName: string;
  repoRoot: string;
  mode: CouncilMode;
  harnesses: CouncilHarness[];
  updatedAt: string;
};

const REPO_KEY = /^[a-z0-9-]+-[0-9a-f]{16}$/;
const exec = promisify(execFile);

export function isCouncilHarness(value: string): value is CouncilHarness {
  return (COUNCIL_HARNESSES as readonly string[]).includes(value);
}

export function isCouncilMode(value: string): value is CouncilMode {
  return value === "single" || value === "multi";
}

export function slug(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export function parseHarnesses(raw: string): CouncilHarness[] {
  const parts = raw.split(",").map((item) => item.trim()).filter(Boolean);
  const seen = new Set<CouncilHarness>();
  const result: CouncilHarness[] = [];
  for (const part of parts) {
    if (!isCouncilHarness(part)) {
      throw new Error(`Invalid harness "${part}"; expected one of: ${COUNCIL_HARNESSES.join(", ")}`);
    }
    if (!seen.has(part)) {
      seen.add(part);
      result.push(part);
    }
  }
  return result;
}

export function buildRepoKey(repoName: string, repoRoot: string): string {
  const hash = createHash("sha256").update(repoRoot).digest("hex").slice(0, 16);
  return `${slug(repoName) || "repo"}-${hash}`;
}

function isSameOrInside(candidate: string, parent: string): boolean {
  const rel = path.relative(parent, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

async function resolveCanonicalMaybeMissing(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath);
  const missing: string[] = [];
  let cursor = resolved;
  while (true) {
    try {
      const canonical = await realpath(cursor);
      return missing.length === 0 ? canonical : path.join(canonical, ...missing.reverse());
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      const parent = path.dirname(cursor);
      if (parent === cursor) return resolved;
      missing.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

async function resolveGitTopLevel(checkout: string): Promise<string | undefined> {
  try {
    const top = await git(checkout, ["rev-parse", "--path-format=absolute", "--show-toplevel"]);
    return top ? await realpath(top) : undefined;
  } catch (error) {
    if (error instanceof Error && /not a git repository/i.test(error.message)) return undefined;
    throw error;
  }
}

async function assertConfigRootOutsideRepo(configRoot: string, checkout: string, repoRoot: string): Promise<void> {
  const resolvedRoot = path.resolve(configRoot);
  const canonicalRoot = await resolveCanonicalMaybeMissing(resolvedRoot);
  const canonicalCheckout = await realpath(checkout);
  const canonicalTopLevel = await resolveGitTopLevel(canonicalCheckout);
  const forbidden = [repoRoot, canonicalCheckout, ...(canonicalTopLevel ? [canonicalTopLevel] : [])];
  for (const candidate of [resolvedRoot, canonicalRoot]) {
    if (forbidden.some((root) => isSameOrInside(candidate, root))) {
      throw new Error(`Refusing to store or read council config inside the reviewed repository: ${configRoot}`);
    }
  }
}

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    return (await exec("git", ["-C", cwd, ...args], { env: { ...process.env, LC_ALL: "C", LANGUAGE: "C" } })).stdout.trim();
  } catch (error) {
    const stderr = typeof error === "object" && error !== null && "stderr" in error ? String(error.stderr).trim() : "";
    throw new Error(stderr || (error instanceof Error ? error.message : String(error)));
  }
}

/**
 * Identifies the main repository across all worktrees via `--git-common-dir`, falling back to the
 * canonical folder path outside Git so config stays stable per repository and never lives inside it.
 */
export async function resolveRepoIdentity(checkout: string): Promise<RepoIdentity> {
  if (!path.isAbsolute(checkout)) throw new Error(`--repo must be an absolute path, got: ${checkout}`);
  const normalized = path.normalize(checkout);
  if (!(await stat(normalized).catch(() => undefined))?.isDirectory()) {
    throw new Error(`--repo is not a directory: ${normalized}`);
  }
  let common: string;
  try {
    common = await git(normalized, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  } catch (error) {
    if (error instanceof Error && /not a git repository/i.test(error.message)) {
      const repoRoot = await realpath(normalized);
      const repoName = path.basename(repoRoot);
      return { repoName, repoRoot, repoKey: buildRepoKey(repoName, repoRoot) };
    }
    throw error;
  }
  const canonicalCommon = await realpath(common);
  const repoRoot = path.basename(canonicalCommon) === ".git"
    ? path.dirname(canonicalCommon)
    : canonicalCommon.replace(/\.git$/, "");
  const repoName = path.basename(repoRoot);
  return { repoName, repoRoot, repoKey: buildRepoKey(repoName, repoRoot) };
}

export function configPathFor(configRoot: string, repoKey: string): string {
  if (!REPO_KEY.test(repoKey)) throw new Error(`Invalid repo key: ${repoKey}`);
  return path.join(path.resolve(configRoot), `${repoKey}.json`);
}

export function validateConfigInput(mode: CouncilMode, harnesses: readonly CouncilHarness[]): CouncilHarness[] {
  const unique: CouncilHarness[] = [];
  for (const harness of harnesses) {
    if (!isCouncilHarness(harness)) throw new Error(`Invalid harness: ${String(harness)}`);
    if (!unique.includes(harness)) unique.push(harness);
  }
  if (mode === "single") {
    if (unique.length > 0) throw new Error("Mode single does not accept --harnesses; sub-agents use the host harness");
    return [];
  }
  if (unique.length < 2) {
    throw new Error(`Mode multi requires at least 2 harnesses from: ${COUNCIL_HARNESSES.join(", ")}`);
  }
  return unique;
}

export function parseConfig(raw: unknown): CouncilRepoConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid council config: expected a JSON object");
  }
  const record = raw as Record<string, unknown>;
  if (record.version !== 1) throw new Error(`Unsupported council config version: ${String(record.version)}`);
  if (typeof record.repoName !== "string" || !record.repoName.trim()) throw new Error("Invalid council config: missing repoName");
  if (typeof record.repoRoot !== "string" || !path.isAbsolute(record.repoRoot)) throw new Error("Invalid council config: invalid repoRoot");
  if (typeof record.mode !== "string" || !isCouncilMode(record.mode)) throw new Error(`Invalid council config mode: ${String(record.mode)}`);
  if (!Array.isArray(record.harnesses) || !record.harnesses.every((h) => typeof h === "string" && isCouncilHarness(h))) {
    throw new Error("Invalid council config: invalid harnesses list");
  }
  const harnesses = validateConfigInput(record.mode, record.harnesses);
  if (typeof record.updatedAt !== "string" || Number.isNaN(Date.parse(record.updatedAt))) {
    throw new Error("Invalid council config: invalid updatedAt");
  }
  return {
    version: 1,
    repoName: record.repoName,
    repoRoot: record.repoRoot,
    mode: record.mode,
    harnesses,
    updatedAt: record.updatedAt,
  };
}

export async function readRepoConfig(
  configRoot: string,
  repoPath: string,
): Promise<{ identity: RepoIdentity; configPath: string; config: CouncilRepoConfig | null }> {
  const identity = await resolveRepoIdentity(repoPath);
  await assertConfigRootOutsideRepo(configRoot, repoPath, identity.repoRoot);
  const root = path.resolve(configRoot);
  const rootInfo = await lstat(root).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (rootInfo && (rootInfo.isSymbolicLink() || !rootInfo.isDirectory())) {
    throw new Error(`Refusing to read under ${root}: not a directory`);
  }
  const configPath = configPathFor(root, identity.repoKey);
  let info;
  try {
    info = await lstat(configPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { identity, configPath, config: null };
    }
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`Refusing to read council config ${configPath}: not a regular file`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(configPath, "utf8"));
  } catch {
    throw new Error(`Invalid JSON in council config ${configPath}`);
  }
  const config = parseConfig(parsed);
  if (config.repoRoot !== identity.repoRoot) {
    throw new Error(`Council config repoRoot mismatch in ${configPath}: expected ${identity.repoRoot}, got ${config.repoRoot}`);
  }
  return { identity, configPath, config };
}

export async function writeRepoConfig(
  configRoot: string,
  repoPath: string,
  input: { mode: CouncilMode; harnesses?: readonly CouncilHarness[] },
  now: Date = new Date(),
): Promise<{ identity: RepoIdentity; configPath: string; config: CouncilRepoConfig }> {
  const identity = await resolveRepoIdentity(repoPath);
  const harnesses = validateConfigInput(input.mode, input.harnesses ?? []);
  await assertConfigRootOutsideRepo(configRoot, repoPath, identity.repoRoot);
  const root = path.resolve(configRoot);
  const existingRoot = await lstat(root).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existingRoot && (existingRoot.isSymbolicLink() || !existingRoot.isDirectory())) {
    throw new Error(`Refusing to write under ${root}: not a directory`);
  }
  await mkdir(root, { recursive: true });
  const rootInfo = await lstat(root);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error(`Refusing to write under ${root}: not a directory`);
  }
  await assertConfigRootOutsideRepo(root, repoPath, identity.repoRoot);
  const configPath = configPathFor(root, identity.repoKey);
  const existing = await lstat(configPath).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`Refusing to overwrite ${configPath}: not a regular file`);
    }
    let existingRaw: unknown;
    try {
      existingRaw = JSON.parse(await readFile(configPath, "utf8"));
    } catch {
      throw new Error(`Refusing to overwrite unreadable council config ${configPath}`);
    }
    const existingConfig = parseConfig(existingRaw);
    if (existingConfig.repoRoot !== identity.repoRoot) {
      throw new Error(`Council config repoRoot mismatch in ${configPath}: expected ${identity.repoRoot}, got ${existingConfig.repoRoot}`);
    }
  }
  const config: CouncilRepoConfig = {
    version: 1,
    repoName: identity.repoName,
    repoRoot: identity.repoRoot,
    mode: input.mode,
    harnesses,
    updatedAt: now.toISOString(),
  };
  const tmp = `${configPath}.tmp-${randomUUID()}`;
  let wroteTmp = false;
  try {
    await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    wroteTmp = true;
    await rename(tmp, configPath);
  } catch (error) {
    if (wroteTmp) await rm(tmp, { force: true });
    throw error;
  }
  return { identity, configPath, config };
}

export async function main(argv: string[], write: (line: string) => void = console.log): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      repo: { type: "string" },
      mode: { type: "string" },
      harnesses: { type: "string" },
      "config-dir": { type: "string" },
    },
  });
  const [command, ...extra] = positionals;
  const configRoot = values["config-dir"] ?? DEFAULT_CONFIG_ROOT;
  if (extra.length > 0 || !values.repo) {
    throw new Error("Usage: council-config.mts <get|set> --repo <abs-path> [--mode single|multi] [--harnesses codex,claude,antigravity]");
  }
  if (command === "get") {
    const result = await readRepoConfig(configRoot, values.repo);
    write(JSON.stringify({
      configured: result.config !== null,
      repoName: result.identity.repoName,
      repoRoot: result.identity.repoRoot,
      repoKey: result.identity.repoKey,
      configPath: result.configPath,
      config: result.config,
    }, null, 2));
    return 0;
  }
  if (command === "set") {
    if (!values.mode || !isCouncilMode(values.mode)) {
      throw new Error("--mode must be single or multi");
    }
    const harnesses = values.harnesses ? parseHarnesses(values.harnesses) : [];
    const result = await writeRepoConfig(configRoot, values.repo, { mode: values.mode, harnesses });
    write(JSON.stringify({
      configured: true,
      repoName: result.identity.repoName,
      repoRoot: result.identity.repoRoot,
      repoKey: result.identity.repoKey,
      configPath: result.configPath,
      config: result.config,
    }, null, 2));
    return 0;
  }
  throw new Error(`Unknown command: ${command ?? "(missing)"}. Expected get or set`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
