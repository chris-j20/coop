import { randomUUID } from "node:crypto"
import { conversationEntries } from "../shared/conversation.js"
import { manualUnreadPrefix, pendingRecommendations } from "../shared/item-actions.js"

const differs = (previous, next) => previous !== next && JSON.stringify(previous) !== JSON.stringify(next)

function backfillInbox(state) {
  const unreadItems = { ...state.unreadItems }
  for (const { id, closedAt } of state.items) {
    if (!closedAt && !Object.hasOwn(unreadItems, id)) unreadItems[id] = randomUUID()
  }
  return { ...state, unreadItems }
}

export function backfillUnread(state) {
  if (state.unreadBackfilled) return state
  const backfillInboxes = (inboxes) => inboxes.map((inbox) => ({ ...inbox, state: backfillInbox(inbox.state) }))
  return { ...backfillInbox(state), unreadBackfilled: true,
    ...(state.inboxes && { inboxes: backfillInboxes(state.inboxes) }),
    ...(state.deletedInboxes && { deletedInboxes: backfillInboxes(state.deletedInboxes) }) }
}

export function markItemUnread(state, id) {
  return { ...clearUnread(state, id), unreadItems: { ...state.unreadItems, [id]: manualUnreadPrefix + randomUUID() } }
}

export function clearUnread(state, id) {
  const unreadItems = { ...state.unreadItems }
  const unreadActivity = { ...state.unreadActivity }
  delete unreadItems[id]
  delete unreadActivity[id]
  return { ...state, unreadItems, unreadActivity }
}

function activityEntries(item, queue) {
  if (!item) return []
  const actions = queue.filter(({ itemId }) => itemId === item.id)
  const pending = item.closedAt ? [] : pendingRecommendations(item, actions)
  return conversationEntries(item, actions, pending).flatMap((entry) => {
    if (entry.outstanding || entry.type.startsWith("delegate-") ||
      (entry.type === "proposal" && !entry.value.editable && !entry.value.dismissal)) return []
    if (entry.type !== "reply") return [entry]
    // The coordinator's answer is its own entry, even though it shares the stored reply.
    const { body, attachments, unresolved } = entry.value
    return [{ ...entry, value: { body, attachments, unresolved } }]
  })
}

function trackInboxItems(previous, next) {
  if (previous?.items === next.items && previous?.queue === next.queue) return next

  const previousItems = new Map((previous?.items ?? []).map((item) => [item.id, item]))
  const previousActions = new Map((previous?.queue ?? []).map((action) => [action.id, action]))
  const updated = new Set()
  for (const action of next.queue ?? []) {
    if (differs(previousActions.get(action.id), action)) updated.add(action.itemId)
    previousActions.delete(action.id)
  }
  for (const action of previousActions.values()) updated.add(action.itemId)

  const unread = new Map(Object.entries(next.unreadItems ?? {}))
  const unreadActivity = { ...next.unreadActivity }
  const initialSize = unread.size
  const itemIds = new Set((next.items ?? []).map(({ id }) => id))
  for (const id of unread.keys()) {
    if (itemIds.has(id)) continue
    unread.delete(id)
    delete unreadActivity[id]
  }
  let changed = unread.size !== initialSize
  for (const item of next.items ?? []) {
    const before = previousItems.get(item.id)
    if (!updated.has(item.id) && !differs(before, item)) continue
    const version = unread.get(item.id)
    const prefix = version?.startsWith(manualUnreadPrefix) ? manualUnreadPrefix : ""
    unread.set(item.id, prefix + randomUUID())
    if (!prefix) {
      const previousEntries = new Map(activityEntries(before, previous?.queue ?? []).map((entry) => [entry.id, entry]))
      const unviewed = new Set(unreadActivity[item.id])
      const ids = activityEntries(item, next.queue ?? []).filter((entry) => unviewed.has(entry.id) || differs(previousEntries.get(entry.id), entry))
        .map(({ id }) => id)
      if (ids.length) unreadActivity[item.id] = ids
      else delete unreadActivity[item.id]
    }
    changed = true
  }
  return changed ? { ...next, unreadItems: Object.fromEntries(unread), unreadActivity } : next
}

export function trackUnread(previous, next) {
  const personal = trackInboxItems(previous, next)
  if (previous.inboxes === next.inboxes || !next.inboxes) return personal
  const prior = new Map([...(previous.deletedInboxes ?? []), ...(previous.inboxes ?? [])].map((inbox) => [inbox.id, inbox.state]))
  const inboxes = next.inboxes.map((inbox) => {
    const state = trackInboxItems(prior.get(inbox.id), inbox.state)
    return state === inbox.state ? inbox : { ...inbox, state }
  })
  return inboxes.some((inbox, index) => inbox !== next.inboxes[index]) ? { ...personal, inboxes } : personal
}
