import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { delegateAction, delegationPrompt, loadProjects } from "./delegation.js"
import { delegationReviewReason } from "../shared/item-actions.js"

test("project discovery keeps configured aliases and only includes real local checkouts", () => {
  const scratch = mkdtempSync(join(tmpdir(), "coop-projects-"))
  try {
    const root = join(scratch, "repositories")
    const checkout = join(scratch, "dashboard")
    const sample = join(root, "sample-app")
    mkdirSync(root)
    for (const path of [checkout, sample, join(scratch, "other")]) execFileSync("git", ["init", "-q", path])
    mkdirSync(join(root, "notes"))
    symlinkSync(join(scratch, "other"), join(root, "linked"))
    writeFileSync(join(scratch, "projects.json"), JSON.stringify({ fixture: { name: "Sample App", path: sample } }))

    const initial = loadProjects(scratch, checkout, root)
    assert.deepEqual([...initial.keys()].sort(), ["dashboard", "fixture"])
    assert.equal(initial.get("fixture").path, realpathSync(sample))
    assert.equal(initial.get("fixture").checkoutName, "sample-app")
    assert.equal(initial.get("dashboard").path, realpathSync(checkout))

    execFileSync("git", ["init", "-q", join(root, "new-project")])
    assert.ok(loadProjects(scratch, checkout, root).has("new-project"))
    assert.ok(!loadProjects(scratch, checkout, "").has("new-project"))
  } finally { rmSync(scratch, { recursive: true, force: true }) }
})

test("project discovery searches one level of grouping folders after direct checkouts", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "coop-grouped-projects-"))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const root = join(scratch, "repositories")
  const group = join(root, "j20-host")
  const nested = join(group, "j20-host")
  const direct = join(root, "shared")
  const outside = join(scratch, "outside")
  for (const path of [nested, direct, outside, join(group, "shared"), join(group, ".hidden"),
    join(group, "extra", "too-deep"), join(direct, "submodule")]) {
    execFileSync("git", ["init", "-q", path])
  }
  symlinkSync(outside, join(group, "linked"))

  const projects = loadProjects(scratch, null, root)
  assert.deepEqual([...projects.keys()].sort(), ["j20-host", "shared"])
  assert.equal(projects.get("j20-host").path, realpathSync(nested))
  assert.equal(projects.get("shared").path, realpathSync(direct))
})

test("routing includes checkouts named in the task or item folder without sharing local paths", () => {
  const projects = new Map([
    ["dashboard", { id: "dashboard", name: "Dashboard", path: "/local/dashboard" }],
    ["sample-app", { id: "sample-app", name: "Sample App", path: "/local/sample-app" }],
    ["private-project", { id: "private-project", name: "Private Project", path: "/local/private-project" }],
  ])
  const { prompt, candidates } = delegationPrompt({ title: "Fix the export bug", body: "Use sample-app as a test case." }, { folder: "Development / Dashboard" }, projects)

  assert.deepEqual(candidates.map(({ id }) => id), ["dashboard", "sample-app"])
  assert.match(prompt, /Development \/ Dashboard/)
  assert.doesNotMatch(prompt, /Private Project|\/local\//)
  const named = delegationPrompt({ title: "Fix a bug", body: "Use sample-appish output as a reference." }, { request: "Implement this in Sample App." }, projects)
  assert.deepEqual(named.candidates.map(({ id }) => id), ["sample-app"])
})

test("read-only account investigations use Chrome when the inbox has a configured worker", () => {
  const action = { title: "Read the Crashlytics report", body: "Inspect the report in the signed-in console." }
  assert.match(delegationPrompt(action, { browserAvailable: true }, new Map()).prompt, /Crashlytics report, choose browser/)
  assert.doesNotMatch(delegationPrompt(action, { browserAvailable: false }, new Map()).prompt, /choose browser/)
})

test("a scratch Codex run can deliver files without starting another agent", async (t) => {
  const data = realpathSync(mkdtempSync(join(tmpdir(), "coop-deliverables-test-")))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const executable = join(data, "fake-codex.mjs")
  const outside = join(data, "outside.txt")
  const oldBinary = process.env.COOP_CODEX_BIN
  t.after(() => {
    if (oldBinary === undefined) delete process.env.COOP_CODEX_BIN
    else process.env.COOP_CODEX_BIN = oldBinary
  })
  process.env.COOP_CODEX_BIN = executable
  writeFileSync(outside, "Outside the scratch workspace.")
  const finding = { text: "The reference gives the supported canvas size.", url: "https://example.com/canvas" }
  const report = `Study complete.\n\n## Sourced findings\n- ${finding.text} [Source](${finding.url})\n\nReview needed: Check the canvas.`
  writeFileSync(executable, `#!/usr/bin/env node
import { readFileSync, writeFileSync, symlinkSync, linkSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
const threadId = "thr_coop_fixture"
const send = (value) => console.log(JSON.stringify(value))
if (process.argv.includes("exec")) {
  readFileSync(0)
  const output = process.argv[process.argv.indexOf("--output-last-message") + 1]
  writeFileSync(output, JSON.stringify({ route: "subagent", projectId: "", note: "" }))
  send({ type: "thread.started", thread_id: threadId })
} else {
  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line)
    if (method === "initialize") send({ id, result: {} })
    if (method === "thread/start") send({ id, result: { thread: { id: threadId, cwd: params.cwd } } })
    if (method !== "turn/start") return
    const output = join(params.cwd, "deliverables")
    if (!params.input[0].text.includes(output)) process.exit(1)
    writeFileSync(join(output, "study.zip"), "PK test archive")
    symlinkSync(${JSON.stringify(outside)}, join(output, "linked.txt"))
    linkSync(${JSON.stringify(outside)}, join(output, "hard-linked.txt"))
    send({ id, result: { turn: { id: "turn-fixture" } } })
    send({ method: "item/completed", params: { threadId, item: { type: "agentMessage", text: ${JSON.stringify(report)} } } })
    send({ method: "turn/completed", params: { threadId, turn: { status: "completed", durationMs: 25 } } })
  })
}
`, { mode: 0o700 })
  let action = { id: "fixture", kind: "task", title: "Design study", body: "Return the canvas.", status: "claimed", delegation: { events: [] } }
  let findings
  await delegateAction({ action, provider: "chatgpt", projects: new Map(), codexReady: () => true, signal: AbortSignal.timeout(5000),
    attachmentDirectory: data, update: (change, evidence) => { action = change(action); findings = evidence } })

  assert.equal(action.status, "needs-review")
  assert.deepEqual(findings, [finding])
  assert.equal(action.delegation.events.findLast(({ type }) => type === "message").text, report)
  assert.equal(delegationReviewReason(action), "Check the canvas.")
  assert.deepEqual(action.delegation.artifacts.map(({ name }) => name), ["study.zip"])
  assert.equal(readFileSync(join(data, "attachments", action.delegation.artifacts[0].id), "utf8"), "PK test archive")
  assert.match(action.delegation.artifactNote, /Some output files could not be attached/)
})

test("older scratch runs explain their output review and temporary file links", () => {
  const action = { result: "Codex did not confirm a subagent handoff.", delegation: { route: "subagent", events: [
    { type: "message", text: "[Download](/tmp/coop-subagent-deleted/canvas.zip)\n\nReview needed: Compare the canvas with the homepage." },
  ] } }
  assert.match(delegationReviewReason(action), /temporary file links/)
  assert.match(delegationReviewReason(action), /Compare the canvas with the homepage/)
})
