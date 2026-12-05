import assert from "node:assert/strict"
import test from "node:test"
import { applyCoordinatorResult } from "./coordinator.js"
import { applyInboxResult } from "./inbox-coordinator.js"
import { backfillUnread, clearUnread, markItemUnread, trackUnread } from "./unread.js"
import { manualUnreadPrefix } from "../shared/item-actions.js"

test("unread markers track item and task changes without marking a previously loaded inbox unread", () => {
  const existing = { id: "existing", title: "Existing item" }
  const initial = { items: [existing], queue: [] }
  assert.equal(trackUnread(initial, initial).unreadItems, undefined)

  const added = { id: "new", title: "New item" }
  const first = trackUnread(initial, { ...initial, items: [existing, added] })
  const firstVersion = first.unreadItems.new
  assert.ok(firstVersion)
  assert.equal(first.unreadItems.existing, undefined)

  const read = trackUnread(first, { ...first, unreadItems: {} })
  assert.equal(read.unreadItems.new, undefined)
  const same = trackUnread(read, { ...read, items: read.items.map((item) => ({ ...item })) })
  assert.deepEqual(same.unreadItems, {})

  const changed = trackUnread(read, { ...read, items: [existing, { ...added, title: "Updated item" }] })
  assert.ok(changed.unreadItems.new)
  assert.notEqual(changed.unreadItems.new, firstVersion)
  const result = trackUnread(changed, { ...changed, queue: [{ id: "investigation", itemId: existing.id, status: "done" }] })
  assert.ok(result.unreadItems.existing)
  assert.equal(result.unreadItems.new, changed.unreadItems.new)
})

test("items with the same ID keep independent unread markers across inboxes", () => {
  const item = { id: "same", title: "Fixture" }
  const initial = { items: [item], queue: [], inboxes: [{ id: "studio", state: { items: [item], queue: [] } }] }
  const updated = trackUnread(initial, { ...initial,
    inboxes: [{ id: "studio", state: { items: [{ ...item, title: "Studio update" }], queue: [] } }] })
  assert.equal(updated.unreadItems, undefined)
  const studio = updated.inboxes[0]
  assert.ok(studio.state.unreadItems.same)
  const deleted = { ...updated, inboxes: [], deletedInboxes: [studio] }
  const restored = trackUnread(deleted, { ...deleted, inboxes: [studio], deletedInboxes: [] })
  assert.equal(restored.inboxes[0].state.unreadItems.same, studio.state.unreadItems.same)
})

test("the unread backfill marks existing open items once across inboxes", () => {
  const open = { id: "open" }
  const done = { id: "done", closedAt: "2026-12-05T12:00:00Z" }
  const dismissed = { ...done, id: "dismissed", closedBy: "dismissed" }
  const initial = { items: [open, done, dismissed], queue: [], unreadItems: { done: "current" },
    inboxes: [{ id: "studio", state: { items: [open, done, dismissed], queue: [] } }],
    deletedInboxes: [{ id: "archive", state: { items: [open, done], queue: [] } }] }
  const backfilled = backfillUnread(initial)
  assert.ok(backfilled.unreadItems.open)
  assert.equal(backfilled.unreadItems.done, "current")
  assert.equal(backfilled.unreadItems.dismissed, undefined)
  assert.deepEqual(Object.keys(backfilled.inboxes[0].state.unreadItems), ["open"])
  assert.deepEqual(Object.keys(backfilled.deletedInboxes[0].state.unreadItems), ["open"])

  const read = { ...backfilled, unreadItems: { done: "current" } }
  assert.equal(backfillUnread(read), read)
})

test("a manual unread mark survives a dismissal or another item update", () => {
  const item = { id: "item", title: "Fixture" }
  const marked = markItemUnread({ items: [item], queue: [] }, item.id)
  const version = marked.unreadItems[item.id]
  assert.ok(version.startsWith(manualUnreadPrefix))
  const dismissed = { ...item, closedBy: "dismissed" }
  const updated = trackUnread(marked, { ...marked, items: [dismissed] })
  assert.ok(updated.unreadItems[item.id].startsWith(manualUnreadPrefix))
  assert.notEqual(updated.unreadItems[item.id], version)
})

test("the thread and inbox coordinators can mark an item unread while preserving its status", () => {
  const item = { id: "item", title: "Fixture", closedAt: "2026-12-05T12:00:00Z", replies: [{ id: "request" }] }
  const initial = { items: [item], queue: [], inboxMessages: [{ id: "inbox-request" }] }
  const response = { operation: "mark_item_unread", target: item.id, reply: "Marked unread." }
  const thread = trackUnread(initial, applyCoordinatorResult(initial, item, "request", [], response))
  assert.ok(thread.unreadItems[item.id].startsWith(manualUnreadPrefix))
  assert.equal(thread.items[0].closedAt, item.closedAt)
  assert.equal(thread.items[0].replies[0].agentReply, response.reply)

  const inbox = trackUnread(initial, applyInboxResult(initial, "inbox-request", response, initial))
  assert.ok(inbox.unreadItems[item.id].startsWith(manualUnreadPrefix))
  assert.equal(inbox.items[0], item)
  assert.equal(inbox.inboxMessages[0].itemId, item.id)
})

test("unread activity accumulates unseen entries, while a manual mark suppresses the divider", () => {
  const reply = { id: "question", date: "2026-12-05T12:00:00Z", body: "What changed?" }
  const item = { id: "item", replies: [reply] }
  const initial = { items: [item], queue: [] }
  const answered = { ...item, replies: [{ ...reply, agentReply: "Checked the options.", agentReplyAt: "2026-12-05T12:01:00Z" }] }
  const first = trackUnread(initial, { ...initial, items: [answered] })
  assert.deepEqual(first.unreadActivity.item, ["agent-reply:question"])
  const updated = { ...answered, activity: [{ id: "change", text: "Task timing updated by coop: Choose a date", date: "2026-12-05T12:02:00Z" }] }
  const second = trackUnread(first, { ...first, items: [updated] })
  assert.deepEqual(second.unreadActivity.item, ["agent-reply:question", "activity:change"])
  assert.deepEqual(clearUnread(second, item.id).unreadActivity, {})

  const manual = markItemUnread(first, item.id)
  const later = trackUnread(manual, { ...manual, items: [updated] })
  assert.ok(later.unreadItems.item.startsWith(manualUnreadPrefix))
  assert.deepEqual(later.unreadActivity, {})
})
