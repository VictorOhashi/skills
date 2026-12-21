import assert from "node:assert/strict";
import { test } from "node:test";
import { filterLabels, missingLabels, refsOf, searchQueries } from "./github-source.mts";

const NONE = '-label:"autopilot:assumida" -label:"autopilot:retomando" -label:"autopilot:bloqueada"';
const NOT_BLOCKED = '-label:"autopilot:bloqueada"';

test("open mode lists the issues nobody holds and the run's own orphans", () => {
  const [orphans, fresh, ...rest] = searchQueries("acme/app", "is:issue is:open label:melhoria no:assignee -label:issue-fixer:pedido", "me", "open");
  assert.equal(orphans, `repo:acme/app is:issue is:open label:melhoria -label:issue-fixer:pedido assignee:me label:"autopilot:assumida" ${NOT_BLOCKED}`);
  assert.equal(fresh, `repo:acme/app is:issue is:open label:melhoria -label:issue-fixer:pedido no:assignee ${NONE}`);
  assert.deepEqual(rest, []);
  assert.ok(searchQueries("acme/app", "-author:app/dependabot", "me", "open").every((q) => q.includes("-author:app/dependabot")));
});

test("--no-orphans keeps only the issues nobody holds", () => {
  assert.deepEqual(searchQueries("acme/app", "label:design:handoff", "me", "fresh"), [`repo:acme/app is:issue is:open label:design:handoff no:assignee ${NONE}`]);
});

test("--assigned adds the viewer's issues the run never took", () => {
  const viewers = `repo:acme/app is:issue is:open label:design:handoff assignee:me ${NONE}`;
  assert.deepEqual(searchQueries("acme/app", "label:design:handoff", "me", "fresh", true), [`repo:acme/app is:issue is:open label:design:handoff no:assignee ${NONE}`, viewers]);
  assert.equal(searchQueries("acme/app", "label:design:handoff", "me", "open", true).at(-1), viewers);
});

test("mine mode lists the viewer's issues and the unassigned ones the viewer wrote", () => {
  const [assigned, authored] = searchQueries("acme/app", "-label:design:handoff author:bia", "me", "mine");
  assert.equal(assigned, `repo:acme/app is:issue is:open -label:design:handoff assignee:me ${NOT_BLOCKED}`);
  assert.equal(authored, `repo:acme/app is:issue is:open -label:design:handoff author:me no:assignee ${NONE}`);
});

test("searchQueries cannot widen the list to another repo, owner or to PRs", () => {
  for (const q of searchQueries("acme/app", "repo:evil/other org:evil user:evil owner:evil is:pr assignee:someone", "me", "open")) {
    for (const term of ["evil", "is:pr", "assignee:someone"]) assert.ok(!q.includes(term), term);
  }
  assert.throws(() => searchQueries("acme/app", "label:a OR label:b", "me", "open"), /plain filter/);
  assert.throws(() => searchQueries("acme/app", "(label:a)", "me", "mine"), /plain filter/);
});

test("refsOf keeps open issues of the repository once, in search order", () => {
  const issue = (number: number, repo = "acme/app", state = "OPEN") => ({ number, state, repository: { nameWithOwner: repo } });
  assert.deepEqual(refsOf([issue(3), issue(1), issue(3), issue(2, "evil/other"), issue(4, "acme/app", "CLOSED"), {}], "acme/app", "me"), ["acme/app#3", "acme/app#1"]);
});

test("refsOf drops an issue someone else holds, even together with the viewer", () => {
  const held = (number: number, ...logins: string[]) => ({ number, state: "OPEN", repository: { nameWithOwner: "acme/app" }, assignees: { nodes: logins.map((login) => ({ login })) } });
  assert.deepEqual(refsOf([held(1, "me"), held(2, "me", "bia"), held(3, "bia"), held(4)], "acme/app", "me"), ["acme/app#1", "acme/app#4"]);
});

test("missingLabels names the filter labels the repository lacks, required or excluded", () => {
  assert.deepEqual(filterLabels('label:design:handoff -label:auto-fix label:a,"b" -author:x LABEL:a'), ["design:handoff", "auto-fix", "a", "b"]);
  assert.deepEqual(filterLabels('-label:"good first issue" label:x'), ["good first issue", "x"]);
  assert.throws(() => filterLabels('label:"design handoff'), /not a label list/);
  const repo = ["design:handoff", "A", "issue-fixer:pedido"];
  assert.deepEqual(missingLabels("label:design-handoff -label:auto-fix", repo), ["design-handoff", "auto-fix"]);
  assert.deepEqual(missingLabels('label:design:handoff -label:issue-fixer:pedido label:a', repo), []);
  assert.deepEqual(missingLabels("-author:app/dependabot", repo), []);
});
