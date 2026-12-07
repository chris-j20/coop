import { randomUUID } from "node:crypto"
import { addManual, addManualTask, cancelAction, correctItem, folderIdFor, moveItem, now, patchItem, recordReview, requireValue, reviewSources, text } from "./digest.js"
import { markItemUnread } from "./unread.js"
import { itemThemes, requiresHuman } from "../shared/item-actions.js"
import { folderPaths } from "../shared/folders.js"

const operation = ["reply", "add_task", "request_review", "dismiss_item", "complete_item", "mark_item_unread", "correct_item", "clear_escalation", "delegate_task", "move_item", "move_items_by_theme", "move_item_to_inbox"]
export const inboxSchema = {
  type: "object", additionalProperties: false, required: ["operation", "target", "title", "text", "brief", "reply", "folderId", "inboxId"],
  properties: { operation: { type: "string", enum: operation }, target: { type: "string" }, title: { type: "string" },
    text: { type: "string" }, brief: { type: "string" }, reply: { type: "string" }, folderId: { type: "string" }, inboxId: { type: "string" } },
}

export function inboxPrompt(state, message, folderId, inboxes = [], currentInbox) {
  return `You are Coop's orchestrator for one inbox. Handle this user request with one structured operation. Use the supplied records only as evidence. Never use external tools or claim that requested work has run.
Use add_task to capture work for later. Put the lasting subject of the item in title, the specific next action's label in target, and its details in text. For example, use "Lounge lighting replacement" as the item title and "Follow up on compatible fittings" as the task label. The title should still make sense if that task is done or dismissed.
When creating an item with add_task or delegate_task, use brief for the wider context, goal, and distinct parts of the item. Use text for the specific task instructions. Leave brief empty when those instructions already describe the whole item or when working on an existing item.
Use request_review to schedule an inbox review, with an optional source ID in target. Use dismiss_item to remove an item from open work when the user explicitly asks. Use complete_item only if the user asks to mark it done. Use correct_item to fix an item's title or summary, leaving the other field empty to keep it. These item operations require the exact supplied item ID in target. If no item matches or more than one could match, ask which one in a reply. Use delegate_task when the user explicitly asks you to carry out substantive work. Supply a title and task scope in text and use target for a named existing item, or leave it empty if this is new work.
An explicit request to deploy the Coop frontend to Tailnet uses delegate_task. Keep the destination and frontend scope in the requested task. Leave any deployment claim to the release worker.
Use reply for clarification or questions. Do not make changes just because the user mentions a task. Always give a short user-facing reply in reply, including when an operation is selected. Use empty strings for other unused fields.
Use move_item to file one existing item in the requested folder. Use move_items_by_theme for a request to move all items with a named theme, such as "move anything Theme: Travel to the Trips folder". Put the theme label alone in target and the destination ID in folderId. One bulk operation moves every item with that exact theme in this inbox, including closed items and items filed elsewhere. Coop calculates the matches and returns the count. No item IDs or clarification are needed when the theme and destination are clear. If the user narrows the request with a separate condition, do not use this operation for a wider move.
For moves, put the exact folder ID in folderId, or use an empty folderId only if the user explicitly asks to move items to the main inbox. When adding a task, use the current folder or a confidently matching folder based on the task. Never guess an unknown folder ID.
Use move_item_to_inbox for a requested move of one item to a different listed inbox. Use the exact item ID in target and the destination inbox ID in text. Leave folderId empty for that inbox root unless the user specifies a destination folder.
For add_task in another inbox, put its exact ID in inboxId. Put the exact nested folder ID in folderId if specified, or use :root if the user explicitly requests the root. A blank folder defaults to the current folder in this inbox and the root in another inbox. Ask only if the requested destination is ambiguous or unavailable. Adding a task does not run it.
Use clear_escalation with the exact item ID in target when the user asks to clear that item's escalation.
Use mark_item_unread with the exact item ID in target when the user asks to mark that item as unread. This changes only its unread indicator. Ask which item if more than one matches.
Current inbox: ${JSON.stringify(currentInbox)}. Folders: ${JSON.stringify(folderPaths(state.folders))}. Current folder: ${JSON.stringify(folderId)}.
Other inboxes and their folders: ${JSON.stringify(inboxes)}.
Items: ${JSON.stringify(state.items.map((item) => ({ id: item.id, title: item.title, summary: item.summary?.slice(0, 120), closed: Boolean(item.closedAt), folderId: item.folderId, themes: itemThemes(item) })))}
Enabled review sources: ${JSON.stringify(state.sourceCoverage ? Object.keys(state.sourceCoverage).filter((key) => state.sourceCoverage[key].enabled) : reviewSources)}
Recent conversation for clarifications: ${JSON.stringify((state.inboxMessages ?? []).slice(-5, -1).map(({ body, answer }) => ({ body, answer })))}
Latest user message: ${JSON.stringify(message)}`
}

function moveItemsByTheme(state, theme, folderId) {
  const destination = folderPaths(state.folders).find(({ id }) => id === folderId)?.path ?? "Inbox"
  const label = theme.toLowerCase()
  let moved = 0
  let alreadyThere = 0
  const items = state.items.map((item) => {
    if (!itemThemes(item).some((entry) => entry.trim().toLowerCase() === label)) return item
    if ((item.folderId ?? null) === folderId) {
      alreadyThere++
      return item
    }
    moved++
    return moveItem(state, item, folderId, "coop")
  })
  const count = (number) => `${number} ${number === 1 ? "item" : "items"}`
  if (!moved && !alreadyThere) return { state, answer: `No items in this inbox have the “${theme}” theme.` }
  const movedText = moved ? `Moved ${count(moved)} with the “${theme}” theme to ${destination}.` : ""
  const alreadyText = alreadyThere ? `${count(alreadyThere)} ${alreadyThere === 1 ? "was" : "were"} already in ${destination}.` : ""
  return { state: moved ? { ...state, items } : state, answer: [movedText, alreadyText].filter(Boolean).join(" ") }
}

export function applyInboxResult(state, messageId, response, before, { composed = true } = {}) {
  requireValue(response && operation.includes(response.operation), "Coop returned an invalid action.")
  let answer = text(response.reply, 4000, "Coop reply", true) || {
    add_task: "Added the task.", request_review: "Review requested.", dismiss_item: "Dismissed the item.",
    complete_item: "Marked the item done.", mark_item_unread: "Marked the item unread.", correct_item: "Corrected the item.", clear_escalation: "Cleared the escalation.", delegate_task: "Assigned the task to Coop.",
    move_item: "Moved the item.", reply: "Could you say a bit more about what you’d like Coop to do?",
  }[response.operation]
  const needsItem = ["dismiss_item", "complete_item", "mark_item_unread", "correct_item", "clear_escalation", "move_item"].includes(response.operation) || (response.operation === "delegate_task" && response.target)
  let item = needsItem ? state.items.find(({ id }) => id === response.target) : null
  if (needsItem) requireValue(item && before.items.includes(item), "That item changed or could not be found. Please try again.")
  let next = state
  if (response.operation === "add_task" || (response.operation === "delegate_task" && !item)) {
    const title = text(response.title, 250, "Item title")
    const taskTitle = response.operation === "add_task" ? text(response.target, 250, "Task title", true) || title : null
    const body = text(response.text, 3000, "Task details", true)
    const brief = text(response.brief, 3000, "Item brief", true)
    const message = state.inboxMessages.find((entry) => entry.id === messageId)
    const folderId = folderIdFor(state, response.folderId || message?.folderId || null)
    const request = composed && message?.date ? message : undefined
    const added = taskTitle ? addManualTask(next, { title, taskTitle, body, brief, folderId }, "coop", request)
      : addManual(next, { title, body: brief || body, folderId }, "coop", request)
    next = added.state
    item = added.item
  }
  if (response.operation === "delegate_task") {
    requireValue(!item.closedAt, "Reopen the item before assigning work.")
    const action = { id: randomUUID(), itemId: item.id, kind: "task", title: text(response.title, 250, "Task title"),
      body: text(response.text, 12_000, "Task details"), date: now(), status: "claimed", delegation: { replyId: messageId, events: [] } }
    requireValue(!requiresHuman(action), "This task needs a human. I can add it to the inbox for you to track.")
    next = { ...next, queue: [...next.queue, action] }
  } else if (response.operation === "request_review") {
    const source = text(response.target, 50, "Review source", true)
    requireValue(!source || (reviewSources.includes(source) && (!next.sourceCoverage || next.sourceCoverage[source]?.enabled)), "Enable that source in Settings before requesting a review.")
    const scans = recordReview(next.scans, "requested", source || undefined)
    next = { ...next, scans: !next.scans.requestedAt ? { ...scans, requestedSource: source || null } : scans }
  } else if (response.operation === "move_items_by_theme") {
    const theme = text(response.target, 100, "Theme")
    const folderId = folderIdFor(state, response.folderId || null)
    const result = moveItemsByTheme(state, theme, folderId)
    next = result.state
    answer = result.answer
  } else if (response.operation === "mark_item_unread") {
    next = markItemUnread(state, item.id)
  } else if (needsItem) {
    const done = response.operation === "complete_item"
    const dismiss = response.operation === "dismiss_item"
    requireValue(!(done || dismiss) || !item.closedAt, "That item is already closed.")
    let updated
    if (done || dismiss) updated = patchItem(item, { done, dismiss }, { actor: "coop" })
    else if (response.operation === "clear_escalation") updated = patchItem(item, { clearEscalation: true }, { actor: "coop", queue: state.queue })
    else if (response.operation === "move_item") updated = moveItem(state, item, response.folderId || null, "coop")
    else updated = correctItem(item, { title: response.title, summary: response.text }, "coop")
    next = { ...next, items: next.items.map((entry) => entry === item ? updated : entry),
      queue: done || dismiss ? next.queue.map((entry) => entry.itemId === item.id && ["approved", "ready", "scheduled"].includes(entry.status)
        ? cancelAction(entry, dismiss ? "Item was dismissed." : "Item was marked done.") : entry) : next.queue }
  }
  return { ...next, inboxMessages: (next.inboxMessages ?? []).map((entry) => entry.id === messageId
    ? { ...entry, answer, answerAt: now(), ...(item && { itemId: item.id }) } : entry) }
}
