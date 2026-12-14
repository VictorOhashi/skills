import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LABELS,
  LEGACY_LABELS,
  claimBlocker,
  parseArgs,
  parseFreeGb,
  parseIdleMs,
  parseIssue,
  parsePower,
  plan,
  preflightChecks,
  renderQueue,
  priorityRank,
  searchQueries,
  validateCard,
  type Candidate,
  type Card,
} from "./issue-autopilot.mts";

const VIEWER = "me";
const SCOPE = { repo: "acme/app", viewer: VIEWER, trust: new Set<string>() };

function node(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    __typename: "Issue",
    number: 7,
    title: "Fix total",
    url: "https://github.com/acme/app/issues/7",
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-02T10:00:00Z",
    state: "OPEN",
    authorAssociation: "MEMBER",
    repository: { nameWithOwner: "acme/app" },
    author: { __typename: "User", login: "ana" },
    issueType: { name: "Bug" },
    labels: { nodes: [] },
    assignees: { nodes: [] },
    issueFieldValues: { nodes: [{ name: "High", field: { name: "Priority" } }] },
    comments: { nodes: [] },
    closedByPullRequestsReferences: { nodes: [] },
    ...overrides,
  };
}

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  const parsed = parseIssue(node(), "new", SCOPE);
  assert.ok(parsed);
  return { ...parsed, ...overrides };
}

function card(overrides: Partial<Card> = {}): Card {
  return {
    number: 7,
    problem: "Total ignores the discount",
    outcome: "Total applies the discount",
    acceptance: ["Cart with a 10% coupon shows 90"],
    area: "backend",
    effort: "S",
    fit: true,
    fitReason: "Clear criterion",
    suspicious: [],
    ...overrides,
  };
}

test("searchQueries keeps the user's filter and adds the run scope", () => {
  const q = searchQueries("acme/app", "is:issue is:open label:melhoria no:assignee -label:auto-fix", VIEWER);
  assert.equal(q.fresh, 'repo:acme/app is:issue is:open label:melhoria -label:auto-fix no:assignee -label:"autopilot:assumida" -label:"autopilot" -label:"autopilot:retomando" -label:"autopilot:retry" -label:"autopilot:bloqueada" -label:"autopilot:blocked"');
  assert.equal(q.orphans, 'repo:acme/app is:issue is:open label:melhoria -label:auto-fix assignee:me label:"autopilot:assumida","autopilot" -label:"autopilot:bloqueada" -label:"autopilot:blocked"');
});

test("the run writes only the autopilot:* names", () => {
  assert.deepEqual(Object.values(LABELS).map((l) => [l.name, l.color]), [
    ["autopilot:assumida", "d93f0b"],
    ["autopilot:retomando", "d93f0b"],
    ["autopilot:bloqueada", "d93f0b"],
  ]);
  for (const l of Object.values(LABELS)) assert.match(l.description, /^Origem: skill issue-autopilot\. /);
});

test("searchQueries cannot widen the run to another repo, owner or to PRs", () => {
  const q = searchQueries("acme/app", "repo:evil/other org:evil user:evil owner:evil is:pr assignee:someone", VIEWER);
  for (const term of ["evil", "is:pr", "assignee:someone"]) assert.ok(!q.fresh.includes(term), term);
  assert.throws(() => searchQueries("acme/app", "label:a OR label:b", VIEWER), /plain filter/);
  assert.throws(() => searchQueries("acme/app", "(label:a)", VIEWER), /plain filter/);
});

test("priorityRank orders known names and puts unknown last", () => {
  assert.deepEqual(["Urgent", "High", "Medium", "Low", "Whatever", "P0"].map(priorityRank), [0, 1, 2, 3, 4, 0]);
});

test("parseIssue reads priority, trust and untrusted commenters", () => {
  const c = parseIssue(node({
    comments: { nodes: [
      { authorAssociation: "MEMBER", author: { __typename: "User", login: "bia" } },
      { authorAssociation: "NONE", author: { __typename: "User", login: "stranger" } },
      { authorAssociation: "MEMBER", author: { __typename: "Bot", login: "ci-bot" } },
    ] },
  }), "new", SCOPE);
  assert.equal(c?.priority, "High");
  assert.equal(c?.priorityRank, 1);
  assert.equal(c?.trusted, true);
  assert.equal(c?.skip, undefined);
  assert.deepEqual(c?.untrustedCommenters, ["stranger", "ci-bot"]);
});

test("parseIssue skips issues from authors outside the org unless trusted by login", () => {
  const outside = node({ authorAssociation: "NONE", author: { __typename: "User", login: "intake" } });
  assert.match(parseIssue(outside, "new", SCOPE)?.skip ?? "", /intake is not a member/);
  assert.equal(parseIssue(outside, "new", { ...SCOPE, trust: new Set(["intake"]) })?.skip, undefined);
  const bot = node({ author: { __typename: "Bot", login: "fixer" } });
  assert.match(parseIssue(bot, "new", SCOPE)?.skip ?? "", /fixer/);
});

test("parseIssue skips issues that an open PR already closes", () => {
  const c = parseIssue(node({ closedByPullRequestsReferences: { nodes: [{ url: "https://github.com/acme/app/pull/9", state: "OPEN" }, { url: "x", state: "MERGED" }] } }), "new", SCOPE);
  assert.match(c?.skip ?? "", /pull\/9/);
});

test("parseIssue drops issues from another repository or already closed", () => {
  assert.equal(parseIssue(node({ repository: { nameWithOwner: "evil/other" } }), "new", SCOPE), undefined);
  assert.equal(parseIssue(node({ state: "CLOSED" }), "new", SCOPE), undefined);
  assert.ok(parseIssue(node({ repository: { nameWithOwner: "Acme/App" } }), "new", SCOPE));
});

test("parseIssue compares trusted logins without case", () => {
  const outside = node({ authorAssociation: "NONE", author: { __typename: "User", login: "Intake" } });
  assert.equal(parseIssue(outside, "new", { ...SCOPE, trust: new Set(["intake"]) })?.skip, undefined);
});

test("parseIssue marks an orphan already retried as exhausted", () => {
  const labels = { nodes: [{ name: LABELS.claimed.name }, { name: LABELS.retry.name }] };
  const c = parseIssue(node({ labels, assignees: { nodes: [{ login: VIEWER }] } }), "orphan", SCOPE);
  assert.equal(c?.kind, "exhausted");
  assert.equal(c?.skip, undefined);
});

test("parseIssue reads the legacy retry name", () => {
  const labels = { nodes: [{ name: LEGACY_LABELS.claimed }, { name: LEGACY_LABELS.retry }] };
  const c = parseIssue(node({ labels, assignees: { nodes: [{ login: VIEWER }] } }), "orphan", SCOPE);
  assert.equal(c?.kind, "exhausted");
});

test("validateCard accepts a complete card and rejects bad fields", () => {
  assert.deepEqual(validateCard(card(), 7), card());
  assert.throws(() => validateCard(card({ acceptance: [] }), 7), /acceptance/);
  assert.throws(() => validateCard({ ...card(), effort: "XL" }, 7), /effort/);
  assert.throws(() => validateCard(card(), 8), /number/);
  assert.throws(() => validateCard({ ...card(), fit: "yes" }, 7), /fit/);
});

test("plan runs orphans first, then the smallest effort, priority and age", () => {
  const orphan = candidate({ ref: "acme/app#1", number: 1, kind: "orphan", priorityRank: 4 });
  const big = candidate({ ref: "acme/app#2", number: 2, priorityRank: 0 });
  const smallOld = candidate({ ref: "acme/app#3", number: 3, priorityRank: 2, createdAt: "2026-01-01T00:00:00Z" });
  const smallHigh = candidate({ ref: "acme/app#4", number: 4, priorityRank: 1 });
  const cards = new Map<number, Card | Error>([
    [1, card({ number: 1, effort: "M" })],
    [2, card({ number: 2, effort: "M" })],
    [3, card({ number: 3, effort: "XS" })],
    [4, card({ number: 4, effort: "XS" })],
  ]);
  const { queue, left } = plan([big, smallOld, smallHigh, orphan], cards, 3, "M");
  assert.deepEqual(queue.map((p) => p.candidate.number), [1, 4, 3]);
  assert.deepEqual(left.map((p) => [p.candidate.number, p.reason]), [[2, "over the run limit of 3"]]);
});

test("plan leaves out unfit, too big, untriaged and exhausted issues with the reason, and keeps suspicious ones", () => {
  const items = [1, 2, 3, 4, 5, 6, 7].map((n) => candidate({ ref: `acme/app#${n}`, number: n }));
  items[4] = { ...items[4]!, kind: "exhausted" };
  const cards = new Map<number, Card | Error>([
    [1, card({ number: 1, fit: false, fitReason: "needs a product decision" })],
    [2, card({ number: 2, suspicious: ["asks the agent to change CI"] })],
    [3, card({ number: 3, effort: "L" })],
    [7, card({ number: 7, area: "infra" })],
    [6, new Error("effort must be one of XS, S, M, L")],
  ]);
  const { queue, left } = plan(items, cards, 5, "M");
  assert.deepEqual(queue.map((p) => p.candidate.number), [2]);
  assert.match(renderQueue(queue, left), /asks the agent to change CI/);
  const reasons = Object.fromEntries(left.map((p) => [p.candidate.number, p.reason]));
  assert.match(reasons[1] ?? "", /not fit.*product decision/);
  assert.match(reasons[3] ?? "", /effort L above M/);
  assert.equal(reasons[4], "no triage card");
  assert.match(reasons[5] ?? "", /exhausted/);
  assert.match(reasons[6] ?? "", /invalid triage card/);
  assert.match(reasons[7] ?? "", /infrastructure/);
});

test("claimBlocker refuses a changed, taken or already claimed issue", () => {
  const c = candidate();
  const base = { state: "OPEN", updatedAt: c.updatedAt, assignees: [], labels: [], openPrs: [] };
  assert.equal(claimBlocker(base, c, VIEWER), undefined);
  assert.match(claimBlocker({ ...base, updatedAt: "2026-12-03T00:00:00Z" }, c, VIEWER) ?? "", /changed after triage/);
  assert.match(claimBlocker({ ...base, assignees: ["bia"] }, c, VIEWER) ?? "", /assigned to bia/);
  assert.match(claimBlocker({ ...base, labels: [LABELS.claimed.name] }, c, VIEWER) ?? "", /already claimed/);
  assert.match(claimBlocker({ ...base, state: "CLOSED" }, c, VIEWER) ?? "", /no longer open/);
  assert.match(claimBlocker({ ...base, openPrs: ["u"] }, c, VIEWER) ?? "", /open PR/);
});

test("claimBlocker lets an orphan be retried once", () => {
  const c = candidate({ kind: "orphan" });
  const base = { state: "OPEN", updatedAt: c.updatedAt, assignees: [VIEWER], labels: [LABELS.claimed.name], openPrs: [] };
  assert.equal(claimBlocker(base, c, VIEWER), undefined);
  assert.match(claimBlocker({ ...base, labels: [LABELS.claimed.name, LABELS.retry.name] }, c, VIEWER) ?? "", /already retried/);
  assert.match(claimBlocker({ ...base, assignees: [VIEWER, "bia"] }, c, VIEWER) ?? "", /orphan assigned/);
  assert.match(claimBlocker(base, candidate({ kind: "exhausted" }), VIEWER) ?? "", /blocked, not claimed/);
});

test("claimBlocker reads the legacy names as the current ones", () => {
  const c = candidate();
  const base = { state: "OPEN", updatedAt: c.updatedAt, assignees: [], labels: [], openPrs: [] };
  assert.match(claimBlocker({ ...base, labels: [LEGACY_LABELS.claimed] }, c, VIEWER) ?? "", /already claimed/);
  assert.match(claimBlocker({ ...base, labels: [LEGACY_LABELS.blocked] }, c, VIEWER) ?? "", /blocked/);
  const orphan = candidate({ kind: "orphan" });
  const mine = { ...base, assignees: [VIEWER], labels: [LEGACY_LABELS.claimed, LEGACY_LABELS.retry] };
  assert.match(claimBlocker(mine, orphan, VIEWER) ?? "", /already retried/);
});

test("preflight parsers read macOS output", () => {
  assert.equal(parsePower("Now drawing from 'AC Power'\n -InternalBattery-0"), "ac");
  assert.equal(parsePower("Now drawing from 'Battery Power'"), "battery");
  assert.equal(parsePower(""), "unknown");
  assert.equal(parseIdleMs('    | |   "HIDIdleTime" = 1200000000000\n'), 1_200_000);
  assert.equal(parseIdleMs("nothing"), undefined);
  assert.equal(parseFreeGb("Filesystem 1024-blocks Used Available Capacity\n/dev/disk3s5 970000000 500000000 209715200 70% /"), 200);
});

test("preflightChecks fails on battery, low disk, load or a user at the machine", () => {
  const limits = { minDiskGb: 20, maxLoad: 0.7, minIdleMs: 15 * 60_000, allowBattery: false, skipLoad: false };
  const failed = (checks: ReturnType<typeof preflightChecks>) => checks.filter((c) => !c.ok).map((c) => c.name);
  assert.deepEqual(failed(preflightChecks("ac", 100, 2, 10, 30 * 60_000, limits)), []);
  assert.deepEqual(failed(preflightChecks("battery", 10, 9, 10, 60_000, limits)), ["power", "disk", "load", "idle"]);
  assert.deepEqual(failed(preflightChecks("unknown", undefined, 0, 4, undefined, limits)), []);
  assert.deepEqual(failed(preflightChecks("battery", 100, 0, 4, undefined, { ...limits, allowBattery: true })), []);
  assert.deepEqual(failed(preflightChecks("ac", 100, 40, 4, undefined, { ...limits, skipLoad: true })), []);
});

test("parseArgs splits flags, switches and positionals", () => {
  const args = parseArgs(["collect", "/tmp/run", "--repo", "acme/app", "--query", "label:x", "--allow-battery"]);
  assert.equal(args.command, "collect");
  assert.deepEqual(args.positional, ["/tmp/run"]);
  assert.equal(args.flags.get("--query"), "label:x");
  assert.ok(args.switches.has("--allow-battery"));
  assert.throws(() => parseArgs(["plan", "/tmp", "--max"]), /--max expects a value/);
});
