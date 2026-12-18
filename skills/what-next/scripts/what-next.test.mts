import assert from "node:assert/strict";
import { test } from "node:test";
import { activityAt, applySnooze, formatLocal, holdOf, parseDuration, parseNode, parseRef, parseSnooze, parseStamp, render, searchQueries } from "./what-next.mts";

const NOW = new Date("2026-12-10T12:00:00Z");
const TWELVE_HOURS = 12 * 3_600_000;
const SNOOZE = { until: "2026-12-22", reason: "waits a week of field data" };

test("parseRef requires an explicit repository", () => {
  assert.deepEqual(parseRef("acme/app#12"), { owner: "acme", repo: "app", number: 12 });
  assert.deepEqual(parseRef("https://github.com/acme/app/pull/7/files"), { owner: "acme", repo: "app", number: 7 });
  assert.throws(() => parseRef("#12"), /owner\/repo#number/);
});

test("searchQueries leaves out authored items assigned only to someone else", () => {
  assert.deepEqual(searchQueries("dev", []), [
    "is:open archived:false author:dev no:assignee",
    "is:open archived:false assignee:dev",
  ]);
  assert.deepEqual(searchQueries("dev", ["acme", "beta"]), [
    "is:open archived:false author:dev no:assignee user:acme user:beta",
    "is:open archived:false assignee:dev user:acme user:beta",
  ]);
});

test("parseDuration reads minutes, hours and days", () => {
  assert.equal(parseDuration("30m"), 1_800_000);
  assert.equal(parseDuration("12h"), TWELVE_HOURS);
  assert.equal(parseDuration("2d"), 172_800_000);
  assert.throws(() => parseDuration("12"), /duration/);
});

test("applySnooze appends one block and replaces it on the next run, keeping the body", () => {
  const first = applySnooze("Body text\n\n- [ ] task\n", NOW, "2026-12-09T10:00:00Z", SNOOZE, -180);
  assert.equal(first, [
    "Body text",
    "",
    "- [ ] task",
    "",
    "<!-- what-next at=2026-12-10T12:00:00.000Z activity=2026-12-09T10:00:00Z until=2026-12-22 -->",
    "<sub>what-next · 2026-12-10 09:00 (UTC-03:00) · snoozed until 2026-12-22: waits a week of field data</sub>",
    "<!-- what-next:end -->",
    "",
  ].join("\n"));
  const later = new Date("2026-12-11T12:00:00Z");
  const second = applySnooze(first, later, "2026-12-09T10:00:00Z", { until: "2026-12-30", reason: "waits Ana" }, -180);
  assert.equal(second.match(/what-next:end/g)?.length, 1);
  assert.ok(second.startsWith("Body text\n\n- [ ] task\n\n<!-- what-next at=2026-12-11T12:00:00.000Z"));
  assert.deepEqual(parseStamp(second), { at: "2026-12-11T12:00:00.000Z", activity: "2026-12-09T10:00:00Z", until: "2026-12-30", reason: "waits Ana" });
  assert.ok(applySnooze("", NOW, "2026-12-09T10:00:00Z", SNOOZE, 0).startsWith("<!-- what-next at="));
});

test("parseStamp still reads the blocks written before snoozes existed", () => {
  const old = "Body\n\n<!-- what-next at=2026-12-10T12:00:00.000Z activity=2026-12-09T10:00:00Z -->\n<sub>what-next · 2026-12-10 09:00 (UTC-03:00)</sub>\n<!-- what-next:end -->\n";
  assert.deepEqual(parseStamp(old), { at: "2026-12-10T12:00:00.000Z", activity: "2026-12-09T10:00:00Z" });
});

test("applySnooze keeps user text that quotes the marker or follows the block", () => {
  const quoted = "Format: `<!-- what-next at=... activity=... -->` / `<sub>` / `<!-- what-next:end -->` here.\n\nMore text.";
  assert.equal(parseStamp(quoted), undefined);
  const snoozed = applySnooze(quoted, NOW, "2026-12-09T10:00:00Z", SNOOZE, 0);
  assert.ok(snoozed.startsWith(`${quoted}\n\n<!-- what-next at=`));

  const old = applySnooze("Para 1", NOW, "2026-12-09T10:00:00Z", SNOOZE, 0);
  const edited = `${old}\nPara 2 added later`;
  assert.equal(parseStamp(edited), undefined);
  assert.ok(applySnooze(edited, NOW, "2026-12-09T10:00:00Z", SNOOZE, 0).startsWith(`${edited}\n\n`));

  const crlf = old.replaceAll("\n", "\r\n");
  assert.equal(applySnooze(crlf, NOW, "2026-12-09T10:00:00Z", SNOOZE, 0).match(/what-next:end/g)?.length, 1);
});

test("parseSnooze takes a future date and a one-line reason", () => {
  assert.deepEqual(parseSnooze("2026-12-22", " waits <b>data</b>\nfrom prod ", NOW), { until: "2026-12-22", reason: "waits b data /b from prod" });
  assert.throws(() => parseSnooze("2026-12-10", "x", NOW), /after today/);
  assert.throws(() => parseSnooze("22/12", "x", NOW), /YYYY-MM-DD/);
  assert.throws(() => parseSnooze("2027-02-31", "x", NOW), /YYYY-MM-DD/);
  assert.throws(() => parseSnooze("2026-12-22", " \n ", NOW), /--reason/);
});

test("holdOf keeps a snoozed item off until its date or its own new activity", () => {
  const stamp = { at: "2026-12-09T12:00:00Z", activity: "2026-12-08T10:00:00Z", until: "2026-12-22", reason: "data" };
  const base = { kind: "Issue" as const, stamp, activity: stamp.activity, labels: [], autopilotRepo: false, closingPr: false, idleMs: 0, now: NOW };
  assert.deepEqual(holdOf(base), { kind: "snoozed", until: "2026-12-22", reason: "data" });
  assert.equal(holdOf({ ...base, now: new Date("2026-12-22T09:00:00Z") }), undefined);
  assert.equal(holdOf({ ...base, activity: "2026-12-10T08:00:00Z" }), undefined);
});

test("holdOf leaves to the autopilot only the issues its rounds can take", () => {
  const base = { kind: "Issue" as const, stamp: undefined, activity: "2026-12-09T10:00:00Z", labels: [], autopilotRepo: true, closingPr: false, idleMs: TWELVE_HOURS, now: NOW };
  assert.deepEqual(holdOf(base), { kind: "autopilot" });
  assert.equal(holdOf({ ...base, autopilotRepo: false }), undefined);
  assert.equal(holdOf({ ...base, kind: "PullRequest" }), undefined);
  assert.equal(holdOf({ ...base, labels: ["autopilot:bloqueada"] }), undefined);
  assert.equal(holdOf({ ...base, labels: ["autopilot:blocked"] }), undefined);
  assert.equal(holdOf({ ...base, closingPr: true }), undefined);
  assert.equal(holdOf({ ...base, idleMs: 8 * 86_400_000 }), undefined);
});

test("formatLocal handles positive offsets with minutes", () => {
  assert.equal(formatLocal(NOW, 330), "2026-12-10 17:30 (UTC+05:30)");
});

test("activityAt ignores the update made by the stamp itself", () => {
  const stamp = { at: "2026-12-10T08:00:00Z", activity: "2026-12-09T10:00:00Z" };
  assert.equal(activityAt("2026-12-10T08:00:03Z", stamp, []), "2026-12-09T10:00:00Z");
  assert.equal(activityAt("2026-12-10T08:00:03Z", stamp, ["2026-12-10T08:01:00Z"]), "2026-12-10T08:01:00Z");
  assert.equal(activityAt("2026-12-10T09:00:00Z", stamp, []), "2026-12-10T09:00:00Z");
  assert.equal(activityAt("2026-12-10T09:00:00Z", undefined, []), "2026-12-10T09:00:00Z");
});

test("parseNode marks an issue stale after the threshold and reads its closing PRs", () => {
  const item = parseNode({
    __typename: "Issue",
    number: 12,
    title: "Fix | checkout",
    url: "https://github.com/acme/app/issues/12",
    body: "- [x] a\n- [x] b",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-09T23:00:00Z",
    repository: { nameWithOwner: "acme/app" },
    author: { login: "dev" },
    assignees: { nodes: [{ login: "dev" }] },
    comments: { nodes: [] },
    closedByPullRequestsReferences: { nodes: [
      { number: 30, state: "MERGED", baseRefName: "main", repository: { nameWithOwner: "acme/app", defaultBranchRef: { name: "main" } } },
      { number: 31, state: "MERGED", baseRefName: "develop", repository: { nameWithOwner: "acme/api", defaultBranchRef: { name: "main" } } },
    ] },
  }, "dev", NOW, TWELVE_HOURS);
  assert.ok(item);
  assert.deepEqual(item.roles, ["author", "assignee"]);
  assert.equal(item.idleHours, 13);
  assert.equal(item.stale, true);
  assert.deepEqual(item.signals, ["checkboxes 2/2", "pr acme/app#30 merged", "pr acme/api#31 merged into develop"]);
  assert.deepEqual(item.keys, ["https://github.com/acme/app/issues/12", "acme/app#12", "#12"]);
  assert.match(render([item], "12h"), /Fix \\\| checkout/);
  assert.match(render([item], "12h", true), /Truncated/);
});

test("parseNode does not mark a held item stale and lists its labels", () => {
  const item = parseNode({
    __typename: "Issue",
    number: 13,
    title: "Next round",
    url: "https://github.com/acme/app/issues/13",
    body: "",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-08T12:00:00Z",
    repository: { nameWithOwner: "acme/app", autopilot: { name: "autopilot:assumida" } },
    author: { login: "dev" },
    assignees: { nodes: [{ login: "dev" }] },
    labels: { nodes: [{ name: "tipo:melhoria" }] },
    comments: { nodes: [] },
    closedByPullRequestsReferences: { nodes: [] },
  }, "dev", NOW, TWELVE_HOURS);
  assert.ok(item);
  assert.deepEqual(item.hold, { kind: "autopilot" });
  assert.equal(item.stale, false);
  assert.deepEqual(item.labels, ["tipo:melhoria"]);
  assert.match(render([item], "2d"), /\| autopilot round \| tipo:melhoria \|/);
});

test("parseNode reads PR state and keeps the head branch as a thread key", () => {
  const item = parseNode({
    __typename: "PullRequest",
    number: 30,
    title: "feat: checkout",
    url: "https://github.com/acme/app/pull/30",
    body: "",
    createdAt: "2026-12-10T00:00:00Z",
    updatedAt: "2026-12-10T11:00:00Z",
    isDraft: true,
    headRefName: "feat/checkout",
    reviewDecision: "CHANGES_REQUESTED",
    mergeable: "CONFLICTING",
    repository: { nameWithOwner: "acme/app" },
    author: { login: "dev" },
    assignees: { nodes: [] },
    comments: { nodes: [] },
    commits: { nodes: [{ commit: { committedDate: "2026-12-10T10:00:00Z", statusCheckRollup: { state: "FAILURE" } } }] },
    closingIssuesReferences: { nodes: [{ number: 12 }] },
  }, "dev", NOW, TWELVE_HOURS);
  assert.ok(item);
  assert.equal(item.stale, false);
  assert.deepEqual(item.roles, ["author"]);
  assert.deepEqual(item.signals, ["draft", "checks failure", "review changes_requested", "conflict", "closes #12"]);
  assert.equal(item.keys.at(-1), "feat/checkout");
  assert.equal(parseNode({ __typename: "Discussion" }, "dev", NOW, TWELVE_HOURS), undefined);
});
