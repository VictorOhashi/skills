import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BLOCK_MARKER,
  LABELS,
  LEGACY_LABELS,
  blockBody,
  blocker,
  parseArgs,
  parseFreeGb,
  parseIdleMs,
  parseIssue,
  parseList,
  parsePower,
  plan,
  preflightChecks,
  renderQueue,
  priorityRank,
  reserveBlocker,
  toAsk,
  unreadable,
  validateCard,
  type Candidate,
  type Card,
} from "./issue-autopilot.mts";

const VIEWER = "me";
const SCOPE = { repo: "acme/app", viewer: VIEWER, trust: new Set<string>(), picked: false };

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
  return { ...parseIssue(node(), SCOPE), ...overrides };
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
    question: null,
    suspicious: [],
    ...overrides,
  };
}

test("the run writes only the autopilot:* names", () => {
  assert.deepEqual(Object.values(LABELS).map((l) => [l.name, l.color]), [
    ["autopilot:assumida", "d93f0b"],
    ["autopilot:retomando", "d93f0b"],
    ["autopilot:bloqueada", "d93f0b"],
  ]);
  for (const l of Object.values(LABELS)) assert.match(l.description, /^Origem: skill issue-autopilot\. /);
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
  }), SCOPE);
  assert.equal(c.priority, "High");
  assert.equal(c.priorityRank, 1);
  assert.equal(c.trusted, true);
  assert.equal(c.skip, undefined);
  assert.deepEqual(c.untrustedCommenters, ["stranger", "ci-bot"]);
});

test("parseIssue skips issues from authors outside the org unless trusted by login or picked by the user", () => {
  const outside = node({ authorAssociation: "NONE", author: { __typename: "User", login: "intake" } });
  assert.match(parseIssue(outside, SCOPE).skip ?? "", /intake is not a member/);
  assert.equal(parseIssue(outside, { ...SCOPE, trust: new Set(["intake"]) }).skip, undefined);
  const bot = node({ author: { __typename: "Bot", login: "fixer" } });
  assert.match(parseIssue(bot, SCOPE).skip ?? "", /fixer/);
  const picked = parseIssue(node({ ...outside, comments: { nodes: [{ authorAssociation: "NONE", author: { __typename: "User", login: "stranger" } }] } }), { ...SCOPE, picked: true });
  assert.equal(picked.skip, undefined);
  assert.deepEqual(picked.untrustedCommenters, ["stranger"]);
});

test("parseIssue skips issues that an open PR already closes", () => {
  const c = parseIssue(node({ closedByPullRequestsReferences: { nodes: [{ url: "https://github.com/acme/app/pull/9", state: "OPEN" }, { url: "x", state: "MERGED" }] } }), SCOPE);
  assert.match(c?.skip ?? "", /pull\/9/);
});

test("parseIssue skips issues from another repository, closed or held by someone else", () => {
  assert.match(parseIssue(node({ repository: { nameWithOwner: "evil/other" } }), SCOPE).skip ?? "", /outside acme\/app/);
  assert.match(parseIssue(node({ state: "CLOSED" }), SCOPE).skip ?? "", /not open/);
  assert.match(parseIssue(node({ assignees: { nodes: [{ login: "bia" }] } }), SCOPE).skip ?? "", /assigned to bia/);
  assert.equal(parseIssue(node({ repository: { nameWithOwner: "Acme/App" } }), SCOPE).skip, undefined);
});

test("parseIssue takes an issue already assigned to the viewer as new work", () => {
  const c = parseIssue(node({ assignees: { nodes: [{ login: VIEWER }] } }), SCOPE);
  assert.equal(c.kind, "new");
  assert.equal(c.skip, undefined);
});

test("parseIssue compares trusted logins without case", () => {
  const outside = node({ authorAssociation: "NONE", author: { __typename: "User", login: "Intake" } });
  assert.equal(parseIssue(outside, { ...SCOPE, trust: new Set(["intake"]) }).skip, undefined);
});

test("parseIssue reads the run's labels: held once is an orphan, retried is exhausted", () => {
  const mine = { assignees: { nodes: [{ login: VIEWER }] } };
  assert.equal(parseIssue(node({ ...mine, labels: { nodes: [{ name: LABELS.claimed.name }] } }), SCOPE).kind, "orphan");
  const c = parseIssue(node({ ...mine, labels: { nodes: [{ name: LABELS.claimed.name }, { name: LABELS.retry.name }] } }), SCOPE);
  assert.equal(c.kind, "exhausted");
  assert.equal(c.skip, undefined);
  assert.match(parseIssue(node({ ...mine, labels: { nodes: [{ name: LABELS.blocked.name }] } }), SCOPE).skip ?? "", /blocked/);
});

test("parseIssue reads the legacy retry name", () => {
  const labels = { nodes: [{ name: LEGACY_LABELS.claimed }, { name: LEGACY_LABELS.retry }] };
  const c = parseIssue(node({ labels, assignees: { nodes: [{ login: VIEWER }] } }), SCOPE);
  assert.equal(c.kind, "exhausted");
});

test("validateCard accepts a complete card and rejects bad fields", () => {
  assert.deepEqual(validateCard(card(), 7), card());
  assert.throws(() => validateCard(card({ acceptance: [] }), 7), /acceptance/);
  assert.throws(() => validateCard({ ...card(), effort: "XL" }, 7), /effort/);
  assert.throws(() => validateCard(card(), 8), /number/);
  assert.throws(() => validateCard({ ...card(), fit: "yes" }, 7), /fit/);
  assert.equal(validateCard({ ...card(), question: undefined }, 7).question, null);
  assert.equal(validateCard(card({ question: "Front or API?" }), 7).question, null);
  assert.equal(validateCard(card({ fit: false, question: "  " }), 7).question, null);
});

test("plan asks on the issue only for unfit issues whose card has a question", () => {
  const items = [1, 2, 3].map((n) => candidate({ ref: `acme/app#${n}`, number: n }));
  const cards = new Map<number, Card | Error>([
    [1, card({ number: 1, fit: false, fitReason: "product decision", question: "Hide recent searches? Recommended: yes" })],
    [2, card({ number: 2, fit: false, fitReason: "needs production access" })],
    [3, card({ number: 3, effort: "L", fit: false, fitReason: "x", question: "q" })],
  ]);
  const { left } = plan(items, cards, 5, "M");
  assert.deepEqual(toAsk(left).map((p) => p.candidate.number), [1, 3]);
  assert.match(renderQueue([], left), /## Ask on the issue[\s\S]*Hide recent searches\? Recommended: yes/);
  assert.deepEqual(toAsk(plan([candidate({ number: 9, skip: "assigned to bia" })], new Map([[9, card({ number: 9, fit: false, question: "q" })]]), 5, "M").left), []);
});

test("blockBody tells the user how to unblock the issue from the issue itself", () => {
  const body = blockBody("Who maps the seat class? Recommended: the front end.");
  assert.ok(body.startsWith(BLOCK_MARKER));
  assert.match(body, /Recommended: the front end/);
  assert.match(body, /remova a label `autopilot:bloqueada`.*sem responder aceita a recomendacao/);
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

test("reserveBlocker refuses a changed, taken or already claimed issue", () => {
  const c = candidate();
  const base = { state: "OPEN", updatedAt: c.updatedAt, assignees: [], labels: [], openPrs: [] };
  assert.equal(reserveBlocker(base, c, VIEWER), undefined);
  assert.equal(reserveBlocker({ ...base, assignees: [VIEWER] }, c, VIEWER), undefined);
  assert.match(reserveBlocker({ ...base, updatedAt: "2026-12-03T00:00:00Z" }, c, VIEWER) ?? "", /changed after triage/);
  assert.match(reserveBlocker({ ...base, assignees: ["bia"] }, c, VIEWER) ?? "", /assigned to bia/);
  assert.match(reserveBlocker({ ...base, labels: [LABELS.claimed.name] }, c, VIEWER) ?? "", /already claimed/);
  assert.match(reserveBlocker({ ...base, state: "CLOSED" }, c, VIEWER) ?? "", /not open/);
  assert.match(reserveBlocker({ ...base, openPrs: ["u"] }, c, VIEWER) ?? "", /open PR/);
  assert.match(reserveBlocker(base, candidate({ skip: "outside acme/app" }), VIEWER) ?? "", /left out by inspect: outside/);
});

test("reserveBlocker lets an orphan be retried once", () => {
  const c = candidate({ kind: "orphan" });
  const base = { state: "OPEN", updatedAt: c.updatedAt, assignees: [VIEWER], labels: [LABELS.claimed.name], openPrs: [] };
  assert.equal(reserveBlocker(base, c, VIEWER), undefined);
  assert.match(reserveBlocker({ ...base, labels: [LABELS.claimed.name, LABELS.retry.name] }, c, VIEWER) ?? "", /exhausted/);
  assert.match(reserveBlocker({ ...base, assignees: [VIEWER, "bia"] }, c, VIEWER) ?? "", /assigned to bia/);
});

test("blocker reads the legacy names as the current ones", () => {
  const base = { state: "OPEN", updatedAt: "", assignees: [], labels: [], openPrs: [] };
  assert.match(blocker({ ...base, labels: [LEGACY_LABELS.claimed] }, VIEWER) ?? "", /already claimed/);
  assert.match(blocker({ ...base, labels: [LEGACY_LABELS.blocked] }, VIEWER) ?? "", /blocked/);
  const orphan = candidate({ kind: "orphan" });
  const mine = { ...base, updatedAt: orphan.updatedAt, assignees: [VIEWER], labels: [LEGACY_LABELS.claimed, LEGACY_LABELS.retry] };
  assert.match(reserveBlocker(mine, orphan, VIEWER) ?? "", /exhausted/);
});

test("unreadable keeps a list entry out of triage with the last line of the error", () => {
  const c = unreadable({ owner: "acme", repo: "app", number: 1 }, new Error("Command failed: gh api\ngh: Could not resolve to an Issue"));
  assert.equal(c.ref, "acme/app#1");
  assert.equal(c.skip, "not readable: gh: Could not resolve to an Issue");
});

test("parseList reads references and URLs, skips comments and duplicates", () => {
  const refs = parseList("# picked by the user\nacme/app#7\n\nhttps://github.com/acme/app/issues/9\nAcme/App#7\nhttps://github.com/acme/app/pull/11\n");
  assert.deepEqual(refs.map((r) => r.number), [7, 9, 11]);
  assert.throws(() => parseList("acme/app 7"), /Expected owner\/repo#number/);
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
  const args = parseArgs(["inspect", "/tmp/run", "--repo", "acme/app", "--list", "/tmp/list.txt", "--picked"]);
  assert.equal(args.command, "inspect");
  assert.deepEqual(args.positional, ["/tmp/run"]);
  assert.equal(args.flags.get("--list"), "/tmp/list.txt");
  assert.ok(args.switches.has("--picked"));
  assert.throws(() => parseArgs(["plan", "/tmp", "--max"]), /--max expects a value/);
});
