import assert from "node:assert/strict"
import { test } from "node:test"
import { claimSource, expireSourceClaim, finishSource, retryFailedSources, sourceStatus } from "./source-sync.js"
import { claimBrowserTask, expireBrowserTasks, finishBrowserTask, pendingBrowserTask, queueBrowserTask } from "./browser-tasks.js"
import { recordReview } from "./digest.js"
import { fullReviewDay, reviewDays, scheduledReviewDue, validReviewWindow } from "../shared/review-schedule.js"

const startedAt = Date.parse("2026-12-05T12:00:00Z")
const sourceCoverage = { gmail: { enabled: true, advice: "Personal Chrome" }, outlook: { enabled: true, advice: "Work Chrome" } }
const state = (scan = {}) => ({ items: [], queue: [], settings: { days: 2 }, sourceCoverage,
  scans: { requestedAt: new Date(startedAt - 1000).toISOString(), ...scan } })

test("scheduled reviews use the computer's local weekday and half-hour window", () => {
  const scheduleWindows = reviewDays.map((_, day) => ({ enabled: day < 5, start: 540, end: 1080 }))
  const inbox = { ...state(), scans: {}, settings: { days: 2, minutes: 30, scheduleWindows } }
  const due = (day, hour, minute, current = inbox) =>
    scheduledReviewDue(current, "2026-12-01T00:00:00Z", new Date(2026, 11, day, hour, minute).valueOf())
  assert.equal(due(7, 8, 59), false)
  assert.equal(due(7, 9, 0), true)
  assert.equal(due(7, 17, 59), true)
  assert.equal(due(7, 18, 0), false)
  assert.equal(due(12, 10, 0), false)
  assert.equal(due(7, 10, 0, { ...inbox, settings: { ...inbox.settings, scheduleEnabled: false } }), false)
  assert.equal(due(12, 23, 59, { ...inbox, settings: { days: 2, minutes: 30 } }), true)
  assert.equal(validReviewWindow(fullReviewDay), true)
  assert.equal(validReviewWindow({ enabled: true, start: 540, end: 1081 }), false)
  assert.equal(validReviewWindow({ enabled: true, start: 540, end: 540 }), false)
})

test("an automatic request waits after closing time, while ongoing and manual reviews can continue", () => {
  const beforeClose = new Date(2026, 11, 7, 17, 59).valueOf()
  const afterClose = beforeClose + 60_000
  const requestedAt = new Date(beforeClose - 60_000).toISOString()
  const pending = { ...state(), scans: { requestedAt, history: [{ type: "scheduled", at: requestedAt }] },
    settings: { days: 2, minutes: 30, scheduleWindows: reviewDays.map(() => ({ enabled: true, start: 540, end: 1080 })) } }
  assert.equal(claimSource(pending, afterClose), null)
  assert.equal(claimSource(pending, afterClose, "outlook").work.source, "outlook")
  const claim = claimSource(pending, beforeClose)
  const result = finishSource(claim.state, { claimId: claim.work.claimId, success: true, summary: "Checked before close." }, afterClose)
  assert.equal(claimSource(result, afterClose), null)
  const manual = recordReview(result.scans, "requested")
  assert.equal(manual.requestedAt, requestedAt)
  assert.equal(claimSource({ ...result, scans: manual }, afterClose).work.source, "outlook")
})

test("source claims use saved advice and report each source before completing the inbox review", () => {
  const pending = state()
  const gmail = claimSource(pending, startedAt)
  assert.equal(gmail.work.source, "gmail")
  assert.equal(gmail.work.advice, "Personal Chrome")
  assert.equal(gmail.work.since, "2026-12-03T11:59:59.000Z")
  assert.equal(claimSource(gmail.state, startedAt), null)
  assert.equal(sourceStatus(gmail.state, false, startedAt).sources[0].running, true)
  assert.equal(JSON.stringify(sourceStatus(gmail.state, false, startedAt)).includes(gmail.work.claimId), false)
  assert.throws(() => finishSource(gmail.state, { claimId: gmail.work.claimId, success: true, summary: "Wrong mailbox",
    items: [{ source: "outlook" }] }, startedAt + 10), /claimed source/)

  const reviewed = finishSource(gmail.state, { claimId: gmail.work.claimId, success: true, summary: "No new Gmail conversations." }, startedAt + 1000)
  assert.equal(reviewed.scans.requestedAt, pending.scans.requestedAt)
  assert.equal(sourceStatus(reviewed, false, startedAt + 1000).sources[0].lastSyncedAt, "2026-12-05T12:00:01.000Z")
  const outlook = claimSource(reviewed, startedAt + 1000)
  assert.equal(outlook.work.source, "outlook")
  assert.throws(() => finishSource(outlook.state, { claimId: gmail.work.claimId }, startedAt + 2000), /no longer active/)
  const failed = finishSource(outlook.state, { claimId: outlook.work.claimId, success: false, summary: "Outlook sign-in expired." }, startedAt + 2000)
  assert.equal(failed.scans.success, false)
  assert.equal(failed.scans.requestedAt, null)
  const sync = sourceStatus(failed, false, startedAt + 2000)
  assert.equal(sync.sources[0].lastSyncedAt, "2026-12-05T12:00:01.000Z")
  assert.equal(sync.sources[1].lastSyncedAt, undefined)
  assert.equal(sync.sources[1].error, "Outlook sign-in expired.")
  assert.deepEqual(sync.events.map(({ type }) => type), ["started", "finished", "started", "failed"])
})

test("a selected source sync leaves the other queued sources waiting", () => {
  const initial = state()
  const outlook = claimSource(initial, startedAt, "outlook")
  assert.equal(outlook.work.source, "outlook")
  const result = finishSource(outlook.state, { claimId: outlook.work.claimId, success: true, summary: "Outlook checked." }, startedAt + 1)
  assert.equal(result.scans.requestedAt, initial.scans.requestedAt)
  assert.equal(claimSource(result, startedAt + 2, "outlook"), null)
  assert.equal(claimSource(result, startedAt + 2).work.source, "gmail")
  assert.equal(sourceStatus(result, false, startedAt + 2).sources.find(entry => entry.id === "gmail").waiting, true)
})

test("expired and paused claims can be retried without changing the sync checkpoint", () => {
  const initial = state({ requestedSource: "outlook" })
  const claim = claimSource(initial, startedAt)
  const future = Date.parse(claim.work.expiresAt)
  assert.equal(expireSourceClaim(claim.state, future - 1), claim.state)
  const expired = expireSourceClaim(claim.state, future)
  assert.equal(sourceStatus(expired, false, future).sources[1].waiting, true)
  const resumed = claimSource(expired, future)
  assert.notEqual(resumed.work.claimId, claim.work.claimId)
  assert.equal(resumed.work.since, claim.work.since)
  const paused = expireSourceClaim(resumed.state, future + 1, true)
  assert.equal(paused.scans.requestedAt, initial.scans.requestedAt)
  assert.equal(sourceStatus(paused, true, future + 1).sources[1].running, false)
  assert.throws(() => finishSource(paused, { claimId: resumed.work.claimId }, future + 2), /no longer active/)
  assert.equal(claimSource(paused, future + 3).work.source, "outlook")
})

test("the same inbox Chrome guidance accompanies source reviews and read-only investigations", () => {
  const at = new Date(startedAt).toISOString()
  const browserAccess = { profile: "Work profile", guidance: "Use the signed-in account with access to the requested service." }
  const action = queueBrowserTask({ id: "task", itemId: "item", kind: "task", title: "Inspect error reports",
    body: "Read the console and report what you find." }, at)
  const pending = { ...state(), browserAccess, items: [{ id: "item" }], queue: [action] }
  const scan = claimSource(pending, startedAt)
  assert.deepEqual(scan.work.browserAccess, browserAccess)
  const investigation = claimBrowserTask(pending, pendingBrowserTask(pending), startedAt)
  assert.deepEqual(investigation.work.browserAccess, browserAccess)
  assert.equal(investigation.work.advice, undefined)
  assert.equal(pendingBrowserTask(investigation.state), undefined)

  const report = { actionId: action.id, claimId: investigation.work.claimId, result: "Checked the console.",
    findings: [{ text: "The report contains three events.", url: "https://console.firebase.google.com/project/test/report" }] }
  assert.throws(() => finishBrowserTask(pending, report, startedAt + 1000), /no longer active/)
  const recorded = finishBrowserTask(investigation.state, report, startedAt + 1000)
  assert.equal(recorded.queue[0].status, "needs-review")
  assert.equal(recorded.queue[0].result, report.result)
  assert.equal(recorded.items[0].findings[0].url, report.findings[0].url)
  assert.equal(recorded.scans, pending.scans)
  const expired = expireBrowserTasks(investigation.state, false, Date.parse(investigation.work.expiresAt))
  assert.throws(() => finishBrowserTask(expired, report), /no longer active/)
  assert.match(expired.queue[0].result, /stopped before/)
})


test("paired Chrome retries the failed source without discarding a healthy review", () => {
  const initial = state()
  const first = claimSource(initial, startedAt)
  assert.equal(retryFailedSources(first.state), first.state)
  const failure = finishSource(first.state, { claimId: first.work.claimId, success: false, summary: "Worker lost access." }, startedAt + 1)
  const retry = retryFailedSources(failure)
  assert.equal(retry.scans.requestedAt, initial.scans.requestedAt)
  assert.equal(claimSource(retry, startedAt + 2).work.source, "gmail")
  const outlook = claimSource(failure, startedAt + 2)
  const finished = finishSource(outlook.state, { claimId: outlook.work.claimId, success: true, summary: "Source checked." }, startedAt + 3)
  assert.equal(finished.scans.requestedAt, null)
  assert.equal(retryFailedSources(finished), finished)
  assert.ok(sourceStatus(finished, false, startedAt + 3).sources.find((entry) => entry.id === "outlook").lastSyncedAt)
})
