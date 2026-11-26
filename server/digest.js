import { createHash, randomUUID } from "node:crypto"
import { hasItemActions, isCurrentAction, itemRecommendations, pendingContextReply } from "../shared/item-actions.js"
import { proposalVersions } from "../shared/conversation.js"
import { followUpStillOpen, nextFollowUp } from "../shared/follow-ups.js"

export const now = () => new Date().toISOString()
export const dispositions = ["Must act", "Can contribute", "FYI", "Ignored"]
export const priorities = ["urgent", "today", "normal", "low"]
export const sources = ["gmail", "outlook", "slack", "linear", "figma", "notion", "calendar", "agent", "manual"]

export function requireValue(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { status: 400 })
}

export function text(value, max, label, optional = false) {
  if (optional && value == null) return ""
  requireValue(typeof value === "string" && value.length <= max && (optional || value.trim()), label + " is missing or too long.")
  return value.trim()
}

function option(value, choices, label) {
  requireValue(choices.includes(value), "Unknown " + label + ".")
  return value
}

function list(value, max, label) {
  requireValue(Array.isArray(value) && value.length <= max, label + " must be a list of at most " + max + ".")
  return value
}

function date(value, label, optional = false) {
  if (optional && !value) return ""
  requireValue(typeof value === "string" && /T/.test(value) && Number.isFinite(Date.parse(value)), label + " must be an ISO date and time.")
  return new Date(value).toISOString()
}

function link(value) {
  if (!value) return ""
  try {
    const url = new URL(text(value, 4000, "Link"))
    if (url.protocol === "https:" && !url.username && !url.password) return url.href
  } catch {}
  requireValue(false, "Source links must be HTTPS URLs.")
}

function validateSchedule(input) {
  requireValue(input && typeof input === "object", "Provide a daily follow-up schedule.")
  const { time, timeZone, through } = input
  requireValue(typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time), "Follow-up time must be HH:MM.")
  const end = typeof through === "string" && /^\d{4}-\d{2}-\d{2}$/.test(through) ? new Date(through + "T00:00:00Z") : null
  requireValue(end && Number.isFinite(end.getTime()) && end.toISOString().slice(0, 10) === through, "Follow-up end date must be YYYY-MM-DD.")
  requireValue(typeof timeZone === "string" && timeZone.length > 0, "A follow-up needs a time zone.")
  try { new Intl.DateTimeFormat("en", { timeZone }) } catch { requireValue(false, "Unknown follow-up time zone.") }
  return { time, timeZone, through }
}

export function event(item, message) {
  item.activity = [{ id: randomUUID(), date: now(), text: message }, ...(item.activity || [])]
}

function validateRecommendations(value) {
  const recommendations = list(value, 50, "Recommendations").map((entry) => {
    requireValue(entry && typeof entry === "object", "A recommendation must be an object.")
    const kind = option(entry.kind, ["reply", "task", "follow-up"], "recommendation type")
    return {
      id: text(entry.id, 150, "Recommendation ID"), kind,
      title: text(entry.title, 250, "Recommendation title"), body: text(entry.body, 12_000, "Recommendation body"),
      recipient: text(entry.recipient, 250, "Recipient", kind !== "reply"),
      schedule: kind === "follow-up" ? validateSchedule(entry.schedule) : undefined,
    }
  })
  requireValue(new Set(recommendations.map((entry) => entry.id)).size === recommendations.length, "Recommendation IDs must be unique.")
  return recommendations
}

function validate(input) {
  requireValue(input && typeof input === "object", "An item must be an object.")
  const source = option(input.source, sources, "source")
  const id = text(input.id, 250, "Stable case ID")
  requireValue(/^[\w][\w./:-]*$/.test(id) && id !== "__proto__", "Use a stable case ID without spaces.")
  const draft = text(input.draft, 12_000, "Draft", true)
  const recipient = text(input.recipient, 250, "Recipient", !draft)
  const messages = list(input.messages, 100, "Messages").map((message) => {
    requireValue(message && typeof message === "object", "A message must be an object.")
    return {
      id: text(message.id, 500, "Message ID"), source: option(message.source || source, sources, "message source"),
      author: text(message.author, 200, "Author"), body: text(message.body, 12_000, "Message", true),
      date: date(message.date, "Message date"), url: link(message.url),
    }
  })
  const findings = list(input.findings ?? [], 40, "Findings").map((finding) => {
    requireValue(finding && typeof finding === "object", "A finding must be an object.")
    return {
      source: option(finding.source || source, sources, "finding source"),
      text: text(finding.text, 2000, "Finding"), url: link(finding.url),
    }
  })
  const themes = input.themes == null ? undefined : [...new Set(list(input.themes, 12, "Themes").map((theme) => text(theme, 100, "Theme")))]
  const subtasks = input.subtasks == null ? undefined : list(input.subtasks, 50, "Subtasks").map((task) => {
    requireValue(task && typeof task === "object", "A subtask must be an object.")
    return { id: text(task.id, 150, "Subtask ID"), title: text(task.title, 250, "Subtask title") }
  })
  if (subtasks) requireValue(new Set(subtasks.map((task) => task.id)).size === subtasks.length, "Subtask IDs must be unique.")
  const recommendations = input.recommendations == null ? undefined : validateRecommendations(input.recommendations)
  const resolution = input.resolution ? {
    messageId: text(input.resolution.messageId, 500, "Resolution message ID"),
    quote: text(input.resolution.quote, 2000, "Exact resolution quote"),
  } : null
  return {
    id, source, messages, findings, resolution, draft, recipient, themes, subtasks, recommendations,
    title: text(input.title, 250, "Title"), person: text(input.person, 200, "Person", true),
    theme: text(input.theme, 100, "Theme", true), due: date(input.due, "Response target", true),
    reason: text(input.reason, 1000, "Reason", true), summary: text(input.summary, 3000, "Summary", true),
    disposition: option(input.disposition, dispositions, "disposition"),
    priority: option(input.priority || "normal", priorities, "priority"),
    proposal: text(input.proposal, 4000, "Proposed action", true), url: link(input.url),
    reopen: input.reopen === true,
  }
}

const compareMessages = (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)
const fingerprint = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const versionRecommendation = (action, { messages, findings, url, reviewedReplyId }) => ({
  ...action,
  basis: fingerprint([...(action.schedule ? [action] : [messages, findings, url, action]), ...(reviewedReplyId ? [reviewedReplyId] : [])]),
})

export const cancelAction = (action, result) => ({ ...action, status: "cancelled", result, finishedAt: now(), ...(action.schedule ? { nextRunAt: null } : {}) })

export function addActionNextSteps(item, action, input, at) {
  if (input == null) return item
  const nextSteps = validateRecommendations(input)
  if (!nextSteps.length || item.closedAt || !isCurrentAction(item, action)) return item
  const current = itemRecommendations(item).map((entry) => entry.title ? entry : { ...entry, title: "Agent task" })
  const ids = new Set(current.map((entry) => entry.id))
  requireValue(!nextSteps.some((entry) => ids.has(entry.id)), "Next steps need new recommendation IDs.")
  const next = { ...item, proposalHistory: proposalVersions(item), recommendations: [...current, ...nextSteps.map((entry) => versionRecommendation(entry, item))] }
  next.proposalHistory = proposalVersions(next, at)
  return next
}

export function addContextReply(state, item, input) {
  const body = text(input.body, 4000, "Reply")
  const unresolved = input.unresolved === true
  const note = input.guidance && {
    source: item.source,
    scope: text(input.guidance.scope, 120, "Message type"),
    body: text(input.guidance.body, 2000, "Guidance"),
  }
  const sameScope = (entry) => entry.source === note.source && entry.scope.toLowerCase() === note.scope.toLowerCase()
  const guidance = state.guidance || []
  const previous = pendingContextReply(item)
  if (previous?.body === body && previous.unresolved === unresolved && previous.guidanceScope === note?.scope &&
    (!note || guidance.find(sameScope)?.body === note.body)) return state

  const reply = { id: randomUUID(), date: now(), body, unresolved, guidanceScope: note?.scope }
  const updated = { ...item, replies: [...(item.replies || []), reply] }
  if (unresolved) Object.assign(updated, { closedAt: null, closedBy: null, closureSourceDate: null, resolution: null })
  event(updated, unresolved && item.closedAt ? "Reopened with a reply from you" : "Context added by you")
  const queue = state.queue.map((action) => action.itemId === item.id && ["approved", "ready", "scheduled"].includes(action.status)
    ? cancelAction(action, "You added context. Review the revised proposal before approving it.") : action)
  return { ...state, items: state.items.map((entry) => entry.id === item.id ? updated : entry), queue,
    guidance: note ? [...guidance.filter((entry) => !sameScope(entry)), note] : guidance }
}

export function ingest(state, rawItems) {
  const incoming = list(rawItems, 200, "Items").map(validate)
  requireValue(new Set(incoming.map(({ id }) => id)).size === incoming.length, "Each case ID can appear once per batch.")
  const items = new Map(state.items.map((item) => [item.id, item]))
  let updated = 0
  for (const [index, entry] of incoming.entries()) {
    const previous = items.get(entry.id)
    const { reviewReplyId, reviewResponse } = rawItems[index]
    const latestReply = previous?.replies?.at(-1)
    const awaitingReview = previous && pendingContextReply(previous)
    if (awaitingReview || reviewReplyId != null || reviewResponse != null) {
      requireValue(latestReply && latestReply.id === reviewReplyId, "Review the latest reply from the user before updating this item.")
    }
    const agentReply = text(reviewResponse, 4000, "Review response", true)
    const reviewedReplyId = reviewReplyId ?? previous?.reviewedReplyId
    const replies = agentReply ? previous.replies.map((reply) => reply.id === reviewReplyId && reply.agentReply !== agentReply
      ? { ...reply, agentReply, agentReplyAt: now() } : reply) : previous?.replies
    const incomingMessages = previous?.enrichment ? entry.messages.filter((message) => message.id !== entry.id) : entry.messages
    const messages = [...new Map([...(previous?.messages || []), ...incomingMessages].map((message) => [message.id, message])).values()].sort(compareMessages)
    const subtasks = entry.subtasks?.map((task) => ({ ...task, done: previous?.subtasks?.find((old) => old.id === task.id)?.done ?? false })) ?? previous?.subtasks
    const proof = entry.resolution && messages.find((message) => message.id === entry.resolution.messageId)
    const validProof = proof && proof.body.includes(entry.resolution.quote)
    const resolvedAtSource = validProof && previous?.closedBy !== "dismissed"
    requireValue(!entry.resolution || validProof, "Resolution needs an exact quote from a source message.")
    const newSourceActivity = messages.some((message) => !previous?.messages.some((old) => old.id === message.id && old.body === message.body) && (!previous?.closureSourceDate || message.date >= previous.closureSourceDate))
    const repeatedProof = validProof && previous?.closedAt && previous.resolution?.messageId === proof.id
    requireValue(!entry.resolution || repeatedProof || !messages.some((message) => message.date > proof.date), "Resolution evidence must come from the latest activity.")
    const reportedUnresolved = previous?.replies?.findLast((reply) => reply.unresolved)
    requireValue(!validProof || !reportedUnresolved || proof.date > reportedUnresolved.date, "Resolution evidence must be newer than the user's unresolved update.")
    const recommendations = (entry.recommendations ?? previous?.recommendations)?.map(({ basis: _oldBasis, ...action }) =>
      versionRecommendation(action, { ...entry, messages, reviewedReplyId }))
    const basisFields = [messages, entry.findings, entry.proposal, entry.recipient, entry.draft, entry.url]
    if (recommendations) basisFields.push(recommendations)
    if (reviewedReplyId) basisFields.push(reviewedReplyId)
    const basis = fingerprint(basisFields)
    const reopened = previous?.closedAt && newSourceActivity && entry.reopen && !validProof
    const closedAt = resolvedAtSource ? previous?.closedAt || now() : reopened ? null : previous?.closedAt || null
    const result = {
      ...entry, messages, themes: entry.themes ?? previous?.themes, subtasks, recommendations, enrichment: previous?.enrichment,
      basis, closedAt, resolution: resolvedAtSource ? entry.resolution : reopened ? null : previous?.resolution || null,
      closedBy: resolvedAtSource ? "source" : reopened ? null : previous?.closedBy || null,
      closureSourceDate: resolvedAtSource ? proof.date : reopened ? null : previous?.closureSourceDate || null,
      activity: previous?.activity || [], result: previous?.result || "",
      overrides: previous?.overrides || {}, replies, reviewedReplyId,
      findingsAt: entry.findings.length && JSON.stringify(entry.findings) !== JSON.stringify(previous?.findings) ? now() : previous?.findingsAt,
      subtasksAt: subtasks?.length && JSON.stringify(subtasks) !== JSON.stringify(previous?.subtasks) ? now() : previous?.subtasksAt,
    }
    delete result.reopen
    const proposalHistory = proposalVersions({ ...result, proposalHistory: previous ? proposalVersions(previous) : [] }, now())
    if (proposalHistory.length) result.proposalHistory = proposalHistory
    if (previous && JSON.stringify(result) === JSON.stringify(previous)) continue
    if (!previous) event(result, closedAt ? "Resolved at source" : "Reviewed by agent")
    else if (reopened) event(result, "Reopened after new source activity")
    else if (closedAt && !previous.closedAt) event(result, "Resolved at source")
    else if (awaitingReview) event(result, "Reviewed your reply")
    else if (previous.basis !== basis) event(result, entry.draft !== previous.draft && entry.draft ? "Draft prepared by agent" : "Source evidence updated")
    else event(result, "Triage updated")
    items.set(result.id, result)
    updated++
  }
  const queue = state.queue.map((action) => {
    if (!["approved", "ready", "scheduled"].includes(action.status)) return action
    const item = items.get(action.itemId)
    if (!item.closedAt && isCurrentAction(item, action)) return action
    return cancelAction(action, item.closedAt ? "Item was resolved." : "Source context changed. Review the new proposal.")
  })
  return { ...state, items: [...items.values()], queue, updated }
}

export function addManual(state, input) {
  const id = "manual:" + randomUUID()
  const captured = input.text != null
  const body = captured ? text(input.text, 3000, "Item text") : input.body || ""
  const headline = captured ? Array.from(body.split(/\r?\n/, 1)[0]) : []
  const title = captured ? (headline.length > 120 ? headline.slice(0, 119).join("") + "…" : headline.join("")) : input.title
  const date = now()
  const { updated, ...next } = ingest(state, [{
    id, source: "manual", title, theme: input.theme,
    disposition: "Must act", priority: input.priority || "normal", due: input.due,
    summary: captured ? "" : input.body, proposal: input.proposal,
    messages: [{ id, author: "You", body, date }],
  }])
  const item = next.items.at(-1)
  item.activity = []
  event(item, "Added by you")
  if (captured) item.enrichment = { requestedAt: date, completedAt: null }
  return { state: next, item }
}

export function enrichmentWork(state) {
  return state.items.filter((item) => item.enrichment && !item.enrichment.completedAt && !item.closedAt)
    .map((item) => ({ id: item.id, text: item.messages.find((message) => message.id === item.id).body }))
}

export function enrichManual(state, item, input) {
  requireValue(item.enrichment, "This item was not submitted for enrichment.")
  if (item.enrichment.completedAt) return { state, item }
  requireValue(!item.closedAt, "This item has already been closed.")
  requireValue(input && typeof input === "object" && !Array.isArray(input), "Enrichment must be an object.")
  const { updated, ...next } = ingest(state, [{ ...item, ...input, id: item.id, resolution: null, reopen: false }])
  const enriched = { ...next.items.find((entry) => entry.id === item.id), enrichment: { ...item.enrichment, completedAt: now() }, activity: item.activity }
  event(enriched, "Enriched by agent")
  return { state: { ...next, items: next.items.map((entry) => entry.id === item.id ? enriched : entry) }, item: enriched }
}

export function makeAction(item, input, at = Date.now()) {
  requireValue(item && !item.closedAt, "This item has already been closed.")
  requireValue(!pendingContextReply(item), "Review the user's latest reply before approving an action.")
  const entry = itemRecommendations(item).find((recommendation) => recommendation.id === (input.recommendationId ?? input.kind))
  requireValue(entry, "This recommendation is no longer available.")
  requireValue(entry.basis === input.basis, "Item changed. Review the latest context first.")
  const body = entry.kind === "reply" ? input.body : entry.body
  text(body, 12_000, "Action")
  const nextRunAt = entry.schedule ? nextFollowUp(entry.schedule, at) : null
  requireValue(!entry.schedule || nextRunAt, "This follow-up window has ended.")
  return {
    id: randomUUID(), itemId: item.id, recommendationId: entry.id, title: entry.title, kind: entry.kind,
    basis: entry.basis, status: entry.schedule ? "scheduled" : "approved", date: new Date(at).toISOString(),
    body, recipient: entry.recipient || "", ...(entry.schedule ? { schedule: entry.schedule, nextRunAt, runs: [] } : {}),
  }
}

export function actionIsReady(action, at = Date.now()) {
  return action.status === "ready" || (action.status === "scheduled" && Date.parse(action.nextRunAt) <= at && followUpStillOpen(action.schedule, at))
}

export function finishManually(action) {
  requireValue(["approved", "ready", "scheduled"].includes(action.status), "This action is no longer available to complete manually.")
  return { ...action, status: "done", completedBy: "user", finishedAt: now(), ...(action.schedule ? { nextRunAt: null } : {}) }
}

export function finishAction(action, item, outcome, result, at = Date.now()) {
  const finishedAt = new Date(at).toISOString()
  const finished = { ...action, status: outcome, result, finishedAt }
  if (!action.schedule) return finished
  const nextRunAt = !item.closedAt && isCurrentAction(item, action) ? nextFollowUp(action.schedule, at, true) : null
  const run = { scheduledAt: action.nextRunAt, finishedAt, status: outcome, result }
  return { ...finished, status: nextRunAt ? "scheduled" : outcome, nextRunAt, claimId: null, runs: [...action.runs, run] }
}

export function expireSchedules(state, at = Date.now()) {
  const finishedAt = new Date(at).toISOString()
  const queue = state.queue.map((action) => {
    if (!action.schedule) return action
    const open = followUpStillOpen(action.schedule, at)
    if (action.status === "scheduled" && !open) return { ...action, status: "expired", nextRunAt: null, finishedAt }
    if (action.status !== "claimed") return action
    const followingRun = nextFollowUp(action.schedule, Date.parse(action.claimedAt), true)
    if (open && (!followingRun || Date.parse(followingRun) > at)) return action
    const item = state.items.find((entry) => entry.id === action.itemId)
    // A later check can proceed if an earlier read-only check never reported back.
    const nextRunAt = open && item && !item.closedAt && isCurrentAction(item, action) ? followingRun : null
    const result = "The agent did not report a result for this check."
    const run = { scheduledAt: action.nextRunAt, finishedAt, status: "skipped", result }
    return { ...action, status: nextRunAt ? "scheduled" : "expired", nextRunAt, claimId: null, finishedAt, result, runs: [...action.runs, run] }
  })
  return queue.some((entry, index) => entry !== state.queue[index]) ? { ...state, queue } : state
}

export function patchItem(item, input) {
  const result = { ...item, overrides: { ...item.overrides } }
  if (input.disposition != null) result.overrides.disposition = option(input.disposition, dispositions, "disposition")
  if (input.priority != null) result.overrides.priority = option(input.priority, priorities, "priority")
  if (input.theme != null) result.overrides.theme = text(input.theme, 100, "Theme", true)
  if (input.due != null) result.overrides.due = date(input.due, "Response target", true)
  if (input.subtask != null) {
    const { id, done } = input.subtask
    const task = item.subtasks?.find((subtask) => subtask.id === id)
    requireValue(task && typeof done === "boolean", "Choose a subtask and its completion status.")
    if (task.done !== done) {
      result.subtasks = item.subtasks.map((subtask) => subtask.id === id ? { ...task, done } : subtask)
      event(result, (done ? "Completed subtask: " : "Reopened subtask: ") + task.title)
    }
  }
  if ((input.done === true || input.dismiss === true) && !item.closedAt) {
    const dismissed = input.dismiss === true
    result.closedAt = now()
    result.closedBy = dismissed ? "dismissed" : "user"
    result.closureSourceDate = item.messages.at(-1)?.date || result.closedAt
    event(result, dismissed ? "Dismissed by you" : "Marked done by you")
  } else if (input.done === false && item.closedAt) {
    result.closedAt = null
    result.closedBy = null
    result.resolution = null
    event(result, item.closedBy === "dismissed" ? "Restored by you" : "Reopened by you")
  } else if (JSON.stringify(result.overrides) !== JSON.stringify(item.overrides)) event(result, "Triage updated by you")
  return result
}

export function dismissProcessed(state, { disposition, ids } = {}) {
  option(disposition, dispositions.slice(1), "processed group")
  requireValue(Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === "string"), "Choose items to dismiss.")
  const selected = new Set(ids)
  const items = state.items.filter((item) => selected.has(item.id))
  requireValue(items.length === selected.size, "The group has changed. Review it before dismissing.")
  const updated = new Map()
  for (const item of items) {
    if (item.closedBy === "dismissed") continue
    requireValue(!item.closedAt && (item.overrides.disposition || item.disposition) === disposition, "The group has changed. Review it before dismissing.")
    requireValue(!hasItemActions(item, state.queue), "This item has actions to review.")
    updated.set(item.id, patchItem(item, { dismiss: true }))
  }
  return {
    state: updated.size ? { ...state, items: state.items.map((item) => updated.get(item.id) || item) } : state,
    ids: [...updated.keys()],
  }
}
