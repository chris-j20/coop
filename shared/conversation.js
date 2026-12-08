import { actionRecommendationId, dismissedProposal, isActiveAction, itemRecommendations, proposalContentKey } from "./item-actions.js"

export const proposalKey = (entry) => `${entry.id}:${entry.basis}`
export const capturedBrief = (item) => item.openingRequest && item.messages.find(({ id, author }) => id === item.id && author === "coop")
const reviewEvent = /^(Reviewed by agent|Reviewed your reply|Draft prepared by agent|Source evidence updated|Enriched by agent)$/
const actionEvent = /^(Reply approved and queued|Agent task approved and queued|Follow-up scheduled|Action done manually|Task marked done by coop|Agent completed approved action|Agent completed scheduled check|Agent skipped the action|Agent returned action for review)(?::|$)/
const cosideCompletion = "Task marked done by Coside: "
const completedTask = (action) => action?.kind === "task" && action.status === "done" && action.completedBy === "user"

export function taskActivityParts(value) {
  const match = /^(Task (?:added|updated|timing updated|marked done|dismissed) by (?:coop|you)): (.+)$/s.exec(value)
  return match ? { title: match[2], detail: match[1] } : null
}

export function groupTaskChanges(entries) {
  const grouped = []
  let previousKey
  for (const entry of entries) {
    const { taskActivity, unread, inbox, itemId, at } = entry
    const minute = Math.floor(Date.parse(at) / 60_000)
    const key = taskActivity && Number.isFinite(minute) ? JSON.stringify([inbox?.id, itemId, taskActivity.title, minute, unread]) : null
    if (key && key === previousKey) grouped.at(-1).taskActivity.details.push(taskActivity.detail)
    else grouped.push(taskActivity ? { ...entry, taskActivity: { ...taskActivity, details: [taskActivity.detail] } } : entry)
    previousKey = key
  }
  return grouped
}

export function reviewHistory(scans) {
  if (scans.history) return scans.history
  return [scans.finishedAt && { at: scans.finishedAt, type: scans.success === false ? "failed" : "finished", summary: scans.summary },
    scans.requestedAt && { at: scans.requestedAt, type: "requested" }].filter(Boolean)
}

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
  const tasks = []
  const add = (type, id, at, value, { sortAt = at, replyId, idType = type } = {}) => events.push({ type, id: `${idType}:${id}`, at: at || "", sortAt: sortAt || "", value,
    ...(replyId && { replyId }) })
  const reviewedAt = item.activity?.findLast((event) => reviewEvent.test(event.text))?.date || item.activity?.at(-1)?.date
  const versions = new Map(proposalVersions(item).map((entry) => [proposalKey(entry), entry]))
  const cosideCompletions = new Set()
  const actionKey = (action) => proposalKey({ id: actionRecommendationId(action), basis: action.basis })
  const attempts = new Map(actions.map((action) => [actionKey(action), action]))
  const outstanding = (type, id, at, value) => tasks.push({ type, id: `${type}:${id}`, at: at || "", value })

  const brief = capturedBrief(item)
  for (const message of item.messages || []) {
    if (message === brief && message.body === item.summary) continue
    add("source", message.id, message.date, message)
  }
  const request = item.openingRequest
  if (request && !item.replies?.some(({ id }) => id === request.id)) add("opening-request", request.id, request.date, request)
  const investigations = new Map()
  for (const finding of item.findings ?? []) {
    const at = finding.recordedAt || item.findingsAt || reviewedAt || ""
    if (!investigations.has(at)) investigations.set(at, [])
    investigations.get(at).push(finding)
  }
  for (const [at, findings] of investigations) add("investigation", `${item.id}:${at}`, at, findings)
  if (item.closedBy === "source" && item.resolution?.quote) add("resolution", item.id, item.closedAt, item.resolution.quote)
  for (const event of item.activity || []) {
    if (item.cosideChat && event.text.startsWith(cosideCompletion)) {
      const title = event.text.slice(cosideCompletion.length)
      const matching = [...versions.values()].filter((task) =>
        task.id.startsWith("coside:") && task.title === title && task.proposedAt <= event.date)
      const latest = matching.at(-1)
      const task = latest && matching.every((entry) => entry.id === latest.id) ? latest : null
      if (task) cosideCompletions.add(proposalContentKey(task))
      // Keep the original activity ID so saved unread markers still resolve.
      add("task-completed", event.id, event.date, { title, body: task?.body || title }, {
        idType: "activity", replyId: event.replyId,
      })
      continue
    }
    if ((reviewEvent.test(event.text) && (versions.size || item.findings?.length)) ||
      (actions.length && (actionEvent.test(event.text) || event.text.startsWith("Demo "))) ||
      (item.replies?.length && event.text === "Context added by you") ||
      (item.replies?.some((reply) => reply.agentReply) && event.text === "Reviewed your reply")) continue
    add("activity", event.id, event.date, event.text, { replyId: event.replyId })
  }

  for (const reply of item.replies || []) {
    add("reply", reply.id, reply.date, reply)
    if (reply.agentReply) {
      const reviewAt = reply.agentReplyAt || item.activity?.findLast((event) => event.text === "Reviewed your reply" && event.date >= reply.date)?.date
      add("agent-reply", reply.id, reviewAt || reply.date, reply)
    }
  }
  for (const action of actions) {
    const represented = versions.has(actionKey(action))
    if (action.dismissal && !represented) add("task-dismissed", action.id, action.dismissal.at, { ...action.dismissal, title: action.title })
    if (action.delegation) {
      const { events, startedAt, durationMs, finishedAt } = action.delegation
      add("delegation", action.id, action.delegation.assignedAt || action.date, action, { replyId: action.delegation.replyId })
      for (const [index, entry] of events.entries()) {
        add(entry.type === "message" ? "delegate-message" : "delegate-activity", `${action.id}:${entry.id ?? index}`, entry.at, { ...entry, action })
      }
      if (action.finishedAt && (action.result || action.completedBy === "user")) {
        add("delegate-result", action.id, finishedAt || action.finishedAt, { action, startedAt, durationMs })
      }
      if (!item.closedAt && isActiveAction(action) && action.delegation.route === "queue") {
        outstanding("approval", action.id, action.date, action)
      }
      continue
    }
    if (action.dismissal) continue
    if (!represented && action.assignedTo !== "user" && !completedTask(action)) {
      if (isActiveAction(action) && action.kind !== "reply") outstanding("approval", action.id, action.date, action)
      else add("approval", action.id, action.date, action)
    }
    for (const run of action.runs || []) add("outcome", `${action.id}:${run.scheduledAt}`, run.finishedAt, { ...run, title: action.title })
    if ((!action.runs?.length && (action.result || action.finishedAt)) || action.status === "cancelled" || action.completedBy === "user") {
      if (action.kind !== "reply" || !represented || action.result) {
        add(completedTask(action) ? "task-completed" : "outcome", action.id, action.finishedAt, represented ? { ...action, draftShown: true } : action,
          { sortAt: action.finishedAt || action.date, replyId: action.replyId })
      }
    }
  }
  if (item.result && !actions.some((action) => action.result === item.result || action.runs?.some((run) => run.result === item.result))) {
    add("outcome", "legacy", item.activity?.[0]?.date, { result: item.result })
  }
  const subtasks = item.subtasks?.filter((task) => !task.dismissal)
  if (subtasks?.length) outstanding("subtasks", item.id, "", subtasks)
  for (const task of item.subtasks ?? []) {
    if (task.dismissal) add("task-dismissed", task.id, task.dismissal.at, { ...task.dismissal, title: task.title })
  }
  const shown = new Map()
  for (const [key, version] of versions) {
    const content = proposalContentKey(version)
    const previous = shown.get(content)
    shown.set(content, { key: previous?.key ?? key, version: previous?.version ?? version,
      current: pendingByKey.get(key) ?? previous?.current, action: attempts.get(key) ?? previous?.action,
      dismissal: dismissedProposal(item, version) ?? previous?.dismissal })
  }
  for (const [content, { key, version, current, action, dismissal }] of shown) {
    if (current) {
      const value = { entry: current, editable: true, originalBody: version.body }
      if (current.kind === "reply" && !current.retryActionId && !current.availableAt && !current.dueAt) add("proposal", key, version.proposedAt, value)
      else outstanding(current.retryActionId ? "retry" : "proposal", key, version.proposedAt, value)
    } else if (action && version.kind !== "reply" && isActiveAction(action)) {
      if (!action.delegation) outstanding("approval", action.id, action.date, action)
    } else if ((action?.delegation || completedTask(action) || cosideCompletions.has(content)) && !dismissal) {
      continue
    } else {
      const inactive = Boolean(dismissal) || (version.kind === "reply" && (!action || (!isActiveAction(action) && action.status !== "done")))
      add("proposal", key, dismissal?.at || action?.date || version.proposedAt, {
        entry: version, editable: false, inactive, dismissal, assignment: action && !dismissal ? { action, at: action.date } : undefined,
      })
    }
  }
  return [...events.sort((a, b) => a.sortAt.localeCompare(b.sortAt)), ...tasks.map((entry) => ({ ...entry, outstanding: true }))]
}

export function groupReplyEffects(timeline) {
  const replies = timeline.filter(({ type }) => type === "agent-reply")
  const effects = new Map(replies.map(({ value }) => [value.id, []]))
  const visible = timeline.filter((entry) => {
    let replyId = entry.replyId
    if (!replyId && entry.type === "activity" && entry.value === "Marked done by coop") {
      // Older closes recorded the event and the answer together without a reply ID.
      const matches = replies.filter(({ value }) => value.date <= entry.at && value.agentReplyAt &&
        Math.abs(Date.parse(entry.at) - Date.parse(value.agentReplyAt)) <= 5)
      if (matches.length === 1) replyId = matches[0].value.id
    }
    const group = effects.get(replyId)
    if (!group) return true
    group.push(entry)
    return false
  })
  return visible.map((entry) => entry.type === "agent-reply" ? { ...entry, effects: effects.get(entry.value.id) } : entry)
}

export function groupTimelineTimes(timeline) {
  let previousMinute
  function group(entries, compactEffects = false) {
    return entries.map((entry) => {
      const minute = Math.floor(Date.parse(entry.at) / 60_000)
      const hasLabel = Number.isFinite(minute) && entry.type !== "delegation" && entry.type !== "subtasks" &&
        !(compactEffects && entry.type === "activity")
      const showTime = !hasLabel || minute !== previousMinute
      if (hasLabel) previousMinute = minute
      return { ...entry, showTime, ...(entry.effects?.length && { effects: group(entry.effects, true) }) }
    })
  }
  return group(timeline)
}
