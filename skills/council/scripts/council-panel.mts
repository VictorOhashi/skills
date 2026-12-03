// Resolves council sub-agents deterministically (T3 Code or CLI) and runs isolated read-only CLI reviewers in parallel.
// Usage:
//   node council-panel.mts plan --repo <abs-path> --host <codex|claude|antigravity> --runtime <t3|cli> [--capabilities <file>] [--config-dir <dir>]
//   node council-panel.mts run  --repo <abs-path> --host <codex|claude|antigravity> --round-dir <abs-dir> [--config-dir <dir>] [--artifacts-root <dir>] < briefing.md
import { execFile, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile, type FileHandle } from "node:fs/promises";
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

export const HARNESS_SPECS: Readonly<Record<CouncilHarness, HarnessSpec>> = {
  claude: {
    harness: "claude",
    model: "claude-opus-5-5",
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

export type ModelVerification = "confirmed" | "unconfirmed-by-cli" | "failed";

export type SlotRuntimeRecord = {
  slotId: string;
  harness: CouncilHarness;
  lens: ReviewLens;
  model: string;
  effort: string;
  isolation: string;
  modelVerification: ModelVerification;
  sessionId: string | undefined;
  repo: string;
  exitCode: number | null;
  ok: boolean;
  error?: string;
  confirmedModel?: string;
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

export const REVIEWER_INSTRUCTIONS = [
  "Review only as an independent council member. Do not edit files, commit, push, publish, or delegate.",
  "Evaluate strictly against the verifiable acceptance criteria and repository standards in the briefing.",
  "Never assign numeric scores. Give each criterion a binary verdict: PASS, FAIL, or UNVERIFIED.",
  "Back every finding with concrete evidence (file:line, symbol/flow, or captured evidence) and an explicit verification or reproduction step.",
  "Do not speculate without proof; mark missing evidence as UNVERIFIED instead of guessing.",
].join("\n");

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
      if (model.options !== undefined) {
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
    const modelEntry = provider.models.find((item) => item.id === slot.model);
    if (!modelEntry) {
      if (!(provider.omittedModels > 0)) {
        unavailable.push({
          slotId: slot.slotId,
          harness: slot.harness,
          providerInstanceId: slot.t3Target.providerInstanceId,
          model: slot.model,
          reason: `Model "${slot.model}" is not listed for provider "${slot.t3Target.providerInstanceId}"`,
        });
        continue;
      }
    } else if (Array.isArray(modelEntry.options)) {
      const spec = HARNESS_SPECS[slot.harness];
      const option = modelEntry.options.find((item) => item.id === spec.t3OptionKey);
      if (!option || !option.values.includes(spec.t3OptionValue)) {
        unavailable.push({
          slotId: slot.slotId,
          harness: slot.harness,
          providerInstanceId: slot.t3Target.providerInstanceId,
          model: slot.model,
          reason: `Option ${spec.t3OptionKey}=${spec.t3OptionValue} is not supported by "${slot.model}"`,
        });
        continue;
      }
    }
    available.push(slot);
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
  const models = Object.keys(parsed.modelUsage);
  if (!models.includes(expectedModel)) {
    throw new Error(`Claude CLI did not confirm model ${expectedModel} (observed: ${models.join(", ") || "none"})`);
  }
  return { review, sessionId, confirmedModel: expectedModel };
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

async function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; stdin?: string; timeoutMs?: number; onStderr?: (chunk: string, kill: () => void) => void },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(command, args, { cwd: options.cwd, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  const kill = (): void => { child.kill("SIGTERM"); };
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
    options.onStderr?.(stderr, kill);
  });
  child.stdin.on("error", () => { /* Reported on close/error. */ });
  if (options.stdin !== undefined) child.stdin.end(options.stdin);
  else child.stdin.end();
  const deadline = setTimeout(kill, options.timeoutMs ?? 15 * 60_000);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    return { code, stdout, stderr };
  } finally {
    clearTimeout(deadline);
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
    const { code, stdout, stderr } = await runProcess("codex", args, {
      cwd: isolated,
      stdin: buildReviewerPrompt(slot, targetRepo, briefing, evidenceDir),
      onStderr: (all, kill) => {
        const header = parseCodexRuntimeHeader(all);
        if (!header) return;
        for (const [name, expected] of Object.entries({
          model: slot.model,
          "reasoning effort": slot.effort,
          sandbox: "read-only",
          approval: "never",
        })) {
          const actual = header.get(name);
          if (actual && actual !== expected) {
            mismatch = `${name} mismatch (expected ${expected}, got ${actual})`;
            kill();
          }
        }
      },
    });
    const header = parseCodexRuntimeHeader(stderr);
    const model = header?.get("model");
    const effort = header?.get("reasoning effort");
    const sandbox = header?.get("sandbox");
    const approval = header?.get("approval");
    const sessionId = header?.get("session id");
    if (mismatch) throw new Error(`Codex reviewer aborted: ${mismatch}`);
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
        model: slot.model,
        confirmedModel: model,
        modelVerification: "confirmed",
        effort: slot.effort,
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

    const { code, stdout, stderr } = await runProcess("claude", args, {
      cwd: isolated,
      stdin: buildReviewerPrompt(slot, targetRepo, briefing, evidenceDir),
    });
    if (code !== 0) {
      throw new Error(`Claude reviewer failed (exit ${code}): ${excerpt(stderr) || excerpt(stdout)}`);
    }
    const parsed = parseClaudeOutput(stdout, slot.model);
    return {
      review: parsed.review,
      runtime: {
        model: slot.model,
        confirmedModel: parsed.confirmedModel,
        modelVerification: "confirmed",
        effort: slot.effort,
        isolation: "claude-restricted+project-settings+plan+read-only-tools",
        sessionId: parsed.sessionId,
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
    // Write the briefing and read-only permissions inside the isolated workspace so diffs never leak into argv,
    // writes/commands/subagents are explicitly denied, and headless mode auto-denies any unlisted tool.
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
    const { code, stdout, stderr } = await runProcess("agy", args, { cwd: isolated });
    if (code !== 0) {
      throw new Error(`Antigravity reviewer failed (exit ${code}): ${excerpt(stderr) || excerpt(stdout)}`);
    }
    const parsed = parseAgyOutput(stdout);
    // Antigravity CLI JSON output does not echo the executed model/effort; record that honestly instead of claiming confirmation.
    return {
      review: parsed.review,
      runtime: {
        model: slot.model,
        modelVerification: "unconfirmed-by-cli",
        effort: slot.effort,
        isolation: "agy-sandbox+disable-slash-commands+read-only-permissions",
        sessionId: parsed.sessionId,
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

async function prepareRoundDir(roundDir: string, artifactsRoot: string, targetRepo: string): Promise<string> {
  const artifacts = path.resolve(artifactsRoot);
  const destination = path.resolve(roundDir);
  const relative = path.relative(artifacts, destination);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Round directory must be inside the profile artifacts directory");
  }
  const canonicalArtifacts = await realpath(artifacts);
  const parent = await realpath(path.dirname(destination));
  const parentRelative = path.relative(canonicalArtifacts, parent);
  if (parentRelative.startsWith("..") || path.isAbsolute(parentRelative)
    || parent === targetRepo || parent.startsWith(targetRepo + path.sep)) {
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
  if (!canonicalRelative || canonicalRelative.startsWith("..") || path.isAbsolute(canonicalRelative)
    || canonical === targetRepo || canonical.startsWith(targetRepo + path.sep)) {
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

export async function runPanel(request: {
  slots: readonly PanelSlot[];
  repo: string;
  roundDir: string;
  artifactsRoot: string;
  briefing: string;
  executeSlot?: SlotExecutor;
}): Promise<{ status: "complete" | "partial" | "failed"; roundDir: string; results: SlotRunResult[] }> {
  const targetRepo = await realpath(request.repo);
  const canonicalRound = await prepareRoundDir(request.roundDir, request.artifactsRoot, targetRepo);
  const evidenceDir = await detectEvidenceDir(canonicalRound);
  const execute = request.executeSlot ?? defaultExecuteSlot;

  // Pre-create every slot directory and reserve runtime.json before spawning any subprocess so partial setup never leaks children.
  const prepared: Array<{ slot: PanelSlot; runtimePath: string; reviewPath: string; runtimeFile: FileHandle }> = [];
  try {
    for (const slot of request.slots) {
      const slotDir = path.join(canonicalRound, slot.slotId);
      await mkdir(slotDir);
      const slotInfo = await lstat(slotDir);
      if (slotInfo.isSymbolicLink() || !slotInfo.isDirectory()) {
        throw new Error(`Refusing to write slot ${slot.slotId}: not a directory`);
      }
      const runtimePath = path.join(slotDir, "runtime.json");
      const reviewPath = path.join(slotDir, "review.md");
      const runtimeFile = await open(runtimePath, "wx", 0o600);
      prepared.push({ slot, runtimePath, reviewPath, runtimeFile });
    }
  } catch (error) {
    await Promise.all(prepared.map((item) => item.runtimeFile.close()));
    throw error;
  }

  const results = await Promise.all(
    prepared.map(async ({ slot, runtimePath, reviewPath, runtimeFile }): Promise<SlotRunResult> => {
      let reviewFile: FileHandle | undefined;
      try {
        const output = await execute(slot, targetRepo, request.briefing, evidenceDir);
        reviewFile = await open(reviewPath, "wx", 0o600);
        await reviewFile.writeFile(`${output.review.trimEnd()}\n`);
        const runtime: SlotRuntimeRecord = {
          slotId: slot.slotId,
          harness: slot.harness,
          lens: slot.lens,
          repo: targetRepo,
          ...output.runtime,
        };
        await runtimeFile.writeFile(`${JSON.stringify(runtime, null, 2)}\n`);
        return { slotId: slot.slotId, harness: slot.harness, lens: slot.lens, ok: true, runtimePath, reviewPath, runtime };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const runtime: SlotRuntimeRecord = {
          slotId: slot.slotId,
          harness: slot.harness,
          lens: slot.lens,
          model: slot.model,
          effort: slot.effort,
          isolation: "unverified",
          modelVerification: "failed",
          sessionId: undefined,
          repo: targetRepo,
          exitCode: null,
          ok: false,
          error: message,
        };
        await runtimeFile.writeFile(`${JSON.stringify(runtime, null, 2)}\n`);
        return { slotId: slot.slotId, harness: slot.harness, lens: slot.lens, ok: false, runtimePath, runtime };
      } finally {
        await runtimeFile.close();
        await reviewFile?.close();
      }
    }),
  );

  const succeeded = results.filter((item) => item.ok).length;
  const status = succeeded === results.length ? "complete" : succeeded > 0 ? "partial" : "failed";
  return { status, roundDir: canonicalRound, results };
}

async function readCapabilitiesFile(filePath: string): Promise<unknown> {
  const info = await lstat(filePath);
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`Refusing to read capabilities file ${filePath}: not a regular file`);
  }
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    throw new Error(`Invalid JSON in capabilities file ${filePath}`);
  }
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
      "round-dir": { type: "string" },
      "config-dir": { type: "string" },
      "artifacts-root": { type: "string" },
    },
  });
  const [command, ...extra] = positionals;
  if (extra.length > 0 || !values.repo || !values.host || !isCouncilHarness(values.host)) {
    throw new Error("Usage: council-panel.mts <plan|run> --repo <abs-path> --host <codex|claude|antigravity> ...");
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
      const rawCapabilities = await readCapabilitiesFile(values.capabilities);
      const checked = validateT3Capabilities(slots, hostHarness, rawCapabilities);
      write(JSON.stringify({
        status: checked.ready ? "ready" : "unavailable",
        runtime,
        hostHarness,
        mode: loaded.config.mode,
        configPath: loaded.configPath,
        reviewerInstructions: REVIEWER_INSTRUCTIONS,
        slots: checked.available,
        unavailable: checked.unavailable,
      }, null, 2));
      return checked.ready ? 0 : 3;
    }
    write(JSON.stringify({
      status: "ready",
      runtime,
      hostHarness,
      mode: loaded.config.mode,
      configPath: loaded.configPath,
      reviewerInstructions: REVIEWER_INSTRUCTIONS,
      slots,
      unavailable: [],
    }, null, 2));
    return 0;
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
      results: outcome.results,
    }, null, 2));
    return outcome.status === "failed" ? 1 : 0;
  }

  throw new Error(`Unknown command: ${command ?? "(missing)"}. Expected plan or run`);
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
