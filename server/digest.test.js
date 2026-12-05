import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { actionIsReady, addActionNextSteps, addContextReply, addManual, dismissDraft, dismissProcessed, dismissTask, enrichManual, enrichmentWork, expireSchedules, finishAction, finishManually, ingest, makeAction, moveItem, patchItem, recordReview, resolveDelegationReview, scheduleTask } from "./digest.js"
import { delegationReviewReason, isCurrentAction, isUpcomingTask, pendingContextReply, pendingRecommendations, requiresHuman } from "../shared/item-actions.js"
import { applyCoordinatorResult, coordinatorPrompt, coordinatorTasks } from "./coordinator.js"
import { applyInboxResult, inboxPrompt } from "./inbox-coordinator.js"
import { conversationEntries } from "../shared/conversation.js"
import { nextFollowUp } from "../shared/follow-ups.js"
import { openStore } from "./store.js"
import { openInboxes, saveFolder } from "./inboxes.js"
import { folderPaths } from "../shared/folders.js"
import { parseAttachments } from "./attachments.js"

const empty = { items: [], queue: [] }
const first = {
  id: "gmail:thread1", source: "gmail", title: "Book a visit", disposition: "Must act",
  messages: [{ id: "gmail:message1", body: "Can you book Thursday?", author: "Riley", date: "2026-05-01T01:00:00Z" }],
  draft: "Thursday works.", recipient: "Riley",
}

test("clearing escalation preserves deadlines and records which due date was acknowledged", () => {
  const dueAt = new Date(Date.now() - 86_400_000).toISOString()
  const source = { ...first, priority: "urgent", recommendations: [{ id: "test-task", kind: "task", title: "Follow up", body: "Ask about the visit.", dueAt }] }
  const state = ingest(empty, [source])
  const posted = addContextReply(state, state.items[0], { body: "Drop Escalated." }, { coordinator: true })
  const item = posted.items[0]
  const result = applyCoordinatorResult(posted, item, item.replies[0].id, [], { operation: "clear_escalation", reply: "I cleared the escalation." }).items[0]
  assert.equal(result.overrides.priority, "normal")
  assert.equal(result.overrides.clearedEscalationDue, dueAt)
  assert.deepEqual(result.recommendations, item.recommendations)
  assert.equal(result.activity[0].text, "Escalation cleared by coop")
  assert.equal(patchItem(result, { clearEscalation: true }).activity, result.activity)
  assert.equal(patchItem(result, { priority: "urgent" }).overrides.clearedEscalationDue, undefined)
})

test("attachment-only messages keep safe file metadata and retries create one reply", () => {
  const fakeImage = Buffer.from("89504e470d0a1a0a", "hex").toString("base64")
  const files = parseAttachments([{ name: "../diagram.png", data: fakeImage }, { name: "notes.txt", data: "SGVsbG8=" }])
  assert.equal(files[0].meta.name, "diagram.png")
  assert.equal(files[0].meta.type, "image/png")
  assert.equal(files[1].meta.type, "application/octet-stream")
  assert.throws(() => parseAttachments([{ name: "bad", data: "invalid base64!" }]), /could not be read/)
  const state = ingest(empty, [first])
  const input = { body: "", attachments: files.map(({ meta }) => meta), messageId: "fe505c24-a305-4d40-809a-e14ee8d0bd76" }
  const recorded = addContextReply(state, state.items[0], input)
  assert.deepEqual(recorded.items[0].replies[0].attachments, input.attachments)
  assert.equal(addContextReply(recorded, recorded.items[0], input), recorded)
  assert.throws(() => addContextReply(recorded, recorded.items[0], { ...input, body: "different" }), /already used/)
})

test("clearing an item response deadline preserves the task deadline and survives ingest", () => {
  const due = "2031-04-02T09:00:00.000Z"
  const dueAt = "2031-04-03T15:00:00.000Z"
  const source = { ...first, due, recommendations: [{ id: "test-task", kind: "task", title: "Follow up", body: "Ask about the visit.", dueAt }] }
  const state = ingest(empty, [source])
  const item = { ...state.items[0], replies: [{ id: "request", body: "The response deadline no longer applies." }] }
  assert.ok(coordinatorPrompt(item, coordinatorTasks(item, []), item.replies[0].body).includes(due))
  const next = applyCoordinatorResult(state, item, "request", coordinatorTasks(item, []), {
    operation: "clear_response_deadline", target: "", title: "", text: "", reply: "I cleared the response deadline.",
  })
  const cleared = next.items[0]
  assert.equal(cleared.overrides.due, "")
  assert.equal(cleared.activity[0].text, "Response deadline cleared by coop")
  assert.equal(cleared.closedAt, item.closedAt)
  assert.deepEqual(cleared.recommendations, item.recommendations)
  const refreshed = ingest(next, [{ ...source, reviewReplyId: "request" }]).items[0]
  assert.equal(refreshed.overrides.due, "")
  assert.equal(pendingRecommendations(refreshed, []).find(({ id }) => id === "test-task").dueAt, dueAt)
})

test("a dated reply stays one outstanding task and becomes actionable at its start", () => {
  const initial = ingest(empty, [first])
  const original = initial.items[0]
  const [draft] = pendingRecommendations(original, [])
  const availableAt = "2030-01-17T11:00:00.000Z"
  const dueAt = "2030-01-24T11:00:00.000Z"
  const scheduled = scheduleTask(original, [], { id: draft.id, basis: draft.basis, availableAt, dueAt, taskLabel: "Confirm visit time" }, "you")
  const refreshed = ingest({ ...initial, items: [scheduled] }, [first]).items[0]
  const pending = pendingRecommendations(refreshed, [])
  assert.equal(pending.length, 1)
  assert.equal(pending[0].body, first.draft)
  assert.equal(pending[0].dueAt, dueAt)
  assert.equal(pending[0].taskLabel, "Confirm visit time")
  const boundary = Date.parse(availableAt)
  assert.ok(isUpcomingTask(pending[0], boundary - 1))
  assert.equal(isUpcomingTask(pending[0], boundary), false)
  const entries = conversationEntries(refreshed, [], pending).filter(({ type }) => type === "proposal")
  assert.equal(entries.length, 1)
  assert.equal(entries[0].outstanding, true)
  assert.throws(() => scheduleTask(refreshed, [], { id: draft.id, basis: draft.basis, availableAt: null }), /changed/)
  assert.throws(() => scheduleTask(refreshed, [], { ...pending[0], availableAt: "2030-01-27T11:00:00Z" }), /deadline/)
})

test("item chat adds dated and undated tasks that survive source review", () => {
  const source = { ...first, draft: undefined, recommendations: [] }
  const original = ingest(empty, [source])
  const add = (state, request, response) => {
    const posted = addContextReply(state, state.items[0], { body: request }, { coordinator: true })
    const item = posted.items[0]
    return applyCoordinatorResult(posted, item, item.replies.at(-1).id, coordinatorTasks(item, []), { operation: "add_task", ...response })
  }
  const followUp = { target: "2030-01-04T11:00:00Z", title: "Follow up on the sample proofs", text: "Ask when the proofs will be ready.", reply: "Added for 5 January." }
  const dated = add(original, "Add a follow-up in the new year.", followUp)
  const repeated = add(dated, "Add that same follow-up.", followUp)
  const both = add(repeated, "Add a task to pick a paper stock.", { target: "", title: "Pick a paper stock", text: "Compare the two samples.", reply: "Added the paper stock task." })
  assert.equal(both.items[0].recommendations.length, 2)
  const refreshed = ingest(both, [{ ...source, messages: [...source.messages, { ...source.messages[0], id: "later", date: "2026-05-02T01:00:00Z" }] }]).items[0]
  const tasks = pendingRecommendations(refreshed, [])
  assert.deepEqual(tasks.map(({title, availableAt}) => [title, availableAt]), [
    ["Follow up on the sample proofs", "2030-01-04T11:00:00.000Z"], ["Pick a paper stock", undefined],
  ])
  assert.equal(tasks[0].basis, both.items[0].recommendations[0].basis)
  assert.equal(refreshed.closedAt, null)
  assert.deepEqual(both.queue, [])
})

test("a coordinator decision replaces the proposal and duplicate completion log with one labeled outcome", () => {
  const captured = ingest(empty, [{ ...first, draft: undefined, recommendations: [
    { id: "choose", kind: "task", title: "Choose a proofing method", body: "Choose between digital and printed proofs." },
  ] }])
  const state = addContextReply(captured, captured.items[0], { body: "Let’s use digital proofs." }, { coordinator: true })
  const item = state.items[0]
  const completed = applyCoordinatorResult(state, item, item.replies[0].id, coordinatorTasks(item, []), {
    operation: "complete_task", target: "1", title: "Chose digital proofing", text: "", reply: "I recorded your choice.",
  })
  const history = conversationEntries(completed.items[0], completed.queue, [])
  assert.equal(history.filter(({ type }) => type === "task-completed").length, 1)
  assert.equal(history.find(({ type }) => type === "task-completed").value.outcomeLabel, "Chose digital proofing")
  assert.ok(!history.some(({ type, value }) => type === "proposal" || (type === "activity" && value.startsWith("Task marked done by coop"))))
  assert.equal(completed.items[0].closedAt, null)
})

test("retrying an optimistic message keeps one stored reply", () => {
  const initial = ingest(empty, [first])
  const input = { messageId: "2983f1ce-7fc2-4aba-92b6-684d4bf48f20", body: "Please log this." }
  const posted = addContextReply(initial, initial.items[0], input, { coordinator: true })
  assert.equal(posted.items[0].replies[0].id, input.messageId)
  assert.equal(addContextReply(posted, posted.items[0], input, { coordinator: true }), posted)
  assert.throws(() => addContextReply(posted, posted.items[0], { ...input, body: "Different message" }), /already used/)
})

test("delegated project work has one chronological history and an outstanding review", () => {
  const source = { ...first, draft: undefined, recommendations: [
    { id: "build", kind: "task", title: "Fix build", body: "Fix the build in the studio project." },
  ] }
  const item = ingest(empty, [source]).items[0]
  const action = makeAction(item, { recommendationId: "build", basis: item.recommendations[0].basis }, Date.parse("2026-05-02T01:00:00Z"))
  action.delegation = { route: "project", project: "Studio", threadId: "abc", startedAt: "2026-05-02T01:00:02Z", events: [
    { type: "thread", text: "Opened a Codex thread", at: "2026-05-02T01:00:01Z" },
    { type: "working", text: "Codex working", at: "2026-05-02T01:00:02Z" },
    { type: "message", text: "Build passed.\n\n**Remaining check:** Test on the device. The hardware was unavailable.", at: "2026-05-02T01:00:05Z" },
  ] }
  Object.assign(action, { status: "needs-review", result: "Codex finished its turn. Review the result below.", finishedAt: "2026-05-02T01:00:05Z" })
  const events = conversationEntries(item, [action], pendingRecommendations(item, [action]))
  assert.deepEqual(events.filter((entry) => !entry.outstanding && entry.type.startsWith("delegat")).map((entry) => entry.type), [
    "delegation", "delegate-activity", "delegate-activity", "delegate-message", "delegate-result",
  ])
  assert.deepEqual(events.filter((entry) => entry.outstanding).map((entry) => entry.type), ["delegate-review"])
  assert.equal(delegationReviewReason(action), "Test on the device. The hardware was unavailable.")
  const state = { items: [item], queue: [action] }
  assert.equal(coordinatorTasks(item, [action])[0].type, "review")
  const reviewed = resolveDelegationReview(state, item, action.id, "reviewed")
  const done = reviewed.queue[0]
  assert.equal(done.delegation.review.status, "reviewed")
  assert.equal(done.status, "needs-review")
  assert.equal(done.finishedAt, action.finishedAt)
  assert.equal(reviewed.items[0].closedAt, null)
  assert.equal(resolveDelegationReview(reviewed, reviewed.items[0], action.id, "reviewed"), reviewed)
  assert.equal(conversationEntries(reviewed.items[0], [done], []).filter((entry) => entry.outstanding).length, 0)
  assert.equal(conversationEntries(reviewed.items[0], [done], []).filter((entry) => entry.type === "delegation").length, 1)
  const newer = ingest(reviewed, [{ ...source, messages: [...source.messages, { ...source.messages[0], id: "new", date: "2026-05-03T01:00:00Z" }] }])
  assert.equal(pendingRecommendations(newer.items[0], newer.queue).length, 0)
})

test("dismissal by the coordinator leaves the item open and stays dismissed after a review", () => {
  const imported = { ...first, draft: undefined, recommendations: [
    { id: "account", kind: "task", title: "Check account settings", body: "Confirm which account receives the notice." },
  ] }
  const initial = ingest(empty, [imported])
  const state = addContextReply(initial, initial.items[0], { body: "I’ll do nothing about it." }, { coordinator: true })
  const item = state.items[0]
  const dismissed = applyCoordinatorResult(state, item, item.replies[0].id, coordinatorTasks(item, []), {
    operation: "dismiss_task", target: "1", text: "You decided to take no action.", reply: "I dismissed the task.",
  }).items[0]
  assert.equal(dismissed.closedAt, null)
  assert.equal(dismissed.dismissedTasks[0].actor, "coop")
  const reviewed = ingest({ ...state, items: [dismissed] }, [imported]).items[0]
  assert.equal(pendingRecommendations(reviewed, []).length, 0)
  assert.equal(conversationEntries(reviewed, [], []).filter(({ value }) => value?.dismissal?.actor === "coop").length, 1)
})

test("inbox capture uses its folder and manual moves take precedence over review classification", () => {
  const inbox = { ...empty, scans: {}, folders: [{ id: "one", name: "One" }, { id: "two", name: "Two" }], inboxMessages: [{ id: "message", folderId: "one" }] }
  const captured = applyInboxResult(inbox, "message", { operation: "add_task", title: "Fix gate", text: "Adjust the hinge.", reply: "" }, inbox)
  assert.equal(captured.items[0].folderId, "one")
  assert.equal(captured.inboxMessages[0].itemId, captured.items[0].id)
  assert.equal(pendingRecommendations(captured.items[0], []).length, 1)
  const source = { ...first, folderId: "one" }
  const imported = ingest(inbox, [source])
  const moved = moveItem(imported, imported.items[0], null)
  const refreshed = ingest({ ...imported, items: [moved] }, [{ ...source, folderId: "two" }])
  assert.equal(refreshed.items[0].folderId, null)
  assert.throws(() => moveItem(inbox, moved, "different-inbox"), /folder in this inbox/)
})

test("a captured task and its parent item have independent titles", () => {
  const inbox = { ...empty, scans: {}, inboxMessages: [{ id: "message" }] }
  const captured = applyInboxResult(inbox, "message", {
    operation: "add_task", title: "Lounge lighting", target: "Check compatible bulbs", text: "Ask which fittings work."
  }, inbox)
  const original = captured.items[0]
  const [task] = pendingRecommendations(original, [])
  assert.equal(original.title, "Lounge lighting")
  assert.equal(task.title, "Check compatible bulbs")
  const renamed = patchItem(original, { title: "Workshop lighting" })
  const refreshed = ingest({ ...captured, items: [renamed] }, [original])
  const reviewed = refreshed.items[0]
  assert.equal(reviewed.title, "Workshop lighting")
  assert.equal(pendingRecommendations(reviewed, [])[0].title, task.title)
  const latest = pendingRecommendations(reviewed, [])[0]
  const dismissed = dismissTask(refreshed, reviewed, { type: "proposal", id: latest.id, basis: latest.basis }).items[0]
  assert.equal(dismissed.title, "Workshop lighting")
  assert.equal(dismissed.closedAt, null)
})

test("folder paths distinguish equally named subfolders and retain roots without parent IDs", () => {
  const folders = [{ id: "work", name: "Work" }, { id: "home", name: "Home" },
    { id: "work-reviews", name: "Reviews", parentId: "work" }, { id: "home-reviews", name: "Reviews", parentId: "home" }]
  assert.deepEqual(folderPaths(folders).map(({ path, depth }) => [path, depth]), [
    ["Work", 0], ["Work / Reviews", 1], ["Home", 0], ["Home / Reviews", 1],
  ])
})

test("cross-inbox moves retain history and prevent a source scan from recreating the item", () => {
  let data = { ...empty, scans: {}, settings: {} }
  const inboxes = openInboxes({ get: () => data, save: (next) => { data = next } })
  const personal = inboxes.get()
  const target = inboxes.create("Workshop")
  const workshop = inboxes.get(target.id)
  let source = ingest(personal.get(), [first])
  const item = source.items[0]
  item.replies = [{ id: "source-reply", body: "Keep this with the item." }]
  source = { ...source, queue: [{ id: "finished", itemId: item.id, status: "done" }] }
  workshop.save({ ...workshop.get(), folders: [{ id: "tools", name: "Tools" }] })
  personal.save(source)
  assert.throws(() => inboxes.transfer(target.id, source, item.id, undefined, null), /Choose another inbox/)
  assert.throws(() => inboxes.transfer("personal", source, item.id, target.id, "missing"), /folder in this inbox/)
  assert.throws(() => inboxes.transfer("personal", { ...source, queue: [{ itemId: item.id, status: "claimed" }] }, item.id, target.id, null), /work in progress/)

  assert.deepEqual(inboxes.transfer("personal", source, item.id, target.id, "tools"), { id: item.id, inboxId: target.id, folderId: "tools" })
  assert.deepEqual(personal.get().queue, [])
  assert.equal(ingest(personal.get(), [first]).items.length, 0)
  const moved = workshop.get().items[0]
  assert.equal(moved.folderId, "tools")
  assert.equal(moved.folderOverride, true)
  assert.deepEqual(moved.replies, item.replies)
  assert.deepEqual(workshop.get().queue, source.queue)

  inboxes.remove(target.id)
  assert.equal(inboxes.get(target.id), null)
  assert.deepEqual(inboxes.listDeleted(), [target])
  inboxes.restore(target.id)
  assert.deepEqual(inboxes.get(target.id).get().items, [moved])
  inboxes.transfer(target.id, inboxes.get(target.id).get(), item.id, "personal", null)
  assert.equal(personal.get().movedItems.length, 0)
  assert.equal(personal.get().items[0].folderId, null)
})

test("the inbox coordinator moves all exact theme matches and reports the saved result", () => {
  const tagged = { id: "tagged", themes: ["House", "Travel"], folderId: "house" }
  const closed = { id: "closed", theme: "Old theme", overrides: { theme: "TRAVEL" }, closedAt: "2026-11-20T00:00:00Z" }
  const filed = { id: "filed", theme: "Travel", folderId: "trips" }
  const cleared = { id: "cleared", theme: "Travel", overrides: { theme: "" } }
  const partial = { id: "partial", theme: "Travel guide" }
  const unrelated = { id: "unrelated", title: "Book Travel insurance" }
  const state = { ...empty, folders: [{ id: "trips", name: "Trips" }, { id: "house", name: "House" }],
    items: [tagged, closed, filed, cleared, partial, unrelated], inboxMessages: [{ id: "message" }] }
  const response = { operation: "move_items_by_theme", target: " Travel ", folderId: "trips", reply: "Moving them now." }
  const prompt = inboxPrompt(state, "Move anything 'Theme: Travel' to the Trips folder in this Inbox", null)
  assert.match(prompt, /"id":"tagged","closed":false,"folderId":"house","themes":\["House","Travel"\]/)
  assert.match(prompt, /"id":"cleared","closed":false,"themes":\[\]/)

  const next = applyInboxResult(state, "message", response, state)
  const [movedTag, movedClosed, ...rest] = next.items
  for (const item of [movedTag, movedClosed]) {
    assert.equal(item.folderId, "trips")
    assert.equal(item.folderOverride, true)
    assert.equal(item.activity[0].text, "Moved to Trips by coop")
  }
  assert.equal(movedClosed.closedAt, closed.closedAt)
  assert.deepEqual(rest, [filed, cleared, partial, unrelated])
  assert.equal(next.inboxMessages[0].answer, "Moved 2 items with the “Travel” theme to Trips. 1 item was already in Trips.")

  const repeated = applyInboxResult(next, "message", response, next)
  assert.equal(repeated.items, next.items)
  assert.equal(repeated.inboxMessages[0].answer, "3 items were already in Trips.")
  assert.throws(() => applyInboxResult(state, "message", { ...response, folderId: "another-inbox" }, state), /Choose a folder in this inbox/)
})

test("review history retains a scheduled request and its result", () => {
  const scheduled = recordReview({}, "scheduled")
  assert.equal(recordReview(scheduled, "requested"), scheduled)
  const finished = recordReview(scheduled, "finished", "Review done.")
  assert.equal(finished.requestedAt, null)
  assert.deepEqual(finished.history.map(({ type }) => type), ["scheduled", "finished"])
})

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
  assert.deepEqual(events.map(({ type }) => type), ["source", "outcome", "retry"])
  assert.equal(events.at(-1).value.originalBody, first.draft)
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
  assert.deepEqual(separate.map(({ type }) => type), ["source", "activity", "proposal"])
  assert.ok(separate.at(-1).value.assignment)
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
  assert.deepEqual(events.map(({ type }) => type), ["source", "proposal", "outcome", "proposal"])
  assert.equal(events.at(-1).value.entry.id, next.id)
  assert.ok(events.at(-1).outstanding)
})

test("an existing proposal stays in the feed once and manual completion applies to one action", () => {
  const [item] = ingest(empty, [first]).items
  const pending = pendingRecommendations(item, [])
  const date = new Date(Date.parse(item.proposalHistory[0].proposedAt) + 1000).toISOString()
  const afterNote = { ...item, activity: [{ id: "note", date, text: "Triage updated by you" }, ...item.activity] }
  const events = conversationEntries(afterNote, [], pending)
  assert.deepEqual(events.map(({ type }) => type), ["source", "proposal", "activity"])
  assert.equal(events[1].value.editable, true)
  assert.equal(events[1].at, item.proposalHistory[0].proposedAt)

  const action = makeAction(item, { kind: "reply", body: "Handled outside coop.", basis: item.basis })
  assert.throws(() => finishManually({ ...action, status: "claimed" }), /no longer available/)
  const finished = finishManually({ ...action, assignedTo: "user" })
  assert.equal(finished.status, "done")
  assert.equal(finished.completedBy, "user")
  assert.equal(item.closedAt, null)
  assert.deepEqual(pendingRecommendations(item, [finished]), [])
  const history = conversationEntries(item, [finished], [])
  assert.equal(history.some((entry) => entry.type === "approval"), false)
  assert.equal(history.find((entry) => entry.type === "proposal").value.assignment.action.body, "Handled outside coop.")
})

test("an unchanged draft remains one card and dismissing it leaves other work open", () => {
  const source = { ...first, recommendations: [
    { id: "draft", kind: "reply", title: "Reply to Riley", body: first.draft, recipient: first.recipient },
    { id: "clear", kind: "task", title: "Clear the site", body: "Prepare the site for the garden shed.", requiresHuman: true },
  ] }
  let state = ingest(empty, [source])
  state = ingest(state, [{ ...source, findings: [{ text: "New evidence." }] }])
  const [item] = state.items
  const pending = pendingRecommendations(item, [])
  assert.equal(conversationEntries(item, [], pending).filter((entry) => entry.value?.entry?.kind === "reply").length, 1)
  const dismissed = dismissDraft(item, [], pending.find((entry) => entry.kind === "reply"))
  assert.equal(dismissed.closedAt, null)
  assert.deepEqual(pendingRecommendations(dismissed, []).map(({ id }) => id), ["clear"])
  const past = conversationEntries(dismissed, [], pendingRecommendations(dismissed, [])).find((entry) => entry.value?.entry?.kind === "reply")
  assert.equal(past.value.inactive, true)
  assert.equal(past.value.editable, false)
  const again = ingest({ ...state, items: [dismissed] }, [{ ...source, findings: [{ text: "More evidence." }] }]).items[0]
  assert.deepEqual(pendingRecommendations(again, []).map(({ id }) => id), ["clear"])
  const changedSource = { ...source, recommendations: [{ ...source.recommendations[0], body: "How about Friday?" }, source.recommendations[1]] }
  const changed = ingest({ ...state, items: [again] }, [changedSource]).items[0]
  assert.deepEqual(pendingRecommendations(changed, []).map(({ id }) => id), ["draft", "clear"])
  assert.equal(requiresHuman(changed.recommendations[1]), true)
  assert.equal(requiresHuman({ kind: "task", title: "Clear and level the site for a garden shed" }), true)
  assert.equal(requiresHuman({ kind: "task", title: "Confirm whether the site is clear" }), false)
})

test("the coordinator can edit and complete local tasks, record activity, and close only the selected item", () => {
  const proposal = { id: "check", kind: "task", title: "Check the site plan", body: "Read the site plan." }
  const source = { ...first, appointmentAt: "2030-05-03T21:00:00Z", recommendations: [proposal] }
  let state = ingest(empty, [source, { ...first, id: "second" }])
  state = addContextReply(state, state.items[0], { body: "Change the task to read the amended plan." }, { coordinator: true })
  const replyId = state.items[0].replies.at(-1).id
  const apply = (action) => {
    const item = state.items[0]
    state = applyCoordinatorResult(state, item, replyId, coordinatorTasks(item, state.queue), { reply: "Recorded.", ...action })
  }
  assert.throws(() => apply({ operation: "complete_task", target: "other inbox" }), /outstanding task/)
  apply({ operation: "edit_task", target: "1", title: "", text: "Read the amended site plan." })
  assert.equal(state.items[0].recommendations[0].body, "Read the amended site plan.")
  state = ingest(state, [{ ...source, appointmentAt: undefined }])
  assert.equal(state.items[0].appointmentAt, "2030-05-03T21:00:00.000Z")
  assert.equal(state.items[0].recommendations[0].body, "Read the amended site plan.")
  apply({ operation: "complete_task", target: "1" })
  assert.equal(state.queue[0].status, "done")
  assert.equal(state.items[0].closedAt, null)
  apply({ operation: "log_activity", text: "The keys are with the installer." })
  assert.ok(state.items[0].activity.some(({ text }) => text.includes("keys are with")))
  apply({ operation: "mark_item_done" })
  assert.ok(state.items[0].closedAt)
  assert.equal(state.items[1].closedAt, null)
})

test("source reviews use the inbox's enabled sources and keep the latest request for a review worker", () => {
  const initial = ingest(empty, [first])
  const sourceCoverage = { outlook: { enabled: true, advice: "Use the fixture browser profile." }, gmail: { enabled: false, advice: "Do not include this." } }
  const state = addContextReply({ ...initial, sourceCoverage }, initial.items[0], { body: "Check for a fresh Outlook reply." }, { coordinator: true })
  const [item] = state.items
  const message = item.replies.at(-1)
  const prompt = coordinatorPrompt(item, [], message.body, sourceCoverage)
  assert.match(prompt, /Use the fixture browser profile/)
  assert.doesNotMatch(prompt, /Do not include this/)
  const respond = (target) => applyCoordinatorResult(state, item, message.id, [], { operation: "request_review", target, reply: "Review requested." })
  assert.throws(() => respond("gmail"), /Enable the source/)
  const updated = respond("outlook")
  assert.ok(updated.scans.requestedAt)
  assert.equal(pendingContextReply(updated.items[0]).reviewSource, "outlook")
  assert.equal(updated.items[0].closedAt, null)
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
  const folder = mkdtempSync(join(tmpdir(), "coop-test-"))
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

test("named inboxes isolate work and orchestrators while preserving shared connections across reloads", () => {
  const folder = mkdtempSync(join(tmpdir(), "coop-inboxes-"))
  const connections = { chatgpt: { enabled: true, checkedAt: "2026-11-26T07:00:00Z", error: null } }
  const orchestrator = { provider: "chatgpt", mode: "new", sessionId: null }
  let store = openStore(folder, { items: [first], connections, agentsPaused: true })
  try {
    let inboxes = openInboxes(store)
    assert.deepEqual(inboxes.list(), [{ id: "personal", name: "Personal" }])
    assert.deepEqual(inboxes.create("Example Studio"), { id: "example-studio", name: "Example Studio" })
    assert.throws(() => inboxes.create(" example studio "), /already has that name/)
    assert.equal(inboxes.get("missing"), null)
    assert.deepEqual(inboxes.get("example-studio").get().items, [])
    inboxes.update("personal", { color: "#982C52" })
    inboxes.update("example-studio", { color: "#6352b1" })
    inboxes.update("example-studio", { name: "Studio" })
    assert.throws(() => inboxes.update("personal", { color: "invalid" }), /valid colour/)

    const studio = inboxes.get("example-studio")
    const studioState = studio.get()
    studio.save({ ...studioState, items: [{ ...first, title: "Studio case" }], queue: [{ itemId: first.id }],
      guidance: [{ scope: "Studio guidance" }], settings: { ...studioState.settings, minutes: 90 }, orchestrator }, "Fixture review")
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
    assert.deepEqual(restored.orchestrator, orchestrator)
    assert.equal(inboxes.get().get().orchestrator, undefined)
    assert.equal(inboxes.get().get().connections, undefined)
    assert.equal(inboxes.get().get().agentsPaused, undefined)
    assert.deepEqual(store.get().connections, connections)
    assert.equal(store.get().agentsPaused, true)
    assert.deepEqual(inboxes.get().get().queue, [])
    assert.equal(inboxes.get().get().guidance, undefined)
    assert.equal(inboxes.get().get().inboxes, undefined)
    assert.equal(inboxes.get().get().personalColor, undefined)
    assert.deepEqual(inboxes.list(), [{ id: "personal", name: "Personal", color: "#982c52" },
      { id: "example-studio", name: "Studio", color: "#6352b1" }])
  } finally {
    store.close()
    rmSync(folder, { recursive: true, force: true })
  }
})

test("moving folders under Clients preserves their subtree and rejects invalid parents", () => {
  const items = [{ id: "brief", folderId: "studio" }, { id: "references", folderId: "album" }, { id: "files", folderId: "shared" }]
  const queue = [{ id: "review", itemId: "files" }]
  let data = { items, queue, folders: [
    { id: "clients", name: "Clients" }, { id: "studio", name: "Studio", color: "#79c79b" }, { id: "shared", name: "Shared" },
    { id: "album", name: "Album", parentId: "studio" }, { id: "other-shared", name: "shared", parentId: "studio" },
  ] }
  const inbox = { get: () => data, save: (next) => { data = next } }
  saveFolder(inbox, "studio", { parentId: "clients" })
  saveFolder(inbox, "shared", { parentId: "clients" })
  assert.deepEqual(folderPaths(data.folders).map(({ path }) => path), [
    "Clients", "Clients / Studio", "Clients / Studio / Album", "Clients / Studio / shared", "Clients / Shared",
  ])
  assert.equal(data.items, items)
  assert.equal(data.queue, queue)
  assert.equal(data.folders.find(({ id }) => id === "studio").color, "#79c79b")
  const saved = data
  assert.throws(() => saveFolder(inbox, "clients", { parentId: "album" }), /outside this folder/)
  assert.throws(() => saveFolder(inbox, "shared", { parentId: "shared" }), /outside this folder/)
  assert.throws(() => saveFolder(inbox, "shared", { parentId: "studio" }), /already has that name here/)
  assert.throws(() => saveFolder(inbox, "shared", { parentId: "missing" }), /folder in this inbox/)
  assert.equal(data, saved)
  assert.equal(saveFolder(inbox, "shared", { name: "Resources" }).parentId, "clients")
  assert.equal(saveFolder(inbox, "shared", { parentId: null }).parentId, undefined)
})
