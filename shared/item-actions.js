import { nextFollowUp } from "./follow-ups.js"

const activeStatuses = new Set(["approved", "ready", "scheduled", "claimed"])
const finishedStatuses = new Set(["done", "expired", "skipped", "needs-review"])

export const manualUnreadPrefix = "manual:"
export const isActiveAction = (action) => activeStatuses.has(action.status)
export const awaitsDeployment = (action) => ["awaiting-deploy", "awaiting-backend-deploy"].includes(action?.delegation?.release?.status)
export const needsDeployment = (action) => action?.kind === "task" && awaitsDeployment(action) &&
  (action.status === "needs-review" || action.delegation.release.deploying) && !action.delegation.review && !action.delegation.release.resolution
export const needsDelegationReview = (action) => action?.kind === "task" && action.status === "needs-review" &&
  Boolean(action.delegation && !action.delegation.retryable && !action.delegation.review && !awaitsDeployment(action))

export const legacyHandoffFailure = (action) => action.delegation?.route === "subagent" &&
  action.result === "Codex did not confirm a subagent handoff."

export function delegationReviewReason(action) {
  const legacy = legacyHandoffFailure(action)
  if (action.result && !legacy && action.result !== "Codex finished its turn. Review the result below.") return action.result
  const message = action.delegation.events?.findLast(({ type }) => type === "message")?.text
  const heading = /^\s*(?:\*\*)?(?:review needed|remaining checks?|still to verify)\s*(?::\s*(?:\*\*)?|\*\*\s*:)\s*(.*)/im
  const named = message?.match(heading)?.[1]?.trim()
  const verification = message?.trim().split(/\n\s*\n/).findLast((paragraph) => /\b(?:remains? (?:for|to)|still (?:need|needs|to)|could not verify|not (?:tested|verified))\b/i.test(paragraph))
  const reason = named || verification || "Review the output and verification in the chat."
  const lostFiles = legacy && !action.delegation.artifacts?.length && message?.includes("/coop-subagent-")
  return lostFiles ? `This run used temporary file links. A new run can attach the files privately.\n\n${reason.slice(0, 650)}` : reason.slice(0, 800)
}
export const isUpcomingTask = (task, at = Date.now()) => Date.parse(task.availableAt) > at
export const actionRecommendationId = (action) => action.recommendationId || action.kind
export const proposalContentKey = (entry) => JSON.stringify([entry.id, entry.kind, entry.title, entry.recipient || "", entry.body, entry.schedule])
export const itemThemes = (item) => [...new Set([item.overrides?.theme ?? item.theme, ...(item.themes ?? [])].filter(Boolean))]

// Older inboxes have no assignee metadata. Recognize a few unambiguous physical instructions.
const physicalWork = /^(?:(?:dig (?:up|out)|uproot)\b.*\b(?:ferns?|plants?|shrubs?|trees?|roots?|weeds?|soil|garden)\b|(?:clear(?: and level)?|level|prepare)\s+(?:the\s+)?(?:area|spot|ground|site)\b.*\b(?:outdoor unit|precast pad|installation|garden|shed)\b|(?:pack|bring)\s+(?:your\s+|the\s+)?(?:photo id|passport|keys)\b|(?:mow|weed|prune)\s+(?:the\s+)?(?:lawn|garden|hedge|trees?)\b)/i

export function requiresHuman(entry) {
  if (entry.kind !== "task") return false
  if (typeof entry.requiresHuman === "boolean") return entry.requiresHuman
  return [entry.title, entry.body].some((value) => physicalWork.test(value?.trim() || ""))
}

export function dismissedProposal(item, entry) {
  const dismissals = entry.kind === "reply" ? item.dismissedDrafts : item.dismissedTasks
  return dismissals?.findLast((dismissal) => dismissal.id === entry.id && (dismissal.basis === entry.basis ||
    item.proposalHistory?.some((previous) => previous.basis === dismissal.basis && proposalContentKey(previous) === proposalContentKey(entry))))
}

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

export function canDelegateQueuedTask(item, action) {
  return !item.closedAt && action?.kind === "task" && ["approved", "ready"].includes(action.status) &&
    (!action.delegation || action.delegation.route === "queue") && !action.schedule && !isUpcomingTask(action) && !requiresHuman(action) &&
    (!action.recommendationId || isCurrentAction(item, action))
}

export function itemDeadline(item, actionable) {
  return [item.overrides?.due ?? item.due, ...actionable.map((task) => task.dueAt)].filter(Boolean).sort()[0] || ""
}

export function pendingRecommendations(item, queue, at = Date.now()) {
  if (pendingContextReply(item)) return []
  return itemRecommendations(item).flatMap((entry) => {
    if (dismissedProposal(item, entry) || item.cosideCompleted?.includes(entry.id)) return []
    if (entry.schedule && !nextFollowUp(entry.schedule, at)) return []
    const attempts = queue.filter((action) => action.itemId === item.id && actionRecommendationId(action) === entry.id)
    if (attempts.some(isActiveAction)) return []
    const last = attempts.findLast((action) => finishedStatuses.has(action.status) && (action.basis === entry.basis ||
      (action.status === "needs-review" && action.delegation && !action.delegation.retryable &&
        item.proposalHistory?.some((old) => old.basis === action.basis && proposalContentKey(old) === proposalContentKey(entry)))))
    if (!last) return [entry]
    if (last.kind === "reply" && last.status === "needs-review") return [{ ...entry, body: last.body, retryActionId: last.id }]
    if (last.delegation?.retryable && last.status === "needs-review") return [{ ...entry, retryActionId: last.id }]
    return []
  })
}

export function hasItemActions(item, queue) {
  return Boolean(pendingContextReply(item) || itemRecommendations(item).length || item.subtasks?.length ||
    queue.some((action) => action.itemId === item.id && action.status !== "cancelled"))
}
