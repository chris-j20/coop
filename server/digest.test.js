import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { actionIsReady, addActionNextSteps, addContextReply, addManual, dismissProcessed, enrichManual, enrichmentWork, expireSchedules, finishAction, finishManually, ingest, makeAction, patchItem } from "./digest.js"
import { isCurrentAction, pendingContextReply, pendingRecommendations } from "../shared/item-actions.js"
import { conversationEntries } from "../shared/conversation.js"
import { nextFollowUp } from "../shared/follow-ups.js"
import { openStore } from "./store.js"
import { openInboxes } from "./inboxes.js"

const empty = { items: [], queue: [] }
const first = {
  id: "gmail:thread1", source: "gmail", title: "Book a visit", disposition: "Must act",
  messages: [{ id: "gmail:message1", body: "Can you book Thursday?", author: "Riley", date: "2026-05-01T01:00:00Z" }],
  draft: "Thursday works.", recipient: "Riley",
}

test("repeated agent submissions reuse one case and preserve private overrides", () => {
  const initial = ingest(empty, [first])
  assert.equal(ingest(initial, [first]).updated, 0)
  const item = patchItem(initial.items[0], { priority: "urgent", theme: "Personal" })
  const refreshed = ingest({ ...initial, items: [item] }, [{ ...first, summary: "New summary" }])
  assert.equal(refreshed.items.length, 1)
  assert.deepEqual(refreshed.items[0].overrides, { priority: "urgent", theme: "Personal" })
})

test("a reopened item requires new source activity and can cancel a stale approval", () => {
  const initial = ingest(empty, [first])
  const approved = makeAction(initial.items[0], { kind: "reply", body: "Thursday is fine.", basis: initial.items[0].basis })
  const closed = ingest({ ...initial, queue: [approved] }, [{
    ...first,
    messages: [{ id: "gmail:confirmed", body: "Your booking is confirmed.", author: "Riley", date: "2026-05-02T01:00:00Z" }],
    resolution: { messageId: "gmail:confirmed", quote: "Your booking is confirmed." },
  }])
  assert.equal(closed.items[0].closedBy, "source")
  assert.equal(closed.queue[0].status, "cancelled")
  assert.ok(ingest(closed, [{ ...first, reopen: true }]).items[0].closedAt)
  const reopened = ingest(closed, [{
    ...first,
    messages: [{ id: "gmail:new-request", body: "Could we rebook?", author: "Riley", date: "2026-05-03T01:00:00Z" }],
    reopen: true,
  }])
  assert.equal(reopened.items[0].closedAt, null)
  assert.match(reopened.items[0].activity[0].text, /Reopened/)
})

test("invalid resolution evidence and stale approval are rejected", () => {
  assert.throws(() => ingest(empty, [{ ...first, resolution: { messageId: "gmail:message1", quote: "Booking confirmed" } }]), /exact quote/)
  const initial = ingest(empty, [first])
  assert.throws(() => makeAction(initial.items[0], { kind: "reply", body: first.draft, basis: "stale" }), /Item changed/)
})

test("private replies pause earlier actions and require review of the latest context", () => {
  const initial = ingest(empty, [first])
  const [item] = initial.items
  const action = makeAction(item, { kind: "reply", basis: item.basis, body: item.draft })
  const feedback = { body: "I haven't booked yet.", unresolved: true, guidance: { scope: "Booking confirmations", body: "Ask me to check my calendar." } }
  const noted = addContextReply({ ...initial, queue: [action] }, item, feedback)
  assert.equal(noted.queue[0].status, "cancelled")
  assert.deepEqual(noted.guidance, [{ source: "gmail", ...feedback.guidance }])
  assert.equal(addContextReply(noted, noted.items[0], feedback), noted)
  assert.deepEqual(noted.items[0].messages, item.messages)
  assert.deepEqual(pendingRecommendations(noted.items[0], noted.queue), [])
  assert.equal(isCurrentAction(noted.items[0], action), false)
  assert.throws(() => makeAction(noted.items[0], { kind: "reply", basis: item.basis, body: item.draft }), /latest reply/)

  const newer = addContextReply(noted, noted.items[0], { body: "I'll check tomorrow.", guidance: { scope: "booking confirmations", body: "Leave calendar checks for me." } })
  assert.equal(newer.guidance.length, 1)
  assert.equal(newer.guidance[0].body, "Leave calendar checks for me.")
  assert.throws(() => ingest(newer, [{ ...first, reviewReplyId: noted.items[0].replies[0].id }]), /latest reply/)
  const reviewReplyId = pendingContextReply(newer.items[0]).id
  const revised = { ...first, reviewReplyId, reviewResponse: "I’ll leave the calendar check with you." }
  const reviewed = ingest(newer, [revised])
  assert.equal(pendingContextReply(reviewed.items[0]), undefined)
  assert.equal(reviewed.items[0].replies.at(-1).agentReply, revised.reviewResponse)
  assert.equal(ingest(reviewed, [revised]).updated, 0)
  assert.equal(pendingRecommendations(reviewed.items[0], reviewed.queue).length, 1)
  assert.equal(isCurrentAction(reviewed.items[0], action), false)
})

test("an unresolved reply reopens the case and only newer source evidence can close it", () => {
  const message = { id: "gmail:confirmed", author: "Riley", body: "Confirmed.", date: "2026-05-01T02:00:00Z" }
  const resolution = { messageId: message.id, quote: message.body }
  const initial = ingest(empty, [{ ...first, messages: [message], resolution }])
  const [item] = initial.items
  const noted = addContextReply(initial, item, { body: "This is still open.", unresolved: true })
  const reply = pendingContextReply(noted.items[0])
  assert.equal(noted.items[0].closedAt, null)
  assert.equal(noted.items[0].resolution, null)
  assert.throws(() => ingest(noted, [{ ...first, messages: [message], resolution, reviewReplyId: reply.id }]), /newer than/)
  const confirmed = { ...message, id: "gmail:later", date: new Date(Date.parse(reply.date) + 1000).toISOString() }
  const reviewed = ingest(noted, [{ ...first, messages: [confirmed], resolution: { ...resolution, messageId: confirmed.id }, reviewReplyId: reply.id }])
  assert.equal(reviewed.items[0].closedBy, "source")
  assert.equal(reviewed.items[0].replies[0].unresolved, true)
})

test("a captured note is enriched once while preserving the user's text and triage", () => {
  const note = "Ask Riley about the repair quote\nFind out whether Friday is still free."
  const { state, item } = addManual(empty, { text: note })
  assert.equal(item.title, "Ask Riley about the repair quote")
  assert.deepEqual(enrichmentWork(state), [{ id: item.id, text: note }])
  const triaged = patchItem(item, { priority: "urgent" })
  const result = enrichManual({ ...state, items: [triaged] }, triaged, {
    title: "Confirm the Friday repair slot", source: "gmail", recipient: "Riley Carter",
    themes: ["Home", "Repairs"], findings: [{ source: "gmail", text: "The quote mentions Friday." }],
    subtasks: [{ id: "check-slot", title: "Check Friday availability" }],
    messages: [{ ...item.messages[0], body: "Different text" }],
  })
  assert.equal(result.item.recipient, "Riley Carter")
  assert.equal(result.item.messages[0].body, note)
  assert.deepEqual(result.item.overrides, { priority: "urgent" })
  assert.deepEqual(result.item.themes, ["Home", "Repairs"])
  assert.equal(result.item.activity[0].text, "Enriched by agent")
  assert.equal(result.state.queue.length, 0)
  assert.deepEqual(enrichmentWork(result.state), [])
  assert.equal(enrichManual(result.state, result.item, { title: "Stale retry" }).state, result.state)
  const checked = patchItem(result.item, { subtask: { id: "check-slot", done: true } })
  const refreshed = ingest({ ...result.state, items: [checked] }, [result.item])
  assert.equal(refreshed.items[0].subtasks[0].done, true)
  assert.deepEqual(enrichmentWork(refreshed), [])
})

test("dismissal stays distinct from completion and can be restored", () => {
  const note = { ...first, draft: "", recipient: "", disposition: "FYI" }
  const initial = ingest(empty, [note])
  const [item] = initial.items
  const dismissed = patchItem(item, { dismiss: true })
  assert.equal(dismissed.closedBy, "dismissed")
  assert.equal(dismissed.activity[0].text, "Dismissed by you")
  const confirmation = { id: "gmail:confirmed", body: "The visit is confirmed.", author: "Riley", date: "2026-05-02T01:00:00Z" }
  const reviewed = ingest({ ...initial, items: [dismissed] }, [{
    ...note, messages: [confirmation], resolution: { messageId: confirmation.id, quote: confirmation.body },
  }])
  assert.equal(reviewed.items[0].closedBy, "dismissed")
  const restored = patchItem(reviewed.items[0], { done: false })
  assert.equal(restored.closedAt, null)
  assert.equal(restored.activity[0].text, "Restored by you")
  const proposed = ingest(empty, [first]).items[0]
  const dismissedWithDraft = patchItem(proposed, { dismiss: true })
  assert.equal(dismissedWithDraft.closedBy, "dismissed")
  assert.equal(dismissedWithDraft.draft, proposed.draft)
  assert.throws(() => makeAction(dismissedWithDraft, { kind: "reply", basis: proposed.basis, body: proposed.draft }), /closed/)
  assert.equal(pendingRecommendations(patchItem(dismissedWithDraft, { done: false }), []).length, 1)
})

test("dismissing a processed group only affects the requested rows and fails atomically if work was added", () => {
  const note = { ...first, draft: "", recipient: "", disposition: "FYI" }
  const initial = ingest(empty, [note, { ...note, id: "other-fyi" }, { ...note, id: "now-actionable", proposal: "Check the visit time." }])
  assert.throws(() => dismissProcessed(initial, { disposition: "FYI", ids: [note.id, "now-actionable"] }), /actions to review/)
  assert.equal(initial.items[0].closedAt, null)
  const result = dismissProcessed(initial, { disposition: "FYI", ids: [note.id] })
  assert.deepEqual(result.ids, [note.id])
  assert.equal(result.state.items[0].closedBy, "dismissed")
  assert.equal(result.state.items[1].closedAt, null)
  assert.equal(dismissProcessed(result.state, { disposition: "FYI", ids: [note.id] }).state, result.state)
})

test("independent recommendations can be approved and finished separately", () => {
  const a = { id: "verify", kind: "task", title: "Verify signup", body: "Check the signup issue." }
  const b = { id: "check", kind: "task", title: "Check access", body: "Check the workspace invite." }
  const source = { ...first, recommendations: [a, b] }
  const state = ingest(empty, [source])
  const [item] = state.items
  const approved = item.recommendations.map(entry => makeAction(item, { recommendationId: entry.id, basis: entry.basis }))
  assert.equal(new Set(approved.map(action => action.recommendationId)).size, 2)
  assert.deepEqual(pendingRecommendations(item, [approved[0]]).map(entry => entry.id), [b.id])
  const refresh = ingest({ ...state, queue: approved }, [{ ...source, recommendations: [a, { ...b, body: "Check the updated invite." }] }])
  assert.deepEqual(refresh.queue.map(action => action.status), ["approved", "cancelled"])
  const outcome = finishAction(approved[0], item, "done", "Retest recorded.")
  assert.equal(outcome.status, "done")
  assert.equal(item.closedAt, null)
  assert.deepEqual(pendingRecommendations(item, [outcome]).map(entry => entry.id), [b.id])
})

test("a reply returned for review keeps the exact approved edits below its outcome", () => {
  const [item] = ingest(empty, [first]).items
  const body = "Thursday suits. I’ll bring the amended quote."
  const at = Date.parse(item.proposalHistory[0].proposedAt) + 1000
  const approved = makeAction(item, { kind: "reply", body, basis: item.basis }, at)
  const failed = finishAction(approved, item, "needs-review", "The send was blocked.", at + 1000)
  const [draft] = pendingRecommendations(item, [failed])
  assert.equal(draft.body, body)
  assert.equal(draft.retryActionId, approved.id)
  const events = conversationEntries(item, [failed], [draft])
  assert.deepEqual(events.map(({ type }) => type), ["source", "proposal", "outcome", "retry"])
  assert.equal(events[1].value.entry.body, first.draft)
  assert.equal(events[1].value.editable, false)
  assert.deepEqual(events[1].value.assignment, { action: failed, at: approved.date })
  assert.equal(events.at(-1).value.entry.body, body)
})

test("draft assignments stay after any intervening activity", () => {
  const [item] = ingest(empty, [first]).items
  const at = Date.parse(item.proposalHistory[0].proposedAt)
  const makeApprovalAt = (date) => makeAction(item, { kind: "reply", body: first.draft, basis: item.basis }, date)
  const sameTime = conversationEntries(item, [makeApprovalAt(at)], [])
  assert.ok(sameTime[1].value.assignment)

  const between = { id: "note", date: new Date(at + 1000).toISOString(), text: "Triage updated by you" }
  const afterNote = { ...item, activity: [between, ...item.activity] }
  const separate = conversationEntries(afterNote, [makeApprovalAt(at + 2000)], [])
  assert.deepEqual(separate.map(({ type }) => type), ["source", "proposal", "activity", "approval"])
})

test("action follow-ups appear after the outcome and a blocked task does not repeat itself", () => {
  const entry = { id: "investigate", kind: "task", title: "Inspect the fixture", body: "Find the affected runtime." }
  const seed = { ...first, recommendations: [entry] }
  const [item] = ingest(empty, [seed]).items
  const at = Date.parse(item.proposalHistory[0].proposedAt) + 1000
  const approved = makeAction(item, { kind: "task", recommendationId: entry.id, basis: item.recommendations[0].basis }, at)
  const blocked = finishAction(approved, item, "needs-review", "Access needed.", at + 1000)
  assert.deepEqual(pendingRecommendations(item, [blocked]), [])
  const done = finishAction(approved, item, "done", "Found the affected runtime.", at + 1000)
  const next = { id: "verify", kind: "task", title: "Validate the replacement", body: "Check the new runtime before changing it." }
  const advanced = addActionNextSteps(item, approved, [next], done.finishedAt)
  const pending = pendingRecommendations(advanced, [done])
  assert.deepEqual(pending.map(({ id }) => id), [next.id])
  const events = conversationEntries(advanced, [done], pending)
  assert.deepEqual(events.map(({ type }) => type), ["source", "proposal", "approval", "outcome", "proposal"])
  assert.equal(events.at(-1).value.entry.id, next.id)
})

test("an existing proposal's controls stay below newer activity and manual completion applies to one action", () => {
  const [item] = ingest(empty, [first]).items
  const pending = pendingRecommendations(item, [])
  const date = new Date(Date.parse(item.proposalHistory[0].proposedAt) + 1000).toISOString()
  const afterNote = { ...item, activity: [{ id: "note", date, text: "Triage updated by you" }, ...item.activity] }
  const events = conversationEntries(afterNote, [], pending)
  assert.deepEqual(events.map(({ type }) => type), ["source", "proposal", "activity", "proposal"])
  assert.equal(events[1].value.editable, false)
  assert.equal(events.at(-1).value.editable, true)
  assert.equal(events.at(-1).at, "")

  const action = makeAction(item, { kind: "reply", body: "Handled outside Codigest.", basis: item.basis })
  assert.throws(() => finishManually({ ...action, status: "claimed" }), /no longer available/)
  const finished = finishManually({ ...action, assignedTo: "user" })
  assert.equal(finished.status, "done")
  assert.equal(finished.completedBy, "user")
  assert.equal(item.closedAt, null)
  assert.deepEqual(pendingRecommendations(item, [finished]), [])
  const history = conversationEntries(item, [finished], [])
  assert.equal(history.some((entry) => entry.type === "approval"), false)
  assert.equal(history.find((entry) => entry.type === "outcome").value.body, "Handled outside Codigest.")
})

test("a daily follow-up becomes due at 10 local time and stops at the inclusive end date", () => {
  const check = { id: "recheck", kind: "follow-up", title: "Check again", body: "Read the original source.", schedule: { time: "10:00", timeZone: "Pacific/Auckland", through: "2026-11-27" } }
  const source = { ...first, recommendations: [check] }
  const state = ingest(empty, [source])
  const [item] = state.items
  const accept = Date.parse("2026-11-25T00:00:00Z")
  const firstDue = Date.parse("2026-11-25T21:00:00Z")
  const lastDue = Date.parse("2026-11-26T21:00:00Z")
  const scheduled = makeAction(item, { recommendationId: check.id, basis: item.recommendations[0].basis }, accept)
  assert.equal(scheduled.status, "scheduled")
  assert.equal(actionIsReady(scheduled, firstDue - 1), false)
  assert.equal(actionIsReady(scheduled, firstDue), true)
  const refreshed = ingest({ ...state, queue: [scheduled] }, [{ ...source, findings: [{ source: "gmail", text: "Still waiting." }] }])
  assert.equal(refreshed.queue[0].status, "scheduled")
  const claimed = { ...scheduled, status: "claimed", claimedAt: new Date(firstDue).toISOString(), claimId: "first" }
  const repeated = finishAction(claimed, item, "done", "Still waiting.", firstDue + 60_000)
  assert.equal(repeated.status, "scheduled")
  assert.equal(Date.parse(repeated.nextRunAt), lastDue)
  assert.equal(repeated.claimId, null)
  const recovered = expireSchedules({ ...state, queue: [claimed] }, lastDue)
  assert.equal(recovered.queue[0].status, "scheduled")
  assert.equal(recovered.queue[0].runs[0].status, "skipped")
  const ended = finishAction(repeated, item, "done", "Still waiting.", lastDue + 60_000)
  assert.equal(ended.status, "done")
  assert.equal(ended.nextRunAt, null)
  assert.equal(ended.runs.length, 2)
  assert.equal(item.closedAt, null)
  assert.equal(actionIsReady(scheduled, Date.parse("2026-11-28T00:00:00Z")), false)
  assert.equal(nextFollowUp({ ...check.schedule, through: "2026-09-27" }, Date.parse("2026-09-26T02:00:00Z")), "2026-09-26T21:00:00.000Z")
})

test("dataset commits stay local and only intentional changes create history", () => {
  const folder = mkdtempSync(join(tmpdir(), "codigest-test-"))
  const store = openStore(folder)
  const git = (...args) => execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" }).trim()
  try {
    store.save(store.get(), "Unchanged draft")
    assert.equal(git("rev-list", "--count", "HEAD"), "1")
    const { updated, ...next } = ingest(store.get(), [first])
    assert.equal(updated, 1)
    store.save(next, "Record first review")
    assert.equal(git("rev-list", "--count", "HEAD"), "2")
    assert.equal(git("remote"), "")
    assert.equal(git("ls-files"), "digest.json")
  } finally {
    store.close()
    rmSync(folder, { recursive: true, force: true })
  }
})

test("named inboxes isolate the same source IDs, actions, guidance and settings across reloads", () => {
  const folder = mkdtempSync(join(tmpdir(), "codigest-inboxes-"))
  let store = openStore(folder, { items: [first] })
  try {
    let inboxes = openInboxes(store)
    assert.deepEqual(inboxes.list(), [{ id: "personal", name: "Personal" }])
    assert.deepEqual(inboxes.create("Example Studio"), { id: "example-studio", name: "Example Studio" })
    assert.throws(() => inboxes.create(" example studio "), /already has that name/)
    assert.equal(inboxes.get("missing"), null)
    assert.deepEqual(inboxes.get("example-studio").get().items, [])

    const studio = inboxes.get("example-studio")
    const studioState = studio.get()
    studio.save({ ...studioState, items: [{ ...first, title: "Studio case" }], queue: [{ itemId: first.id }],
      guidance: [{ scope: "Studio guidance" }], settings: { ...studioState.settings, minutes: 90 } }, "Fixture review")
    const personal = inboxes.get()
    assert.equal(personal.get().items[0].title, first.title)
    personal.save({ ...personal.get(), scans: { requestedAt: "2026-11-26T07:00:00Z" } }, "Fixture request")
    store.close()

    store = openStore(folder)
    inboxes = openInboxes(store)
    const restored = inboxes.get("example-studio").get()
    assert.equal(restored.items[0].title, "Studio case")
    assert.equal(restored.queue.length, 1)
    assert.equal(restored.settings.minutes, 90)
    assert.equal(restored.guidance[0].scope, "Studio guidance")
    assert.deepEqual(restored.scans, {})
    assert.deepEqual(inboxes.get().get().queue, [])
    assert.equal(inboxes.get().get().guidance, undefined)
    assert.equal(inboxes.get().get().inboxes, undefined)
  } finally {
    store.close()
    rmSync(folder, { recursive: true, force: true })
  }
})
