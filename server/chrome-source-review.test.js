import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromeReviewItems, runChromeSourceReview } from "./chrome-source-review.js"
import { ingest, patchItem } from "./digest.js"
import { claimSource, finishSource } from "./source-sync.js"

const url = "https://work.slack.com/archives/C123/p123456"
const date = "2026-12-07T08:00:00+13:00"
const message = { url, author: "Fixture", body: "Could you check the copy?", date }
const proposed = { caseId: "", url, title: "Check the copy", disposition: "Must act", summary: "A direct request needs review.",
  reviewReplyId: "", messages: [message] }
const work = { source: "slack", outstanding: [], contextReviews: [] }

test("paired source reviews launch in the background without a tab group", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "coop-source-launch-"))
  const binary = join(directory, "fake-codex.mjs")
  const previousBinary = process.env.COOP_CODEX_BIN
  t.after(() => {
    rmSync(directory, { recursive: true, force: true })
    if (previousBinary === undefined) delete process.env.COOP_CODEX_BIN
    else process.env.COOP_CODEX_BIN = previousBinary
  })
  writeFileSync(binary, `#!/usr/bin/env node
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
const settings = process.argv.find((arg) => arg.startsWith("mcp_servers="))
const args = JSON.parse(settings.match(/args=(\\[[^\\]]*\\])/)[1])
const enabledTools = JSON.parse(settings.match(/enabled_tools=(\\[[^\\]]*\\])/)[1])
assert.ok(args.includes("--extension"))
assert.equal(args[args.indexOf("--profile-dir-name") + 1], "Profile 9")
assert.ok(args.includes("--background"))
assert.ok(args.includes("--no-tab-group"))
assert.equal(process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN, "fixture-token")
assert.deepEqual(enabledTools, ["browser_navigate", "browser_snapshot", "browser_wait_for"])
writeFileSync(process.argv[process.argv.indexOf("--output-last-message") + 1], JSON.stringify({ success: true, summary: "Checked Slack.", items: [] }))
console.log(JSON.stringify({ type: "item.completed", item: { type: "mcp_tool_call", server: "coop_chrome", tool: "browser_snapshot", status: "completed" } }))
`, { mode: 0o700 })
  process.env.COOP_CODEX_BIN = binary
  const report = await runChromeSourceReview({ ...work, inbox: { name: "Fixture" } },
    { directory: "Profile 9", token: "fixture-token" }, AbortSignal.timeout(5000))
  assert.deepEqual(report, { success: true, summary: "Checked Slack.", items: [] })
})

test("a paired source review uses stable linked evidence and reuses a previously ingested case", () => {
  const [prepared] = chromeReviewItems([proposed], work, [])
  const initial = ingest({ items: [], queue: [] }, [prepared])
  const [updated] = chromeReviewItems([{ ...proposed, title: "Suggested replacement" }], work, initial.items)
  assert.equal(updated.id, prepared.id)
  assert.equal(updated.title, proposed.title)
  assert.equal(updated.messages[0].id, prepared.messages[0].id)
  assert.throws(() => chromeReviewItems([{ ...proposed, caseId: "unknown" }], work, initial.items), /outside its source claim/)
  assert.throws(() => chromeReviewItems([{ ...proposed, url: "javascript:alert(1)" }], work, []), /needs a source link/)
})

test("the paired Slack sync records a Linear card link from a notification as the review target", () => {
  const issue = "https://linear.app/team/issue/ENG-123/fixture-change"
  const at = new Date(date).valueOf()
  const state = { items: [], queue: [], settings: { days: 1 }, scans: { requestedAt: date },
    sourceCoverage: { slack: { enabled: true } } }
  const claim = claimSource(state, at)
  const notice = { ...message, author: "Linear", linearAppNotification: true, linearIssueLinks: [issue] }
  const items = chromeReviewItems([{ ...proposed, messages: [notice] }], claim.work, [])
  const saved = finishSource(claim.state, { claimId: claim.work.claimId, success: true, summary: "Checked Slack.", items }, at + 1)
  const [item] = saved.items
  assert.equal(item.source, "slack")
  assert.equal(item.url, url)
  assert.equal(item.messages[0].body, notice.body)
  assert.equal(item.reviewSourceUrl, issue)
  assert.equal(saved.sourceReview.sources.slack.error, null)
})

test("a paired source review saves all reported cases and retains new evidence on closed cases", () => {
  const reports = Array.from({ length: 31 }, (_, index) => {
    const nextUrl = url + index
    return { ...proposed, url: nextUrl, messages: [{ ...message, url: nextUrl }] }
  })
  const prepared = chromeReviewItems(reports, work, [])
  assert.equal(prepared.length, 31)
  const initial = ingest({ items: [], queue: [] }, [prepared[0]])
  const closed = patchItem(initial.items[0], { done: true })
  const newMessage = { ...reports[0].messages[0], body: "The copy is ready." }
  const additional = chromeReviewItems([{ ...reports[0], messages: [newMessage] }], work, [closed])
  const saved = ingest({ ...initial, items: [closed] }, additional).items[0]
  assert.equal(saved.closedAt, closed.closedAt)
  assert.ok(saved.messages.some(({ body }) => body === newMessage.body))
  assert.throws(() => chromeReviewItems([{ ...proposed, messages: [{ ...message, url: "https://example.org/fixture" }] }], work, []),
    /outside the claimed app/)
})

test("a paired source review can answer a pending Linear reply on a Slack case", () => {
  const at = Date.parse(date)
  const [slack] = chromeReviewItems([proposed], work, [])
  const original = ingest({ items: [], queue: [] }, [slack]).items[0]
  const item = { ...original, replies: [{ id: "reply-1", body: "Check Linear.", reviewSource: "linear" }] }
  const state = { items: [item], queue: [], settings: { days: 1 }, scans: { requestedAt: date }, sourceCoverage: { linear: { enabled: true } } }
  const claim = claimSource(state, at)
  const issue = "https://linear.app/team/issue/ENG-123/fixture-change"
  const report = { ...proposed, caseId: item.id, url: issue, reviewReplyId: "reply-1", messages: [{ ...message, url: issue }] }
  const items = chromeReviewItems([report], claim.work, [item])
  const saved = finishSource(claim.state, { claimId: claim.work.claimId, success: true, summary: "Checked Linear.", items }, at + 1).items[0]
  assert.equal(saved.source, "slack")
  assert.equal(saved.url, url)
  assert.equal(saved.reviewedReplyId, "reply-1")
  assert.ok(saved.messages.some(({ source, url }) => source === "linear" && url === issue))
})
