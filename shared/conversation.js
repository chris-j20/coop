import { actionRecommendationId, itemRecommendations } from "./item-actions.js"

export const proposalKey = (entry) => `${entry.id}:${entry.basis}`
const reviewEvent = /^(Reviewed by agent|Reviewed your reply|Draft prepared by agent|Source evidence updated|Enriched by agent)$/
const actionEvent = /^(Reply approved and queued|Agent task approved and queued|Follow-up scheduled|Action done manually|Agent completed approved action|Agent completed scheduled check|Agent skipped the action|Agent returned action for review)(?::|$)/

export function proposalVersions(item, at) {
  const history = item.proposalHistory || []
  const recorded = new Set(history.map(proposalKey))
  const proposedAt = at || item.activity?.find((event) => reviewEvent.test(event.text))?.date
    || item.activity?.at(-1)?.date || item.messages?.at(-1)?.date || ""
  return [...history, ...itemRecommendations(item).filter((entry) => !recorded.has(proposalKey(entry))).map((entry) => ({ ...entry, proposedAt }))]
}

export function conversationEntries(item, actions, pending) {
  const pendingByKey = new Map(pending.map((entry) => [proposalKey(entry), entry]))
  const events = []
  const add = (type, id, at, value, sortAt = at) => events.push({ type, id: `${type}:${id}`, at: at || "", sortAt: sortAt || "", value })
  const reviewedAt = item.activity?.findLast((event) => reviewEvent.test(event.text))?.date || item.activity?.at(-1)?.date
  const versions = proposalVersions(item)

  for (const message of item.messages || []) add("source", message.id, message.date, message)
  if (item.findings?.length) add("investigation", item.id, item.findingsAt || reviewedAt, item.findings)
  if (item.subtasks?.length) add("subtasks", item.id, item.subtasksAt || reviewedAt, item.subtasks)
  if (item.closedBy === "source" && item.resolution?.quote) add("resolution", item.id, item.closedAt, item.resolution.quote)
  for (const event of item.activity || []) {
    if ((reviewEvent.test(event.text) && (versions.length || item.findings?.length)) ||
      (actions.length && (actionEvent.test(event.text) || event.text.startsWith("Demo "))) ||
      (item.replies?.length && event.text === "Context added by you") ||
      (item.replies?.some((reply) => reply.agentReply) && event.text === "Reviewed your reply")) continue
    add("activity", event.id, event.date, event.text)
  }

  for (const reply of item.replies || []) {
    add("reply", reply.id, reply.date, reply)
    if (reply.agentReply) {
      const reviewAt = reply.agentReplyAt || item.activity?.findLast((event) => event.text === "Reviewed your reply" && event.date >= reply.date)?.date
      add("agent-reply", reply.id, reviewAt || reply.date, reply.agentReply)
    }
  }
  for (const action of actions) {
    if (action.assignedTo !== "user") add("approval", action.id, action.date, action)
    for (const run of action.runs || []) add("outcome", `${action.id}:${run.scheduledAt}`, run.finishedAt, { ...run, title: action.title })
    if ((!action.runs?.length && (action.result || action.finishedAt)) || action.status === "cancelled" || action.completedBy === "user") {
      add("outcome", action.id, action.finishedAt, action, action.finishedAt || action.date)
    }
  }
  if (item.result && !actions.some((action) => action.result === item.result || action.runs?.some((run) => run.result === item.result))) {
    add("outcome", "legacy", item.activity?.[0]?.date, { result: item.result })
  }
  const latestEventAt = [
    ...events.map((entry) => entry.sortAt),
    ...versions.filter((entry) => !pendingByKey.has(proposalKey(entry))).map((entry) => entry.proposedAt),
  ].reduce((latest, at) => at > latest ? at : latest, "")
  const controls = []
  for (const version of versions) {
    const key = proposalKey(version)
    const current = pendingByKey.get(key)
    const seenInHistory = !current || current.retryActionId || version.proposedAt < latestEventAt
    if (seenInHistory) add("proposal", key, version.proposedAt, { entry: version, editable: false })
    if (current) controls.push({
      type: current.retryActionId ? "retry" : "proposal", id: `control:${current.retryActionId || key}`,
      at: seenInHistory ? "" : version.proposedAt, value: { entry: current, editable: true },
    })
  }
  const timeline = []
  for (const event of events.sort((a, b) => a.sortAt.localeCompare(b.sortAt))) {
    const previous = timeline.at(-1)
    const proposal = event.type === "proposal" ? event : previous
    const approval = event.type === "proposal" ? previous : event
    // Connect adjacent entries so an assignment stays in order with the rest of the conversation.
    if (proposal?.type === "proposal" && approval?.type === "approval" && proposal.value.entry.kind === "reply" && !proposal.value.assignment &&
      approval.sortAt >= proposal.sortAt && actionRecommendationId(approval.value) === proposal.value.entry.id && approval.value.basis === proposal.value.entry.basis) {
      timeline[timeline.length - 1] = { ...proposal, value: { ...proposal.value, assignment: { action: approval.value, at: approval.at } } }
    } else timeline.push(event)
  }
  return [...timeline, ...controls.sort((a, b) => a.at.localeCompare(b.at))]
}
