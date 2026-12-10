import assert from "node:assert/strict";
import { test } from "node:test";
import { activityAt, applyStamp, formatLocal, parseDuration, parseNode, parseRef, parseStamp, render, searchQueries } from "./what-next.mts";

const NOW = new Date("2026-12-10T12:00:00Z");
const TWELVE_HOURS = 12 * 3_600_000;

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

test("applyStamp appends one block and replaces it on the next run, keeping the body", () => {
  const first = applyStamp("Body text\n\n- [ ] task\n", NOW, "2026-12-09T10:00:00Z", -180);
  assert.equal(first, [
    "Body text",
    "",
    "- [ ] task",
    "",
    "<!-- what-next at=2026-12-10T12:00:00.000Z activity=2026-12-09T10:00:00Z -->",
    "<sub>what-next · 2026-12-10 09:00 (UTC-03:00)</sub>",
    "<!-- what-next:end -->",
    "",
  ].join("\n"));
  const later = new Date("2026-12-11T12:00:00Z");
  const second = applyStamp(first, later, "2026-12-09T10:00:00Z", -180);
  assert.equal(second.match(/what-next:end/g)?.length, 1);
  assert.ok(second.startsWith("Body text\n\n- [ ] task\n\n<!-- what-next at=2026-12-11T12:00:00.000Z"));
  assert.deepEqual(parseStamp(second), { at: "2026-12-11T12:00:00.000Z", activity: "2026-12-09T10:00:00Z" });
  assert.ok(applyStamp("", NOW, "2026-12-09T10:00:00Z", 0).startsWith("<!-- what-next at="));
});

test("applyStamp keeps user text that quotes the marker or follows the block", () => {
  const quoted = "Format: `<!-- what-next at=... activity=... -->` / `<sub>` / `<!-- what-next:end -->` here.\n\nMore text.";
  assert.equal(parseStamp(quoted), undefined);
  const stamped = applyStamp(quoted, NOW, "2026-12-09T10:00:00Z", 0);
  assert.ok(stamped.startsWith(`${quoted}\n\n<!-- what-next at=`));

  const old = applyStamp("Para 1", NOW, "2026-12-09T10:00:00Z", 0);
  const edited = `${old}\nPara 2 added later`;
  assert.equal(parseStamp(edited), undefined);
  assert.ok(applyStamp(edited, NOW, "2026-12-09T10:00:00Z", 0).startsWith(`${edited}\n\n`));

  const crlf = old.replaceAll("\n", "\r\n");
  assert.equal(applyStamp(crlf, NOW, "2026-12-09T10:00:00Z", 0).match(/what-next:end/g)?.length, 1);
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
