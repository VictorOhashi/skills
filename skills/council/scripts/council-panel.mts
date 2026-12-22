// Resolves council sub-agents deterministically (T3 Code or CLI), verifies checkout integrity,
// records T3 round results, and runs isolated read-only CLI reviewers in parallel.
// Usage:
//   node council-panel.mts plan      --repo <abs-path> --host <codex|claude|antigravity> --runtime <t3|cli> [--capabilities <file>] [--snapshot-out <file>] [--config-dir <dir>]
//   node council-panel.mts snapshot  --repo <abs-path> --out <file>
//   node council-panel.mts record-t3 --repo <abs-path> --host <codex|claude|antigravity> --round-dir <abs-dir> --before <snapshot.json> --results <results.json> [--config-dir <dir>] [--artifacts-root <dir>]
//   node council-panel.mts run       --repo <abs-path> --host <codex|claude|antigravity> --round-dir <abs-dir> [--config-dir <dir>] [--artifacts-root <dir>] < briefing.md
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm, writeFile, type FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import {
  DEFAULT_CONFIG_ROOT,
  isCouncilHarness,
  readRepoConfig,
  type CouncilHarness,
  type CouncilRepoConfig,
} from "./council-config.mts";

const exec = promisify(execFile);
const MAX_GIT_BUFFER = 64 * 1024 * 1024;
const CODEX_HEADER_SCAN_LIMIT = 16 * 1024;

export const DEFAULT_ARTIFACTS_ROOT = path.join(os.homedir(), ".agents", "artifacts");

export type PanelRuntime = "t3" | "cli";
export type ReviewLens = "full" | "spec" | "standards";

export type HarnessSpec = {
  harness: CouncilHarness;
  model: string;
  effort: "medium";
  t3ProviderInstanceId: string;
  t3OptionKey: string;
  t3OptionValue: string;
};

const OPUS_ALIAS = "opus";

export const HARNESS_SPECS: Readonly<Record<CouncilHarness, HarnessSpec>> = {
  claude: {
    harness: "claude",
    model: OPUS_ALIAS,
    effort: "medium",
    t3ProviderInstanceId: "claudeAgent",
    t3OptionKey: "effort",
    t3OptionValue: "medium",
  },
  codex: {
    harness: "codex",
    model: "gpt-6.2-sol",
    effort: "medium",
    t3ProviderInstanceId: "codex",
    t3OptionKey: "reasoningEffort",
    t3OptionValue: "medium",
  },
  antigravity: {
    harness: "antigravity",
    model: "gemini-4-neon",
    effort: "medium",
    t3ProviderInstanceId: "antigravity",
    t3OptionKey: "thought_level",
    t3OptionValue: "medium",
  },
};

export type PanelSlot = {
  slotId: string;
  harness: CouncilHarness;
  model: string;
  effort: "medium";
  lens: ReviewLens;
  lensDirective: string;
  t3Target: {
    providerInstanceId: string;
    model: string;
    options: Record<string, string>;
  };
};

export type T3CapabilitiesProvider = {
  providerInstanceId: string;
  canRunChildTask: boolean;
  canRunCrossProviderChildTask: boolean;
  omittedModels: number;
  constraints: string[];
  models: Array<{
    id: string;
    options?: Array<{ id: string; values: unknown[] }>;
  }>;
};

export type T3Capabilities = {
  providers: T3CapabilitiesProvider[];
};

export type UnavailableSlot = {
  slotId: string;
  harness: CouncilHarness;
  providerInstanceId: string;
  model: string;
  reason: string;
};

export type VerificationStatus = "confirmed" | "unconfirmed-by-cli" | "unconfirmed-by-t3" | "mismatch" | "failed";

export type SlotRuntimeRecord = {
  slotId: string;
  harness: CouncilHarness;
  lens: ReviewLens;
  route: PanelRuntime;
  providerInstanceId?: string;
  model: string;
  confirmedModel?: string;
  modelVerification: VerificationStatus;
  effort: string;
  confirmedEffort?: string;
  effortVerification: VerificationStatus;
  isolation: string;
  sessionId?: string;
  childThreadId?: string;
  repo: string;
  exitCode: number | null;
  ok: boolean;
  error?: string;
  writeProbe?: "denied";
};

export type SlotRunResult = {
  slotId: string;
  harness: CouncilHarness;
  lens: ReviewLens;
  ok: boolean;
  runtimePath: string;
  reviewPath?: string;
  runtime: SlotRuntimeRecord;
};

export type SlotExecutor = (
  slot: PanelSlot,
  targetRepo: string,
  briefing: string,
  evidenceDir?: string,
) => Promise<{
  review: string;
  runtime: Omit<SlotRuntimeRecord, "slotId" | "harness" | "lens" | "repo">;
}>;

export type CheckoutSnapshot = {
  version: 1;
  kind: "git" | "directory";
  repo: string;
  head?: string | null;
  statusPorcelain?: string;
  trackedDiffHash?: string;
  stagedDiffHash?: string;
  files: Array<[string, string]>;
  submodules: Array<[string, CheckoutSnapshot]>;
};

export type T3SlotResultInput = {
  slotId: string;
  ok?: boolean;
  status?: string;
  childThreadId?: string;
  providerInstanceId?: string;
  model?: string;
  executedModel?: string | null;
  options?: Array<{ id: string; value: unknown }> | Record<string, unknown>;
  summary?: string | null;
  review?: string | null;
  error?: string | null;
};

export const REVIEWER_INSTRUCTIONS = [
  "Review only as an independent council member. Do not edit files, commit, push, publish, or delegate.",
  "Evaluate strictly against the verifiable acceptance criteria and repository standards in the briefing.",
  "Never assign numeric scores. Give each criterion a binary verdict: PASS, FAIL, or UNVERIFIED.",
  "Back every finding with concrete evidence (file:line, symbol/flow, or captured evidence) and an explicit verification or reproduction step.",
  "Do not speculate without proof; mark missing evidence as UNVERIFIED instead of guessing.",
].join("\n");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOutsideRelative(rel: string): boolean {
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

function isSameOrInside(candidate: string, parent: string): boolean {
  const rel = path.relative(parent, candidate);
  return rel === "" || !isOutsideRelative(rel);
}

function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function makeSlot(harness: CouncilHarness, lens: ReviewLens): PanelSlot {
  const spec = HARNESS_SPECS[harness];
  return {
    slotId: lens === "full" ? harness : `${harness}-${lens}`,
    harness,
    model: spec.model,
    effort: spec.effort,
    lens,
    lensDirective: lensDirective(lens),
    t3Target: {
      providerInstanceId: spec.t3ProviderInstanceId,
      model: spec.model,
      options: { [spec.t3OptionKey]: spec.t3OptionValue },
    },
  };
}

/**
 * Resolves 1 sub-agent per selected harness with a minimum of 2 sub-agents.
 * In `single` mode, uses the host harness. In `multi` mode, uses selected harnesses other than the host.
 * When only 1 harness remains, repeats it across the `spec` and `standards` lenses.
 */
export function resolvePanelSlots(config: Pick<CouncilRepoConfig, "mode" | "harnesses">, hostHarness: CouncilHarness): PanelSlot[] {
  const pool: CouncilHarness[] = config.mode === "single"
    ? [hostHarness]
    : config.harnesses.filter((harness) => harness !== hostHarness);
  if (pool.length === 0) {
    throw new Error(`No reviewer harnesses left for host "${hostHarness}"; reconfigure council for this repository`);
  }
  if (pool.length === 1) {
    const only = pool[0]!;
    return [makeSlot(only, "spec"), makeSlot(only, "standards")];
  }
  return pool.map((harness) => makeSlot(harness, "full"));
}

/** Validates external `orchestrator_capabilities` JSON before inspecting provider availability. */
export function parseT3Capabilities(raw: unknown): T3Capabilities {
  if (!isRecord(raw) || !Array.isArray(raw.providers)) {
    throw new Error("Invalid T3 capabilities JSON: expected an object with a providers array");
  }
  const providers: T3CapabilitiesProvider[] = [];
  for (const item of raw.providers) {
    if (!isRecord(item) || typeof item.providerInstanceId !== "string" || !item.providerInstanceId) {
      throw new Error("Invalid T3 capabilities JSON: each provider must have a string providerInstanceId");
    }
    const constraints = Array.isArray(item.constraints)
      ? item.constraints.filter((entry): entry is string => typeof entry === "string")
      : [];
    if (item.models !== undefined && !Array.isArray(item.models)) {
      throw new Error(`Invalid T3 capabilities JSON: provider "${item.providerInstanceId}" has non-array models`);
    }
    const models: T3CapabilitiesProvider["models"] = [];
    for (const model of item.models ?? []) {
      if (!isRecord(model) || typeof model.id !== "string" || !model.id) continue;
      let options: Array<{ id: string; values: unknown[] }> | undefined;
      if (model.options !== undefined && model.options !== null) {
        if (!Array.isArray(model.options)) {
          throw new Error(`Invalid T3 capabilities JSON: model "${model.id}" has non-array options`);
        }
        options = [];
        for (const opt of model.options) {
          if (isRecord(opt) && typeof opt.id === "string" && Array.isArray(opt.values)) {
            options.push({ id: opt.id, values: opt.values });
          }
        }
      }
      models.push(options !== undefined ? { id: model.id, options } : { id: model.id });
    }
    const omittedModels = typeof item.omittedModels === "number" && Number.isInteger(item.omittedModels) && item.omittedModels > 0
      ? item.omittedModels
      : 0;
    providers.push({
      providerInstanceId: item.providerInstanceId,
      canRunChildTask: item.canRunChildTask === true,
      canRunCrossProviderChildTask: item.canRunCrossProviderChildTask === true,
      omittedModels,
      constraints,
      models,
    });
  }
  return { providers };
}

function isRequestedModel(requested: string, actual: string): boolean {
  return requested === OPUS_ALIAS ? actual.startsWith("claude-opus-") : actual === requested;
}

type CatalogModel = T3CapabilitiesProvider["models"][number];

function newestOpus(models: readonly CatalogModel[]): CatalogModel | undefined {
  const versions = models.flatMap((model) => {
    const match = /^claude-opus-(\d{1,2})(?:-(\d{1,2}))?$/.exec(model.id);
    return match ? [{ model, major: Number(match[1]), minor: Number(match[2] ?? 0) }] : [];
  });
  return versions.sort((a, b) => b.major - a.major || b.minor - a.minor)[0]?.model;
}

/** T3 lists only full model ids, so the alias resolves to the newest listed Opus; a truncated catalog may hide it. */
function findCatalogModel(provider: T3CapabilitiesProvider, requested: string): CatalogModel | undefined {
  if (requested !== OPUS_ALIAS) return provider.models.find((item) => item.id === requested);
  return provider.omittedModels > 0 ? undefined : newestOpus(provider.models);
}

/** Validates every slot fail-closed against `orchestrator_capabilities` (model and required effort option must be confirmed). */
export function validateT3Capabilities(
  slots: readonly PanelSlot[],
  hostHarness: CouncilHarness,
  rawCapabilities: unknown,
): { ready: boolean; available: PanelSlot[]; unavailable: UnavailableSlot[] } {
  const capabilities = parseT3Capabilities(rawCapabilities);
  const available: PanelSlot[] = [];
  const unavailable: UnavailableSlot[] = [];
  for (const slot of slots) {
    const provider = capabilities.providers.find((item) => item.providerInstanceId === slot.t3Target.providerInstanceId);
    if (!provider) {
      unavailable.push({
        slotId: slot.slotId,
        harness: slot.harness,
        providerInstanceId: slot.t3Target.providerInstanceId,
        model: slot.model,
        reason: `Provider "${slot.t3Target.providerInstanceId}" is not available in T3 capabilities`,
      });
      continue;
    }
    if (!provider.canRunChildTask) {
      const detail = provider.constraints.join("; ") || "Provider cannot run child tasks";
      unavailable.push({
        slotId: slot.slotId,
        harness: slot.harness,
        providerInstanceId: slot.t3Target.providerInstanceId,
        model: slot.model,
        reason: detail,
      });
      continue;
    }
    if (slot.harness !== hostHarness && !provider.canRunCrossProviderChildTask) {
      unavailable.push({
        slotId: slot.slotId,
        harness: slot.harness,
        providerInstanceId: slot.t3Target.providerInstanceId,
        model: slot.model,
        reason: `Provider "${slot.t3Target.providerInstanceId}" does not allow cross-provider child tasks`,
      });
      continue;
    }
    const modelEntry = findCatalogModel(provider, slot.model);
    if (!modelEntry) {
      const suffix = provider.omittedModels > 0
        ? ` (${provider.omittedModels} omitted; query capabilities with search="${slot.model}" to confirm)`
        : "";
      unavailable.push({
        slotId: slot.slotId,
        harness: slot.harness,
        providerInstanceId: slot.t3Target.providerInstanceId,
        model: slot.model,
        reason: `Model "${slot.model}" is not listed for provider "${slot.t3Target.providerInstanceId}"${suffix}`,
      });
      continue;
    }
    const spec = HARNESS_SPECS[slot.harness];
    const option = Array.isArray(modelEntry.options)
      ? modelEntry.options.find((item) => item.id === spec.t3OptionKey)
      : undefined;
    if (!option || !option.values.includes(spec.t3OptionValue)) {
      unavailable.push({
        slotId: slot.slotId,
        harness: slot.harness,
        providerInstanceId: slot.t3Target.providerInstanceId,
        model: slot.model,
        reason: `Option ${spec.t3OptionKey}=${spec.t3OptionValue} is not confirmed for "${modelEntry.id}"`,
      });
      continue;
    }
    available.push({ ...slot, model: modelEntry.id, t3Target: { ...slot.t3Target, model: modelEntry.id } });
  }
  return { ready: unavailable.length === 0, available, unavailable };
}

export function lensDirective(lens: ReviewLens): string {
  if (lens === "spec") {
    return "Focus lens: SPEC & CONTRACT — verify every acceptance criterion, edge case, failure path, and requirement boundary.";
  }
  if (lens === "standards") {
    return "Focus lens: STANDARDS & RISK — verify repository conventions, regressions, architecture/design risks, security, and maintainability.";
  }
  return "Focus lens: FULL (SPEC + STANDARDS) — verify every acceptance criterion AND repository standards, regressions, architecture, and security risks.";
}

export function buildReviewerPrompt(
  slot: PanelSlot,
  targetRepo: string,
  briefing: string,
  evidenceDir?: string,
): string {
  const lines = [
    `Council Reviewer Slot: ${slot.slotId} (${slot.harness} / ${slot.model} / ${slot.effort})`,
    lensDirective(slot.lens),
    `Repository under review (read-only; use absolute paths): ${targetRepo}`,
  ];
  if (evidenceDir) {
    lines.push(`Captured evidence directory (read-only): ${evidenceDir}`);
  }
  lines.push("", briefing.trim());
  return lines.join("\n");
}

export function parseCodexRuntimeHeader(stderr: string): Map<string, string> | undefined {
  const lines = stderr.split(/\r?\n/);
  if (lines[0] === "Reading prompt from stdin..." || lines[0] === "Reading additional input from stdin...") lines.shift();
  if (!lines[0]?.startsWith("OpenAI Codex v") || lines[1] !== "--------") return undefined;
  const end = lines.indexOf("--------", 2);
  if (end === -1) return undefined;
  const fields = new Map<string, string>();
  for (const line of lines.slice(2, end)) {
    const match = /^([^:]+): (.+)$/.exec(line);
    if (!match?.[1] || !match[2] || fields.has(match[1])) return undefined;
    fields.set(match[1], match[2]);
  }
  return fields;
}

export function parseClaudeOutput(stdout: string, expectedModel: string): {
  review: string;
  sessionId: string | undefined;
  confirmedModel: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    throw new Error("Claude CLI did not return valid JSON output");
  }
  if (!isRecord(parsed)) {
    throw new Error("Claude CLI returned unexpected JSON payload");
  }
  if (parsed.is_error === true) {
    throw new Error(`Claude CLI reported error: ${typeof parsed.result === "string" ? parsed.result : "unknown"}`);
  }
  const review = typeof parsed.result === "string" ? parsed.result.trim() : "";
  if (!review) throw new Error("Claude CLI returned an empty review");
  const sessionId = typeof parsed.session_id === "string" && parsed.session_id ? parsed.session_id : undefined;
  if (!isRecord(parsed.modelUsage)) {
    throw new Error(`Claude CLI did not emit modelUsage to confirm model ${expectedModel}`);
  }
  const confirmedModel = Object.entries(parsed.modelUsage).find(([model, usage]) =>
    isRequestedModel(expectedModel, model) && isRecord(usage) && typeof usage.outputTokens === "number" && usage.outputTokens > 0)?.[0];
  if (!confirmedModel) {
    const models = Object.keys(parsed.modelUsage);
    throw new Error(`Claude CLI did not confirm active outputTokens for model ${expectedModel} (observed: ${models.join(", ") || "none"})`);
  }
  return { review, sessionId, confirmedModel };
}

export function parseAgyOutput(stdout: string): { review: string; sessionId: string | undefined } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    throw new Error("Antigravity CLI did not return valid JSON output");
  }
  if (!isRecord(parsed)) {
    throw new Error("Antigravity CLI returned unexpected JSON payload");
  }
  if (parsed.status !== "SUCCESS") {
    throw new Error(`Antigravity CLI failed with status: ${String(parsed.status)}`);
  }
  const review = typeof parsed.response === "string" ? parsed.response.trim() : "";
  if (!review) throw new Error("Antigravity CLI returned an empty review");
  const sessionId = typeof parsed.conversation_id === "string" && parsed.conversation_id ? parsed.conversation_id : undefined;
  return { review, sessionId };
}

const activeChildGroups = new Set<number>();
const FORWARDED_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
let signalHandlersInstalled = false;

function handleParentSignal(signal: NodeJS.Signals): void {
  for (const pid of [...activeChildGroups]) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Process group already exited.
    }
  }
  activeChildGroups.clear();
  uninstallParentSignalHandlers();
  process.kill(process.pid, signal);
}

function installParentSignalHandlers(): void {
  if (signalHandlersInstalled || process.platform === "win32") return;
  for (const sig of FORWARDED_SIGNALS) process.on(sig, handleParentSignal);
  signalHandlersInstalled = true;
}

function uninstallParentSignalHandlers(): void {
  if (!signalHandlersInstalled) return;
  for (const sig of FORWARDED_SIGNALS) process.off(sig, handleParentSignal);
  signalHandlersInstalled = false;
}

/** Spawns a command without a shell and escalates `SIGTERM` to `SIGKILL` across its process group so stuck descendants never hang the panel. */
export async function runProcess(
  command: string,
  args: string[],
  options: {
    cwd: string;
    stdin?: string;
    timeoutMs?: number;
    killGraceMs?: number;
    onStderr?: (allStderr: string, kill: () => void) => void;
  },
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  const detached = process.platform !== "win32";
  const child = spawn(command, args, { cwd: options.cwd, stdio: ["pipe", "pipe", "pipe"], detached });
  const trackedPid = detached && typeof child.pid === "number" ? child.pid : undefined;
  if (trackedPid !== undefined) {
    activeChildGroups.add(trackedPid);
    installParentSignalHandlers();
  }
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
  let exitFallbackTimer: ReturnType<typeof setTimeout> | undefined;
  const killGraceMs = options.killGraceMs ?? 5_000;

  const signalTree = (signal: NodeJS.Signals): void => {
    if (detached && typeof child.pid === "number") {
      try {
        process.kill(-child.pid, signal);
        return;
      } catch {
        // Fall back to direct child signal if process group already exited.
      }
    }
    try {
      child.kill(signal);
    } catch {
      // Child already exited.
    }
  };

  const destroyPipes = (): void => {
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  };

  const terminate = (): void => {
    signalTree("SIGTERM");
    if (!forceKillTimer) {
      forceKillTimer = setTimeout(() => {
        signalTree("SIGKILL");
        destroyPipes();
      }, killGraceMs);
    }
  };

  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
    options.onStderr?.(stderr, terminate);
  });
  child.stdin.on("error", () => { /* Reported on close/error. */ });
  if (options.stdin !== undefined) child.stdin.end(options.stdin);
  else child.stdin.end();

  const deadline = setTimeout(() => {
    timedOut = true;
    terminate();
  }, options.timeoutMs ?? 15 * 60_000);

  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      let settled = false;
      const done = (exitCode: number | null): void => {
        if (settled) return;
        settled = true;
        resolve(exitCode);
      };
      child.once("error", (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      });
      child.once("close", done);
      child.once("exit", (exitCode) => {
        if (timedOut) {
          exitFallbackTimer = setTimeout(() => {
            signalTree("SIGKILL");
            destroyPipes();
            done(exitCode);
          }, Math.min(killGraceMs, 250));
          exitFallbackTimer.unref();
        }
      });
    });
    return { code, stdout, stderr, timedOut };
  } finally {
    clearTimeout(deadline);
    if (forceKillTimer) clearTimeout(forceKillTimer);
    if (exitFallbackTimer) clearTimeout(exitFallbackTimer);
    if (timedOut) {
      signalTree("SIGKILL");
      destroyPipes();
    }
    if (trackedPid !== undefined) {
      activeChildGroups.delete(trackedPid);
      if (activeChildGroups.size === 0) uninstallParentSignalHandlers();
    }
  }
}

function excerpt(text: string, maxChars = 400): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars)}...`;
}

async function runCodexSlot(slot: PanelSlot, targetRepo: string, briefing: string, evidenceDir?: string): Promise<{
  review: string;
  runtime: Omit<SlotRuntimeRecord, "slotId" | "harness" | "lens" | "repo">;
}> {
  const isolated = await mkdtemp(path.join(os.tmpdir(), "council-codex-"));
  try {
    const probe = "try { require('node:fs').writeFileSync('probe','probe'); process.exit(3) } catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') { console.log('READ_ONLY_DENIED'); process.exit(0) } throw e }";
    const check = await exec("codex", ["sandbox", "--permission-profile", ":read-only", "--cd", isolated, process.execPath, "-e", probe], { timeout: 15_000 });
    if (check.stdout.trim() !== "READ_ONLY_DENIED") throw new Error("Codex read-only sandbox probe failed");

    const args = [
      "exec", "--ignore-user-config", "--ignore-rules", "--sandbox", "read-only",
      "--model", slot.model, "--color", "never", "--skip-git-repo-check", "--cd", isolated,
    ];
    for (const [key, value] of Object.entries({
      approval_policy: "never",
      model_reasoning_effort: slot.effort,
      developer_instructions: REVIEWER_INSTRUCTIONS,
      "agents.enabled": false,
      "features.apps": false,
      "features.plugins": false,
      "features.memories": false,
      "features.request_permissions_tool": false,
      "skills.include_instructions": false,
      "skills.bundled.enabled": false,
      project_doc_max_bytes: 0,
    })) {
      args.push("-c", `${key}=${JSON.stringify(value)}`);
    }
    args.push("-");

    let mismatch: string | undefined;
    let parsedHeader: Map<string, string> | undefined;
    let headerChecked = false;
    const { code, stdout, stderr, timedOut } = await runProcess("codex", args, {
      cwd: isolated,
      stdin: buildReviewerPrompt(slot, targetRepo, briefing, evidenceDir),
      onStderr: (all, kill) => {
        if (headerChecked) return;
        const header = parseCodexRuntimeHeader(all);
        if (!header) {
          if (all.length > CODEX_HEADER_SCAN_LIMIT) headerChecked = true;
          return;
        }
        parsedHeader = header;
        headerChecked = true;
        for (const [name, expected] of Object.entries({
          model: slot.model,
          "reasoning effort": slot.effort,
          sandbox: "read-only",
          approval: "never",
        })) {
          const actual = header.get(name);
          if (actual !== expected) {
            mismatch = `${name} mismatch (expected ${expected}, got ${actual ?? "missing"})`;
            kill();
          }
        }
      },
    });
    const header = parsedHeader ?? parseCodexRuntimeHeader(stderr);
    const model = header?.get("model");
    const effort = header?.get("reasoning effort");
    const sandbox = header?.get("sandbox");
    const approval = header?.get("approval");
    const sessionId = header?.get("session id");
    if (mismatch) throw new Error(`Codex reviewer aborted: ${mismatch}`);
    if (timedOut) throw new Error("Codex reviewer timed out");
    if (code !== 0 || !stdout.trim()) {
      const detail = excerpt(stderr);
      throw new Error(`Codex reviewer failed (exit ${code})${detail ? `: ${detail}` : ""}`);
    }
    if (model !== slot.model || effort !== slot.effort || sandbox !== "read-only" || approval !== "never" || !sessionId) {
      throw new Error("Codex reviewer did not confirm required model, effort, read-only sandbox, approval=never, and session ID");
    }
    return {
      review: stdout.trim(),
      runtime: {
        route: "cli",
        model: slot.model,
        confirmedModel: model,
        modelVerification: "confirmed",
        effort: slot.effort,
        confirmedEffort: effort,
        effortVerification: "confirmed",
        isolation: "codex-sandbox:read-only+approval:never",
        writeProbe: "denied",
        sessionId,
        exitCode: code,
        ok: true,
      },
    };
  } finally {
    await rm(isolated, { recursive: true, force: true });
  }
}

async function runClaudeSlot(slot: PanelSlot, targetRepo: string, briefing: string, evidenceDir?: string): Promise<{
  review: string;
  runtime: Omit<SlotRuntimeRecord, "slotId" | "harness" | "lens" | "repo">;
}> {
  const isolated = await mkdtemp(path.join(os.tmpdir(), "council-claude-"));
  try {
    const args = [
      "-p",
      "--restricted",
      "--setting-sources", "project",
      "--model", slot.model,
      "--effort", slot.effort,
      "--tools", "Read,Grep,Glob",
      "--disallowedTools", "Write,Edit,NotebookEdit,Bash,Agent,WebFetch,WebSearch",
      "--permission-mode", "plan",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--add-dir", targetRepo,
    ];
    if (evidenceDir) args.push("--add-dir", evidenceDir);
    args.push("--output-format", "json", "--append-system-prompt", REVIEWER_INSTRUCTIONS);

    const { code, stdout, stderr, timedOut } = await runProcess("claude", args, {
      cwd: isolated,
      stdin: buildReviewerPrompt(slot, targetRepo, briefing, evidenceDir),
    });
    if (timedOut) throw new Error("Claude reviewer timed out");
    if (code !== 0) {
      throw new Error(`Claude reviewer failed (exit ${code}): ${excerpt(stderr) || excerpt(stdout)}`);
    }
    const parsed = parseClaudeOutput(stdout, slot.model);
    return {
      review: parsed.review,
      runtime: {
        route: "cli",
        model: slot.model,
        confirmedModel: parsed.confirmedModel,
        modelVerification: "confirmed",
        effort: slot.effort,
        effortVerification: "unconfirmed-by-cli",
        isolation: "claude-restricted+project-settings+plan+read-only-tools",
        ...(parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
        exitCode: code,
        ok: true,
      },
    };
  } finally {
    await rm(isolated, { recursive: true, force: true });
  }
}

export const AGY_READ_ONLY_SETTINGS = {
  permissions: {
    allow: ["read_file(*)", "list_dir(*)", "find_by_name(*)", "grep_search(*)"],
    deny: ["write_file(*)", "edit_file(*)", "delete_file(*)", "run_command(*)", "invoke_subagent(*)"],
  },
} as const;

async function runAgySlot(slot: PanelSlot, targetRepo: string, briefing: string, evidenceDir?: string): Promise<{
  review: string;
  runtime: Omit<SlotRuntimeRecord, "slotId" | "harness" | "lens" | "repo">;
}> {
  const isolated = await mkdtemp(path.join(os.tmpdir(), "council-agy-"));
  try {
    // Write briefing and read-only permissions inside the isolated workspace so diffs never leak into argv.
    const promptBody = `${REVIEWER_INSTRUCTIONS}\n\n${buildReviewerPrompt(slot, targetRepo, briefing, evidenceDir)}\n`;
    const settingsPath = path.join(isolated, "settings.json");
    await writeFile(path.join(isolated, "briefing.md"), promptBody, { flag: "wx", mode: 0o600 });
    await writeFile(settingsPath, `${JSON.stringify(AGY_READ_ONLY_SETTINGS, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    const args = [
      "--model", slot.model,
      "--effort", slot.effort,
      "--sandbox",
      "--disable-slash-commands",
      "--settings", settingsPath,
      "--add-dir", targetRepo,
    ];
    if (evidenceDir) args.push("--add-dir", evidenceDir);
    args.push(
      "--output-format", "json",
      "-p", "Read briefing.md in the current workspace and follow all instructions in it exactly.",
    );
    const { code, stdout, stderr, timedOut } = await runProcess("agy", args, { cwd: isolated });
    if (timedOut) throw new Error("Antigravity reviewer timed out");
    if (code !== 0) {
      throw new Error(`Antigravity reviewer failed (exit ${code}): ${excerpt(stderr) || excerpt(stdout)}`);
    }
    const parsed = parseAgyOutput(stdout);
    // Antigravity CLI JSON output does not echo the executed model/effort; record that honestly.
    return {
      review: parsed.review,
      runtime: {
        route: "cli",
        model: slot.model,
        modelVerification: "unconfirmed-by-cli",
        effort: slot.effort,
        effortVerification: "unconfirmed-by-cli",
        isolation: "agy-sandbox+disable-slash-commands+read-only-permissions",
        ...(parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
        exitCode: code,
        ok: true,
      },
    };
  } finally {
    await rm(isolated, { recursive: true, force: true });
  }
}

export async function defaultExecuteSlot(
  slot: PanelSlot,
  targetRepo: string,
  briefing: string,
  evidenceDir?: string,
): Promise<{
  review: string;
  runtime: Omit<SlotRuntimeRecord, "slotId" | "harness" | "lens" | "repo">;
}> {
  if (slot.harness === "codex") return runCodexSlot(slot, targetRepo, briefing, evidenceDir);
  if (slot.harness === "claude") return runClaudeSlot(slot, targetRepo, briefing, evidenceDir);
  return runAgySlot(slot, targetRepo, briefing, evidenceDir);
}

async function gitRaw(cwd: string, args: string[]): Promise<Buffer> {
  const result = await exec("git", ["-C", cwd, ...args], {
    encoding: "buffer",
    maxBuffer: MAX_GIT_BUFFER,
    env: { ...process.env, LC_ALL: "C", LANGUAGE: "C" },
  });
  return result.stdout;
}

async function hashEntry(fullPath: string): Promise<string> {
  const info = await lstat(fullPath).catch(() => undefined);
  if (!info) return "missing";
  if (info.isSymbolicLink()) return `symlink:${await readlink(fullPath)}`;
  if (info.isDirectory()) return "dir";
  if (info.isFile()) return `file:${sha256(await readFile(fullPath))}`;
  return `other:${info.mode}`;
}

async function hashDirectoryTree(root: string): Promise<Array<[string, string]>> {
  const files: Array<[string, string]> = [];
  const walk = async (dir: string, relPrefix: string): Promise<void> => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        files.push([rel, `symlink:${await readlink(abs)}`]);
      } else if (entry.isDirectory()) {
        await walk(abs, rel);
      } else if (entry.isFile()) {
        files.push([rel, `file:${sha256(await readFile(abs))}`]);
      }
    }
  };
  await walk(root, "");
  return files;
}

async function resolveRepoForbiddenRoots(repoPath: string): Promise<{
  canonicalTarget: string;
  snapshotAnchor: string;
  forbiddenRoots: string[];
}> {
  const canonicalTarget = await realpath(repoPath);
  const forbidden = new Set<string>([canonicalTarget]);
  let snapshotAnchor = canonicalTarget;
  const top = await gitRaw(canonicalTarget, ["rev-parse", "--path-format=absolute", "--show-toplevel"])
    .then((buf) => buf.toString("utf8").replace(/\r?\n$/, ""))
    .catch(() => "");
  if (top) {
    const canonicalTop = await realpath(top);
    forbidden.add(canonicalTop);
    snapshotAnchor = canonicalTop;
  }
  const common = await gitRaw(canonicalTarget, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    .then((buf) => buf.toString("utf8").replace(/\r?\n$/, ""))
    .catch(() => "");
  if (common) {
    const canonicalCommon = await realpath(common);
    const commonRoot = path.basename(canonicalCommon) === ".git"
      ? path.dirname(canonicalCommon)
      : canonicalCommon.replace(/\.git$/, "");
    forbidden.add(commonRoot);
  }
  return { canonicalTarget, snapshotAnchor, forbiddenRoots: [...forbidden] };
}

/**
 * Captures a deterministic snapshot of tracked diffs, staged diffs, HEAD/branch state, assume-unchanged/skip-worktree
 * tracked files, non-ignored untracked files/nested git directories, and submodules (excluding Git-ignored paths).
 */
export async function captureCheckoutSnapshot(repoPath: string, visited: Set<string> = new Set()): Promise<CheckoutSnapshot> {
  const isRootCall = visited.size === 0;
  let canonicalRepo = await realpath(repoPath);
  const topRaw = await gitRaw(canonicalRepo, ["rev-parse", "--path-format=absolute", "--show-toplevel"])
    .then((buf) => buf.toString("utf8").replace(/\r?\n$/, ""))
    .catch(() => "");
  const canonicalTop = topRaw ? await realpath(topRaw) : undefined;

  if (isRootCall && canonicalTop) {
    // Anchor top-level Git snapshots at the repository root even when `--repo` points to a subfolder.
    canonicalRepo = canonicalTop;
  }
  visited.add(canonicalRepo);

  // Outside Git, or inside an uninitialized submodule directory that inherits its parent's Git top-level,
  // hash files directly so writes inside uninitialized submodules cannot hide behind a parent gitlink.
  if (!canonicalTop || (!isRootCall && canonicalTop !== canonicalRepo)) {
    return {
      version: 1,
      kind: "directory",
      repo: canonicalRepo,
      files: await hashDirectoryTree(canonicalRepo),
      submodules: [],
    };
  }

  const head = await gitRaw(canonicalRepo, ["rev-parse", "HEAD"])
    .then((buf) => buf.toString("utf8").trim())
    .catch(() => null);
  const statusPorcelain = (await gitRaw(canonicalRepo, ["status", "--porcelain=v1", "--branch", "-z", "-uall", "--ignore-submodules=none"])).toString("utf8");
  const trackedDiffHash = sha256(await gitRaw(canonicalRepo, ["diff", "--binary"]));
  const stagedDiffHash = sha256(await gitRaw(canonicalRepo, ["diff", "--cached", "--binary"]));

  const fileMap = new Map<string, string>();
  const subMap = new Map<string, CheckoutSnapshot>();

  // Hash tracked files marked assume-unchanged (lowercase tag) or skip-worktree ('S') since git diff skips them.
  const flaggedRaw = (await gitRaw(canonicalRepo, ["ls-files", "-v", "-z"])).toString("utf8");
  for (const record of flaggedRaw.split("\0")) {
    if (record.length < 3 || record[1] !== " ") continue;
    const tag = record[0]!;
    if (tag === "H") continue;
    const rel = record.slice(2);
    fileMap.set(rel, await hashEntry(path.join(canonicalRepo, rel)));
  }

  const untrackedRaw = (await gitRaw(canonicalRepo, ["ls-files", "--others", "--exclude-standard", "-z"])).toString("utf8");
  const untrackedPaths = untrackedRaw.split("\0").filter(Boolean).sort();
  for (const rel of untrackedPaths) {
    const abs = path.join(canonicalRepo, rel);
    const info = await lstat(abs).catch(() => undefined);
    if (info?.isDirectory() && !info.isSymbolicLink()) {
      const cleanRel = rel.replace(/\/+$/, "");
      const canonicalNested = await realpath(abs);
      if (canonicalNested !== canonicalRepo && isSameOrInside(canonicalNested, canonicalRepo) && !visited.has(canonicalNested)) {
        subMap.set(cleanRel, await captureCheckoutSnapshot(canonicalNested, visited));
      }
      continue;
    }
    fileMap.set(rel, await hashEntry(abs));
  }

  const gitmodulesPath = path.join(canonicalRepo, ".gitmodules");
  const hasGitmodules = await lstat(gitmodulesPath).then((info) => info.isFile()).catch(() => false);
  if (hasGitmodules) {
    let rawSub = "";
    try {
      rawSub = (await gitRaw(canonicalRepo, ["config", "--file", gitmodulesPath, "-z", "--get-regexp", "^submodule\\..*\\.path$"])).toString("utf8");
    } catch (error: unknown) {
      const exitCode = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (exitCode !== 1) {
        throw new Error(`Failed to parse .gitmodules in ${canonicalRepo}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const subPaths: string[] = [];
    for (const record of rawSub.split("\0")) {
      const nl = record.indexOf("\n");
      if (nl === -1) continue;
      const subPath = record.slice(nl + 1);
      if (subPath) subPaths.push(subPath);
    }
    for (const subPath of [...new Set(subPaths)].sort()) {
      const absSub = path.resolve(canonicalRepo, subPath);
      if (absSub === canonicalRepo || !isSameOrInside(absSub, canonicalRepo)) {
        throw new Error(`Invalid submodule path in .gitmodules: ${subPath}`);
      }
      const subInfo = await lstat(absSub).catch(() => undefined);
      if (!subInfo) continue;
      if (subInfo.isSymbolicLink() || !subInfo.isDirectory()) continue;
      const canonicalSub = await realpath(absSub);
      if (canonicalSub === canonicalRepo || !isSameOrInside(canonicalSub, canonicalRepo)) {
        throw new Error(`Invalid submodule path in .gitmodules: ${subPath}`);
      }
      if (!visited.has(canonicalSub) && !subMap.has(subPath)) {
        subMap.set(subPath, await captureCheckoutSnapshot(canonicalSub, visited));
      }
    }
  }

  const files = [...fileMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const submodules = [...subMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  return {
    version: 1,
    kind: "git",
    repo: canonicalRepo,
    head,
    statusPorcelain,
    trackedDiffHash,
    stagedDiffHash,
    files,
    submodules,
  };
}

export function diffCheckoutSnapshots(before: CheckoutSnapshot, after: CheckoutSnapshot, prefix = ""): string[] {
  const tag = (msg: string): string => (prefix ? `${prefix}: ${msg}` : msg);
  const changes: string[] = [];
  if (before.kind !== after.kind) changes.push(tag(`repository kind changed (${before.kind} -> ${after.kind})`));
  if (before.head !== after.head) changes.push(tag(`HEAD changed (${before.head ?? "none"} -> ${after.head ?? "none"})`));
  if (before.statusPorcelain !== after.statusPorcelain) changes.push(tag("git status changed"));
  if (before.trackedDiffHash !== after.trackedDiffHash) changes.push(tag("tracked diff changed"));
  if (before.stagedDiffHash !== after.stagedDiffHash) changes.push(tag("staged diff changed"));

  const beforeFiles = new Map(before.files);
  const afterFiles = new Map(after.files);
  const allFiles = new Set([...beforeFiles.keys(), ...afterFiles.keys()]);
  for (const rel of [...allFiles].sort()) {
    const prev = beforeFiles.get(rel);
    const next = afterFiles.get(rel);
    if (prev === undefined) changes.push(tag(`untracked file added: ${rel}`));
    else if (next === undefined) changes.push(tag(`untracked file removed: ${rel}`));
    else if (prev !== next) changes.push(tag(`untracked file modified: ${rel}`));
  }

  const beforeSubs = new Map(before.submodules);
  const afterSubs = new Map(after.submodules);
  const allSubs = new Set([...beforeSubs.keys(), ...afterSubs.keys()]);
  for (const sub of [...allSubs].sort()) {
    const prev = beforeSubs.get(sub);
    const next = afterSubs.get(sub);
    if (!prev || !next) changes.push(tag(`submodule set changed: ${sub}`));
    else changes.push(...diffCheckoutSnapshots(prev, next, prefix ? `${prefix}/${sub}` : `submodule ${sub}`));
  }

  return changes;
}

function parseSnapshot(raw: unknown): CheckoutSnapshot {
  if (!isRecord(raw) || raw.version !== 1 || (raw.kind !== "git" && raw.kind !== "directory")
    || typeof raw.repo !== "string" || !path.isAbsolute(raw.repo)
    || !Array.isArray(raw.files) || !Array.isArray(raw.submodules)) {
    throw new Error("Invalid checkout snapshot JSON");
  }
  const files: Array<[string, string]> = [];
  for (const entry of raw.files) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || typeof entry[1] !== "string") {
      throw new Error("Invalid checkout snapshot files list");
    }
    files.push([entry[0], entry[1]]);
  }
  const submodules: Array<[string, CheckoutSnapshot]> = [];
  for (const entry of raw.submodules) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string") {
      throw new Error("Invalid checkout snapshot submodules list");
    }
    submodules.push([entry[0], parseSnapshot(entry[1])]);
  }
  if (raw.kind === "git") {
    if ((typeof raw.head !== "string" && raw.head !== null)
      || typeof raw.statusPorcelain !== "string"
      || typeof raw.trackedDiffHash !== "string"
      || typeof raw.stagedDiffHash !== "string") {
      throw new Error("Invalid git checkout snapshot: missing required git state fields");
    }
    return {
      version: 1,
      kind: "git",
      repo: raw.repo,
      head: raw.head,
      statusPorcelain: raw.statusPorcelain,
      trackedDiffHash: raw.trackedDiffHash,
      stagedDiffHash: raw.stagedDiffHash,
      files,
      submodules,
    };
  }
  return {
    version: 1,
    kind: "directory",
    repo: raw.repo,
    files,
    submodules,
  };
}

async function prepareRoundDir(roundDir: string, artifactsRoot: string, forbiddenRoots: readonly string[]): Promise<string> {
  const artifacts = path.resolve(artifactsRoot);
  const destination = path.resolve(roundDir);
  const relative = path.relative(artifacts, destination);
  if (!relative || isOutsideRelative(relative)) {
    throw new Error("Round directory must be inside the profile artifacts directory");
  }
  const canonicalArtifacts = await realpath(artifacts);
  const parent = await realpath(path.dirname(destination));
  const parentRelative = path.relative(canonicalArtifacts, parent);
  if (isOutsideRelative(parentRelative) || forbiddenRoots.some((root) => isSameOrInside(parent, root))) {
    throw new Error("Round directory parent escapes artifacts or points into the reviewed repository");
  }
  const resolved = path.join(parent, path.basename(destination));
  await mkdir(resolved).catch((error: unknown) => {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  });
  const info = await lstat(resolved);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`Refusing to use round directory ${resolved}: not a regular directory`);
  }
  const canonical = await realpath(resolved);
  const canonicalRelative = path.relative(canonicalArtifacts, canonical);
  if (!canonicalRelative || isOutsideRelative(canonicalRelative) || forbiddenRoots.some((root) => isSameOrInside(canonical, root))) {
    throw new Error("Round directory must stay outside the reviewed repository and inside artifacts");
  }
  return canonical;
}

async function detectEvidenceDir(canonicalRound: string): Promise<string | undefined> {
  const candidate = path.join(canonicalRound, "evidence");
  const info = await lstat(candidate).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!info) return undefined;
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`Refusing to expose evidence path ${candidate}: not a regular directory`);
  }
  return await realpath(candidate);
}

async function assertNoSlotDirsExist(canonicalRound: string, slots: readonly PanelSlot[]): Promise<void> {
  for (const slot of slots) {
    const slotDir = path.join(canonicalRound, slot.slotId);
    const existing = await lstat(slotDir).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    });
    if (existing) {
      const err = new Error(`EEXIST: Slot directory already exists: ${slotDir}`) as NodeJS.ErrnoException;
      err.code = "EEXIST";
      throw err;
    }
  }
}

type BufferedSlotOutcome = {
  slot: PanelSlot;
  ok: boolean;
  review?: string;
  runtime: SlotRuntimeRecord;
};

/**
 * Creates each slot directory exclusively (`mkdir` fails with `EEXIST` even on an existing empty directory)
 * and publishes `review.md` and `runtime.json` atomically via temp-file `rename`, rolling back all created
 * directories on error.
 */
async function commitSlotResults(canonicalRound: string, outcomes: readonly BufferedSlotOutcome[]): Promise<SlotRunResult[]> {
  await assertNoSlotDirsExist(canonicalRound, outcomes.map((item) => item.slot));
  const createdDirs: string[] = [];
  const results: SlotRunResult[] = [];
  try {
    for (const outcome of outcomes) {
      const slotDir = path.join(canonicalRound, outcome.slot.slotId);
      await mkdir(slotDir, { mode: 0o700 });
      createdDirs.push(slotDir);
      const reviewPath = outcome.ok && outcome.review !== undefined
        ? path.join(slotDir, "review.md")
        : undefined;
      const runtimePath = path.join(slotDir, "runtime.json");
      const tmpReview = reviewPath ? path.join(slotDir, `.review.md.tmp-${randomUUID()}`) : undefined;
      const tmpRuntime = path.join(slotDir, `.runtime.json.tmp-${randomUUID()}`);
      let reviewFile: FileHandle | undefined;
      let runtimeFile: FileHandle | undefined;
      try {
        if (tmpReview && outcome.review !== undefined) {
          reviewFile = await open(tmpReview, "wx", 0o600);
          await reviewFile.writeFile(`${outcome.review.trimEnd()}\n`);
        }
        runtimeFile = await open(tmpRuntime, "wx", 0o600);
        await runtimeFile.writeFile(`${JSON.stringify(outcome.runtime, null, 2)}\n`);
      } finally {
        await reviewFile?.close();
        await runtimeFile?.close();
      }
      if (tmpReview && reviewPath) await rename(tmpReview, reviewPath);
      await rename(tmpRuntime, runtimePath);
      results.push({
        slotId: outcome.slot.slotId,
        harness: outcome.slot.harness,
        lens: outcome.slot.lens,
        ok: outcome.ok,
        runtimePath,
        ...(reviewPath ? { reviewPath } : {}),
        runtime: outcome.runtime,
      });
    }
    return results;
  } catch (error) {
    await Promise.all(createdDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    throw error;
  }
}

export async function runPanel(request: {
  slots: readonly PanelSlot[];
  repo: string;
  roundDir: string;
  artifactsRoot: string;
  briefing: string;
  executeSlot?: SlotExecutor;
}): Promise<{
  status: "complete" | "partial" | "failed" | "checkout_modified";
  roundDir: string;
  checkoutVerified: boolean;
  changes?: string[];
  results: SlotRunResult[];
}> {
  const { canonicalTarget: targetRepo, snapshotAnchor, forbiddenRoots } = await resolveRepoForbiddenRoots(request.repo);
  const canonicalRound = await prepareRoundDir(request.roundDir, request.artifactsRoot, forbiddenRoots);
  const evidenceDir = await detectEvidenceDir(canonicalRound);
  // Fail fast with zero side effects before spawning any child process.
  await assertNoSlotDirsExist(canonicalRound, request.slots);
  const beforeSnapshot = await captureCheckoutSnapshot(snapshotAnchor);
  const execute = request.executeSlot ?? defaultExecuteSlot;

  // Buffer every review in memory until all parallel reviewers finish so no sibling can read another's review.md.
  const buffered: BufferedSlotOutcome[] = await Promise.all(
    request.slots.map(async (slot): Promise<BufferedSlotOutcome> => {
      try {
        const output = await execute(slot, targetRepo, request.briefing, evidenceDir);
        const runtime: SlotRuntimeRecord = {
          slotId: slot.slotId,
          harness: slot.harness,
          lens: slot.lens,
          repo: targetRepo,
          ...output.runtime,
        };
        return { slot, ok: true, review: output.review, runtime };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const runtime: SlotRuntimeRecord = {
          slotId: slot.slotId,
          harness: slot.harness,
          lens: slot.lens,
          route: "cli",
          model: slot.model,
          effort: slot.effort,
          isolation: "unverified",
          modelVerification: "failed",
          effortVerification: "failed",
          repo: targetRepo,
          exitCode: null,
          ok: false,
          error: message,
        };
        return { slot, ok: false, runtime };
      }
    }),
  );

  const afterSnapshot = await captureCheckoutSnapshot(snapshotAnchor);
  const changes = diffCheckoutSnapshots(beforeSnapshot, afterSnapshot);
  if (changes.length > 0) {
    return { status: "checkout_modified", roundDir: canonicalRound, checkoutVerified: false, changes, results: [] };
  }

  const results = await commitSlotResults(canonicalRound, buffered);
  const succeeded = results.filter((item) => item.ok).length;
  const status = succeeded === results.length ? "complete" : succeeded > 0 ? "partial" : "failed";
  return { status, roundDir: canonicalRound, checkoutVerified: true, results };
}

function extractT3OptionValue(
  options: T3SlotResultInput["options"],
  optionKey: string,
): { present: false } | { present: true; value: unknown } {
  if (Array.isArray(options)) {
    const found = options.find((item) => isRecord(item) && item.id === optionKey);
    return found ? { present: true, value: found.value } : { present: false };
  }
  if (isRecord(options) && Object.hasOwn(options, optionKey)) {
    return { present: true, value: options[optionKey] };
  }
  return { present: false };
}

function validateT3SlotInput(raw: unknown): T3SlotResultInput {
  if (!isRecord(raw) || typeof raw.slotId !== "string" || !raw.slotId) {
    throw new Error("Invalid T3 results JSON: every entry must be an object with a string slotId");
  }
  const slotId = raw.slotId;
  if (raw.ok !== undefined && typeof raw.ok !== "boolean") {
    throw new Error(`Invalid T3 results JSON: slot "${slotId}" has non-boolean ok`);
  }
  if (raw.status !== undefined && typeof raw.status !== "string") {
    throw new Error(`Invalid T3 results JSON: slot "${slotId}" has non-string status`);
  }
  for (const field of ["childThreadId", "providerInstanceId", "model"] as const) {
    if (raw[field] !== undefined && typeof raw[field] !== "string") {
      throw new Error(`Invalid T3 results JSON: slot "${slotId}" has non-string ${field}`);
    }
  }
  for (const field of ["executedModel", "summary", "review", "error"] as const) {
    if (raw[field] !== undefined && raw[field] !== null && typeof raw[field] !== "string") {
      throw new Error(`Invalid T3 results JSON: slot "${slotId}" has invalid ${field}`);
    }
  }
  if (raw.options !== undefined && !Array.isArray(raw.options) && !isRecord(raw.options)) {
    throw new Error(`Invalid T3 results JSON: slot "${slotId}" has invalid options`);
  }
  if (Array.isArray(raw.options)) {
    for (const opt of raw.options) {
      if (!isRecord(opt) || typeof opt.id !== "string") {
        throw new Error(`Invalid T3 results JSON: slot "${slotId}" has malformed options entry`);
      }
    }
  }
  return raw as T3SlotResultInput;
}

/** Validates checkout integrity, confirms executed model/effort metadata, and writes Route 1 (T3) round artifacts. */
export async function recordT3Round(request: {
  slots: readonly PanelSlot[];
  repo: string;
  roundDir: string;
  artifactsRoot: string;
  beforeSnapshot: CheckoutSnapshot;
  slotResults: readonly T3SlotResultInput[];
}): Promise<{
  status: "complete" | "partial" | "failed" | "checkout_modified";
  roundDir: string;
  checkoutVerified: boolean;
  changes?: string[];
  results: SlotRunResult[];
}> {
  const { canonicalTarget: targetRepo, snapshotAnchor, forbiddenRoots } = await resolveRepoForbiddenRoots(request.repo);
  const canonicalRound = await prepareRoundDir(request.roundDir, request.artifactsRoot, forbiddenRoots);
  await assertNoSlotDirsExist(canonicalRound, request.slots);

  const afterSnapshot = await captureCheckoutSnapshot(snapshotAnchor);
  if (request.beforeSnapshot.repo !== snapshotAnchor) {
    throw new Error(`Snapshot repo mismatch: expected ${snapshotAnchor}, got ${request.beforeSnapshot.repo}`);
  }
  const changes = diffCheckoutSnapshots(request.beforeSnapshot, afterSnapshot);
  if (changes.length > 0) {
    return { status: "checkout_modified", roundDir: canonicalRound, checkoutVerified: false, changes, results: [] };
  }

  const bySlot = new Map<string, T3SlotResultInput>();
  for (const rawItem of request.slotResults) {
    const item = validateT3SlotInput(rawItem);
    if (bySlot.has(item.slotId)) {
      throw new Error(`Duplicate slotId in T3 results JSON: ${item.slotId}`);
    }
    bySlot.set(item.slotId, item);
  }

  const buffered: BufferedSlotOutcome[] = request.slots.map((slot): BufferedSlotOutcome => {
    const spec = HARNESS_SPECS[slot.harness];
    const entry = bySlot.get(slot.slotId);
    if (!entry) {
      return {
        slot,
        ok: false,
        runtime: {
          slotId: slot.slotId,
          harness: slot.harness,
          lens: slot.lens,
          route: "t3",
          providerInstanceId: slot.t3Target.providerInstanceId,
          model: slot.model,
          modelVerification: "failed",
          effort: slot.effort,
          effortVerification: "failed",
          isolation: "t3-prompt-only",
          repo: targetRepo,
          exitCode: null,
          ok: false,
          error: "Slot did not run or was omitted from T3 results",
        },
      };
    }

    const errors: string[] = [];
    const statusOk = entry.ok !== undefined
      ? entry.ok && (entry.status === undefined || entry.status === "completed")
      : entry.status === "completed";
    if (!statusOk) {
      errors.push(entry.error || `T3 delegate ended with status: ${entry.status ?? "unknown"}`);
    }
    if (entry.providerInstanceId && entry.providerInstanceId !== slot.t3Target.providerInstanceId) {
      errors.push(`Provider mismatch (expected ${slot.t3Target.providerInstanceId}, got ${entry.providerInstanceId})`);
    }

    let modelVerification: VerificationStatus = "unconfirmed-by-t3";
    let confirmedModel: string | undefined;
    if (typeof entry.executedModel === "string" && entry.executedModel.trim()) {
      if (isRequestedModel(slot.model, entry.executedModel)) {
        modelVerification = "confirmed";
        confirmedModel = entry.executedModel;
      } else {
        modelVerification = "mismatch";
        confirmedModel = entry.executedModel;
        errors.push(`Model mismatch (expected ${slot.model}, got ${entry.executedModel})`);
      }
    }

    let effortVerification: VerificationStatus = "unconfirmed-by-t3";
    let confirmedEffort: string | undefined;
    const observedEffort = extractT3OptionValue(entry.options, spec.t3OptionKey);
    if (observedEffort.present) {
      if (observedEffort.value === spec.t3OptionValue) {
        effortVerification = "confirmed";
        confirmedEffort = spec.t3OptionValue;
      } else {
        effortVerification = "mismatch";
        if (typeof observedEffort.value === "string") confirmedEffort = observedEffort.value;
        errors.push(`Effort mismatch for ${spec.t3OptionKey} (expected ${spec.t3OptionValue}, got ${String(observedEffort.value)})`);
      }
    }

    const reviewText = (typeof entry.summary === "string" ? entry.summary : typeof entry.review === "string" ? entry.review : "").trim();
    if (statusOk && !reviewText) {
      errors.push("T3 reviewer returned an empty review");
    }

    const ok = errors.length === 0;
    const runtime: SlotRuntimeRecord = {
      slotId: slot.slotId,
      harness: slot.harness,
      lens: slot.lens,
      route: "t3",
      providerInstanceId: entry.providerInstanceId ?? slot.t3Target.providerInstanceId,
      model: slot.model,
      ...(confirmedModel ? { confirmedModel } : {}),
      modelVerification: ok ? modelVerification : (modelVerification === "mismatch" ? "mismatch" : "failed"),
      effort: slot.effort,
      ...(confirmedEffort ? { confirmedEffort } : {}),
      effortVerification: ok ? effortVerification : (effortVerification === "mismatch" ? "mismatch" : "failed"),
      isolation: "t3-prompt-only",
      ...(entry.childThreadId ? { childThreadId: entry.childThreadId } : {}),
      repo: targetRepo,
      exitCode: ok ? 0 : 1,
      ok,
      ...(errors.length > 0 ? { error: errors.join("; ") } : {}),
    };
    return { slot, ok, ...(ok ? { review: reviewText } : {}), runtime };
  });

  const results = await commitSlotResults(canonicalRound, buffered);
  const succeeded = results.filter((item) => item.ok).length;
  const status = succeeded === results.length ? "complete" : succeeded > 0 ? "partial" : "failed";
  return { status, roundDir: canonicalRound, checkoutVerified: true, results };
}

async function readRegularJsonFile(filePath: string, label: string): Promise<unknown> {
  const info = await lstat(filePath);
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`Refusing to read ${label} ${filePath}: not a regular file`);
  }
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    throw new Error(`Invalid JSON in ${label} ${filePath}`);
  }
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

async function writeSnapshotFile(outPath: string, snapshot: CheckoutSnapshot, forbiddenRoots: readonly string[]): Promise<string> {
  const resolved = path.resolve(outPath);
  const parent = path.dirname(resolved);
  const preCanonicalParent = await resolveCanonicalMaybeMissing(parent);
  if (forbiddenRoots.some((root) => isSameOrInside(preCanonicalParent, root) || isSameOrInside(parent, root))) {
    throw new Error(`Refusing to write checkout snapshot inside the reviewed repository: ${outPath}`);
  }
  await mkdir(parent, { recursive: true });
  const canonicalParent = await realpath(parent);
  if (forbiddenRoots.some((root) => isSameOrInside(canonicalParent, root))) {
    throw new Error(`Refusing to write checkout snapshot inside the reviewed repository: ${outPath}`);
  }
  const existing = await lstat(resolved).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    throw new Error(`Refusing to overwrite snapshot path ${resolved}: not a regular file`);
  }
  const tmp = `${resolved}.tmp-${randomUUID()}`;
  let wrote = false;
  try {
    await writeFile(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    wrote = true;
    await rename(tmp, resolved);
  } catch (error) {
    if (wrote) await rm(tmp, { force: true });
    throw error;
  }
  return resolved;
}

export async function main(argv: string[], write: (line: string) => void = console.log): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      repo: { type: "string" },
      host: { type: "string" },
      runtime: { type: "string" },
      capabilities: { type: "string" },
      "snapshot-out": { type: "string" },
      out: { type: "string" },
      before: { type: "string" },
      results: { type: "string" },
      "round-dir": { type: "string" },
      "config-dir": { type: "string" },
      "artifacts-root": { type: "string" },
    },
  });
  const [command, ...extra] = positionals;
  if (extra.length > 0 || !values.repo) {
    throw new Error("Usage: council-panel.mts <plan|snapshot|record-t3|run> --repo <abs-path> ...");
  }

  if (command === "snapshot") {
    if (!values.out) throw new Error("--out <file> is required for snapshot");
    const { snapshotAnchor, forbiddenRoots } = await resolveRepoForbiddenRoots(values.repo);
    const snapshot = await captureCheckoutSnapshot(snapshotAnchor);
    const snapshotPath = await writeSnapshotFile(values.out, snapshot, forbiddenRoots);
    write(JSON.stringify({ status: "ok", repo: snapshotAnchor, snapshotPath }, null, 2));
    return 0;
  }

  if (!values.host || !isCouncilHarness(values.host)) {
    throw new Error("Usage: council-panel.mts <plan|record-t3|run> --repo <abs-path> --host <codex|claude|antigravity> ...");
  }
  const hostHarness = values.host;
  const configRoot = values["config-dir"] ?? DEFAULT_CONFIG_ROOT;
  const loaded = await readRepoConfig(configRoot, values.repo);
  if (!loaded.config) {
    write(JSON.stringify({
      status: "not_configured",
      repoName: loaded.identity.repoName,
      repoRoot: loaded.identity.repoRoot,
      configPath: loaded.configPath,
    }, null, 2));
    return 2;
  }

  const slots = resolvePanelSlots(loaded.config, hostHarness);

  if (command === "plan") {
    const runtime: PanelRuntime = values.runtime === "t3" ? "t3" : values.runtime === "cli" ? "cli" : (() => {
      throw new Error("--runtime must be t3 or cli");
    })();
    if (runtime === "t3") {
      if (!values.capabilities) {
        throw new Error("--capabilities <file> is required when --runtime t3");
      }
      const rawCapabilities = await readRegularJsonFile(values.capabilities, "capabilities file");
      const checked = validateT3Capabilities(slots, hostHarness, rawCapabilities);
      let snapshotPath: string | undefined;
      if (values["snapshot-out"]) {
        const { snapshotAnchor, forbiddenRoots } = await resolveRepoForbiddenRoots(values.repo);
        const snapshot = await captureCheckoutSnapshot(snapshotAnchor);
        snapshotPath = await writeSnapshotFile(values["snapshot-out"], snapshot, forbiddenRoots);
      }
      write(JSON.stringify({
        status: checked.ready ? "ready" : "unavailable",
        runtime,
        hostHarness,
        mode: loaded.config.mode,
        configPath: loaded.configPath,
        ...(snapshotPath ? { snapshotPath } : {}),
        reviewerInstructions: REVIEWER_INSTRUCTIONS,
        slots: checked.available,
        unavailable: checked.unavailable,
      }, null, 2));
      return checked.ready ? 0 : 3;
    }
    let snapshotPath: string | undefined;
    if (values["snapshot-out"]) {
      const { snapshotAnchor, forbiddenRoots } = await resolveRepoForbiddenRoots(values.repo);
      const snapshot = await captureCheckoutSnapshot(snapshotAnchor);
      snapshotPath = await writeSnapshotFile(values["snapshot-out"], snapshot, forbiddenRoots);
    }
    write(JSON.stringify({
      status: "ready",
      runtime,
      hostHarness,
      mode: loaded.config.mode,
      configPath: loaded.configPath,
      ...(snapshotPath ? { snapshotPath } : {}),
      reviewerInstructions: REVIEWER_INSTRUCTIONS,
      slots,
      unavailable: [],
    }, null, 2));
    return 0;
  }

  if (command === "record-t3") {
    if (!values["round-dir"]) throw new Error("--round-dir is required for record-t3");
    if (!values.before) throw new Error("--before <snapshot.json> is required for record-t3");
    if (!values.results) throw new Error("--results <results.json> is required for record-t3");
    const beforeSnapshot = parseSnapshot(await readRegularJsonFile(values.before, "snapshot file"));
    const rawResults = await readRegularJsonFile(values.results, "T3 results file");
    const slotResults = Array.isArray(rawResults)
      ? rawResults
      : isRecord(rawResults) && Array.isArray(rawResults.results)
        ? rawResults.results
        : (() => { throw new Error("Invalid T3 results JSON: expected an array or { results: [...] }"); })();
    const outcome = await recordT3Round({
      slots,
      repo: values.repo,
      roundDir: values["round-dir"],
      artifactsRoot: values["artifacts-root"] ?? DEFAULT_ARTIFACTS_ROOT,
      beforeSnapshot,
      slotResults: slotResults as T3SlotResultInput[],
    });
    write(JSON.stringify({
      status: outcome.status,
      runtime: "t3",
      hostHarness,
      mode: loaded.config.mode,
      roundDir: outcome.roundDir,
      checkoutVerified: outcome.checkoutVerified,
      ...(outcome.changes ? { changes: outcome.changes } : {}),
      results: outcome.results,
    }, null, 2));
    return outcome.status === "checkout_modified" ? 4 : outcome.status === "failed" ? 1 : 0;
  }

  if (command === "run") {
    if (!values["round-dir"]) throw new Error("--round-dir is required for run");
    let briefing = "";
    for await (const chunk of process.stdin) briefing += String(chunk);
    if (!briefing.trim()) throw new Error("Briefing on stdin is required for run");
    const outcome = await runPanel({
      slots,
      repo: values.repo,
      roundDir: values["round-dir"],
      artifactsRoot: values["artifacts-root"] ?? DEFAULT_ARTIFACTS_ROOT,
      briefing,
    });
    write(JSON.stringify({
      status: outcome.status,
      runtime: "cli",
      hostHarness,
      mode: loaded.config.mode,
      roundDir: outcome.roundDir,
      checkoutVerified: outcome.checkoutVerified,
      ...(outcome.changes ? { changes: outcome.changes } : {}),
      results: outcome.results,
    }, null, 2));
    return outcome.status === "checkout_modified" ? 4 : outcome.status === "failed" ? 1 : 0;
  }

  throw new Error(`Unknown command: ${command ?? "(missing)"}. Expected plan, snapshot, record-t3, or run`);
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
