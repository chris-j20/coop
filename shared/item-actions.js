import { nextFollowUp } from "./follow-ups.js"

const activeStatuses = new Set(["approved", "ready", "scheduled", "claimed"])
const finishedStatuses = new Set(["done", "expired", "skipped", "needs-review"])

export const isActiveAction = (action) => activeStatuses.has(action.status)
export const actionRecommendationId = (action) => action.recommendationId || action.kind

export function pendingContextReply(item) {
  const reply = item.replies?.at(-1)
  return reply?.id !== item.reviewedReplyId ? reply : undefined
}

export function itemRecommendations(item) {
  if (item.recommendations) return item.recommendations
  const legacy = []
  if (item.draft) legacy.push({ id: "reply", kind: "reply", title: "Draft reply", recipient: item.recipient, body: item.draft, basis: item.basis })
  if (item.proposal) legacy.push({ id: "task", kind: "task", title: "", recipient: "", body: item.proposal, basis: item.basis })
  return legacy
}

export function isCurrentAction(item, action) {
  return !pendingContextReply(item) && itemRecommendations(item).some((entry) => entry.id === actionRecommendationId(action) && entry.basis === action.basis)
}

export function pendingRecommendations(item, queue, at = Date.now()) {
  if (pendingContextReply(item)) return []
  return itemRecommendations(item).flatMap((entry) => {
    if (entry.schedule && !nextFollowUp(entry.schedule, at)) return []
    const attempts = queue.filter((action) => action.itemId === item.id && actionRecommendationId(action) === entry.id)
    if (attempts.some(isActiveAction)) return []
    const last = attempts.findLast((action) => action.basis === entry.basis && finishedStatuses.has(action.status))
    if (!last) return [entry]
    if (last.kind === "reply" && last.status === "needs-review") return [{ ...entry, body: last.body, retryActionId: last.id }]
    return []
  })
}

export function hasItemActions(item, queue) {
  return Boolean(pendingContextReply(item) || itemRecommendations(item).length || item.subtasks?.length ||
    queue.some((action) => action.itemId === item.id && action.status !== "cancelled"))
}
