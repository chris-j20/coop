import { createHash, randomUUID } from "node:crypto"
import { actionRecommendationId, dismissedProposal, hasItemActions, isCurrentAction, isUpcomingTask, itemDeadline, itemRecommendations, needsDelegationReview, needsDeployment, pendingContextReply, pendingRecommendations } from "../shared/item-actions.js"
import { proposalVersions, reviewHistory } from "../shared/conversation.js"
import { followUpStillOpen, nextFollowUp } from "../shared/follow-ups.js"
import { scheduledReviewPending } from "../shared/review-schedule.js"
import { linksIn, sourceForUrl } from "../shared/task-source.js"
import { publicWebsiteUrl } from "./source-identity.js"

export const now = () => new Date().toISOString()
export const dispositions = ["Must act", "Can contribute", "FYI", "Ignored"]
export const priorities = ["urgent", "today", "normal", "low"]
export const sources = ["gmail", "outlook", "slack", "linear", "figma", "notion", "calendar", "agent", "manual"]
export const reviewSources = sources.filter((source) => source !== "agent" && source !== "manual")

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

export function event(item, message, replyId) {
  item.activity = [{ id: randomUUID(), date: now(), text: message, ...(replyId && { replyId }) }, ...(item.activity || [])]
}

export function recordReview(scans, type, summary) {
  const at = now()
  const history = [...reviewHistory(scans), { type, at, summary }]
  if (type === "scheduled" || type === "requested") {
    if (!scans.requestedAt) return { ...scans, requestedAt: at, history }
    return type === "requested" && scheduledReviewPending(scans) ? { ...scans, history } : scans
  }
  const success = type === "finished"
  return { ...scans, requestedAt: null, requestedSource: null, finishedAt: at, summary, success, history, ...(success && { lastSuccess: at }) }
}

export function folderIdFor(state, id) {
  if (id === null) return null
  requireValue(typeof id === "string" && state.folders?.some((folder) => folder.id === id), "Choose a folder in this inbox.")
  return id
}

export function collectionColor(value) {
  if (value == null) return undefined
  requireValue(typeof value === "string" && /^#[\da-f]{6}$/i.test(value), "Choose a valid colour.")
  return value.toLowerCase()
}

export function moveItem(state, item, id, actor = "you") {
  const folderId = folderIdFor(state, id)
  const result = { ...item, folderId, folderOverride: true }
  if ((item.folderId ?? null) !== folderId) event(result, `Moved to ${state.folders?.find((folder) => folder.id === folderId)?.name ?? "Inbox"} by ${actor}`)
  return result
}

function validateRecommendations(value) {
  const recommendations = list(value, 50, "Recommendations").map((entry) => {
    requireValue(entry && typeof entry === "object", "A recommendation must be an object.")
    const kind = option(entry.kind, ["reply", "task", "follow-up"], "recommendation type")
    requireValue(entry.requiresHuman == null || (kind === "task" && typeof entry.requiresHuman === "boolean"), "Manual work must be a task.")
    const dates = recommendationDates(entry)
    requireValue(kind !== "follow-up" || !Object.keys(dates).length, "Recurring follow-ups have their own schedule.")
    return {
      id: text(entry.id, 150, "Recommendation ID"), kind,
      title: text(entry.title, 250, "Recommendation title"), body: text(entry.body, 12_000, "Recommendation body"),
      recipient: text(entry.recipient, 250, "Recipient", kind !== "reply"),
      schedule: kind === "follow-up" ? validateSchedule(entry.schedule) : undefined,
      ...(entry.requiresHuman != null && { requiresHuman: entry.requiresHuman }),
      ...dates,
    }
  })
  requireValue(new Set(recommendations.map((entry) => entry.id)).size === recommendations.length, "Recommendation IDs must be unique.")
  return recommendations
}

function recommendationDates({ availableAt, dueAt, taskLabel }, previous = {}) {
  const changes = {
    ...(availableAt !== undefined && { availableAt: availableAt === null ? null : date(availableAt, "Task start") }),
    ...(dueAt !== undefined && { dueAt: dueAt === null ? null : date(dueAt, "Task deadline") }),
    ...(taskLabel !== undefined && { taskLabel: text(taskLabel, 250, "Task label", true) }),
  }
  const updated = { ...previous, ...changes }
  requireValue(!updated.availableAt || !updated.dueAt || updated.availableAt <= updated.dueAt, "The task must start on or before its deadline.")
  return changes
}

function linearIssueLink(value) {
  const url = publicWebsiteUrl(value)
  if (url?.hostname !== "linear.app") return
  const match = /^\/([a-z\d-]+)\/issue\/([a-z\d]+-\d+)(?:\/[^/]+)?\/?$/i.exec(url.pathname)
  if (!match) return
  url.search = ""
  url.hash = ""
  return { key: `${match[1]}/${match[2]}`.toLowerCase(), url: url.href }
}

function slackReviewSource(source, messages) {
  if (source !== "slack") return
  const issues = new Map()
  for (const message of messages) {
    if (message.source !== "slack" || !message.linearAppNotification) continue
    const body = message.body.replace(/<(https:\/\/[^|>\s]+)\|[^>]*>/gi, "<$1>")
    for (const value of [...linksIn(body), ...(message.linearIssueLinks ?? [])]) {
      const issue = linearIssueLink(value)
      if (issue) issues.set(issue.key, issue.url)
    }
  }
  return issues.size === 1 ? issues.values().next().value : undefined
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
    const messageSource = option(message.source || source, sources, "message source")
    const author = text(message.author, 200, "Author")
    const linearAppNotification = messageSource === "slack" && typeof message.linearAppNotification === "boolean"
      ? message.linearAppNotification : undefined
    const linearIssueLinks = linearAppNotification && Array.isArray(message.linearIssueLinks)
      ? [...new Set(message.linearIssueLinks.slice(0, 10).map((value) => linearIssueLink(value)?.url).filter(Boolean))]
      : []
    return {
      id: text(message.id, 500, "Message ID"), source: messageSource, author, body: text(message.body, 12_000, "Message", true),
      date: date(message.date, "Message date"), url: link(message.url),
      ...(linearAppNotification !== undefined && { linearAppNotification }),
      ...(linearIssueLinks.length && { linearIssueLinks }),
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
    appointmentAt: input.appointmentAt == null ? undefined : date(input.appointmentAt, "Appointment", true),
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
  basis: fingerprint(action.userAdded ? [action]
    : [...(action.schedule ? [action] : [messages, findings, url, action]), ...(reviewedReplyId ? [reviewedReplyId] : [])]),
})

export const cancelAction = (action, result) => ({ ...action, status: "cancelled", result, finishedAt: now(), ...(action.schedule ? { nextRunAt: null } : {}) })

export function addActionNextSteps(item, action, input, at) {
  if (input == null) return item
  const nextSteps = validateRecommendations(input)
  if (!nextSteps.length || item.closedAt || !isCurrentAction(item, action)) return item
  return appendRecommendations(item, nextSteps, at)
}

function appendRecommendations(item, nextSteps, at) {
  const current = itemRecommendations(item).map((entry) => entry.title ? entry : { ...entry, title: "Agent task" })
  const ids = new Set(current.map((entry) => entry.id))
  requireValue(!nextSteps.some((entry) => ids.has(entry.id)), "Next steps need new recommendation IDs.")
  const next = { ...item, proposalHistory: proposalVersions(item), recommendations: [...current, ...nextSteps.map((entry) => versionRecommendation(entry, item))] }
  next.proposalHistory = proposalVersions(next, at)
  return next
}

export function addItemTask(item, queue, input, actor = "you") {
  requireValue(!item.closedAt, "Reopen the item before adding a task.")
  const { title, body, availableAt, dueAt, requiresHuman } = input
  const [task] = validateRecommendations([{ id: randomUUID(), kind: "task", title, body: body || title, availableAt, dueAt, requiresHuman }])
  const duplicate = pendingRecommendations(item, queue).find((entry) => entry.kind === "task" && entry.title.toLowerCase() === task.title.toLowerCase())
  if (duplicate) {
    return availableAt === undefined && dueAt === undefined ? item
      : scheduleTask(item, queue, { id: duplicate.id, basis: duplicate.basis, availableAt, dueAt }, actor)
  }
  const next = appendRecommendations(item, [{ ...task, userAdded: true }], now())
  event(next, `Task added by ${actor}: ${task.title}`)
  return next
}

function guidanceNote(item, input) {
  return {
    source: item.source,
    scope: text(input.scope, 120, "Message type"),
    body: text(input.body, 2000, "Guidance"),
  }
}

const sameGuidanceScope = (entry, note) => entry.source === note.source && entry.scope.toLowerCase() === note.scope.toLowerCase()
const replaceGuidance = (guidance, note) => [...guidance.filter((entry) => !sameGuidanceScope(entry, note)), note]

export function saveGuidance(state, item, input) {
  const note = guidanceNote(item, input)
  return { note, guidance: replaceGuidance(state.guidance ?? [], note) }
}

export function addContextReply(state, item, input, { coordinator = false } = {}) {
  const attachments = input.attachments ?? []
  const body = text(input.body, 4000, "Message", attachments.length > 0)
  const unresolved = input.unresolved === true
  const note = input.guidance && guidanceNote(item, input.guidance)
  const id = input.messageId ?? randomUUID()
  requireValue(typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id), "Invalid message ID.")
  const existing = item.replies?.find((reply) => reply.id === id)
  if (existing) {
    requireValue(existing.body === body && JSON.stringify(existing.attachments ?? []) === JSON.stringify(attachments), "This message ID was already used.")
    return state
  }
  const guidance = state.guidance || []
  const previous = pendingContextReply(item)
  if (input.messageId == null && !attachments.length && !previous?.attachments?.length && previous?.body === body && previous.unresolved === unresolved && previous.guidanceScope === note?.scope &&
    (!note || guidance.find((entry) => sameGuidanceScope(entry, note))?.body === note.body)) return state

  const reply = { id, date: now(), body, unresolved, guidanceScope: note?.scope, ...(attachments.length && { attachments }) }
  const updated = { ...item, replies: [...(item.replies || []), reply] }
  if (coordinator) updated.reviewedReplyId = reply.id
  if (unresolved) Object.assign(updated, { closedAt: null, closedBy: null, closureSourceDate: null, resolution: null })
  event(updated, unresolved && item.closedAt ? "Reopened with a reply from you" : "Context added by you")
  const queue = coordinator ? state.queue : state.queue.map((action) => action.itemId === item.id && ["approved", "ready", "scheduled"].includes(action.status)
    ? cancelAction(action, "You added context. Review the revised proposal before approving it.") : action)
  return { ...state, items: state.items.map((entry) => entry.id === item.id ? updated : entry), queue,
    guidance: note ? replaceGuidance(guidance, note) : guidance }
}

export function dismissContextReview(item, replyId) {
  const latest = item.replies?.at(-1)
  requireValue(latest && latest.id === replyId, "The latest reply changed. Review it before dismissing it.")
  if (item.reviewedReplyId === replyId) return item
  const updated = { ...item, reviewedReplyId: replyId }
  event(updated, "Reply review dismissed by you", replyId)
  updated.replies = item.replies.map((reply) => reply === latest ? { ...reply, reviewDismissedAt: updated.activity[0].date } : reply)
  return updated
}

const findingKey = ({ text, url }) => JSON.stringify([url, text.trim().replace(/\s+/g, " ")])

function mergeRunFindings(findings, retained) {
  if (!retained.length) return findings
  const byKey = new Map()
  for (const finding of retained) {
    const key = findingKey(finding)
    if (!byKey.has(key)) byKey.set(key, finding)
  }
  const merged = findings.map((finding) => {
    const cameFromRun = byKey.delete(findingKey(finding))
    return cameFromRun && !finding.fromRun ? { ...finding, fromRun: true } : finding
  })
  return [...merged, ...byKey.values()]
}

export function addRunFindings(item, input, at = now()) {
  if (!Array.isArray(input) || !input.length) return item
  const sourced = []
  for (const entry of input.slice(0, 5)) {
    const evidence = typeof entry?.text === "string" ? entry.text.trim() : ""
    if (!evidence || evidence.length > 2000) continue
    let url
    try { url = link(entry.url) } catch { continue }
    if (!url) continue
    const { source } = sourceForUrl(new URL(url))
    sourced.push({ source: sources.includes(source) ? source : "agent", text: evidence, url, fromRun: true, recordedAt: at })
  }

  const existing = item.findings ?? []
  const findings = mergeRunFindings(existing, sourced)
  if (existing.length === findings.length && existing.every((finding, index) => finding === findings[index])) return item
  return { ...item, findings, ...(!existing.length && { findingsAt: at }) }
}

export function ingest(state, rawItems) {
  const incoming = list(rawItems, 200, "Items").map(validate)
  requireValue(new Set(incoming.map(({ id }) => id)).size === incoming.length, "Each case ID can appear once per batch.")
  const items = new Map(state.items.map((item) => [item.id, item]))
  let updated = 0
  for (const [index, entry] of incoming.entries()) {
    if (state.movedItems?.some(({ id }) => id === entry.id)) continue
    const previous = items.get(entry.id)
    const suppliedFolder = rawItems[index].folderId
    const folderId = suppliedFolder === undefined ? previous?.folderId : folderIdFor(state, suppliedFolder)
    const { reviewReplyId, reviewResponse } = rawItems[index]
    const latestReply = previous?.replies?.at(-1)
    const awaitingReview = previous && pendingContextReply(previous)
    if (awaitingReview || reviewReplyId != null || reviewResponse != null) {
      requireValue(latestReply && latestReply.id === reviewReplyId, "Review the latest reply from the user before updating this item.")
      requireValue(!latestReply.reviewDismissedAt, "The user dismissed this reply review.")
    }
    const agentReply = text(reviewResponse, 4000, "Review response", true)
    const reviewedReplyId = reviewReplyId ?? previous?.reviewedReplyId
    const replies = agentReply ? previous.replies.map((reply) => reply.id === reviewReplyId && reply.agentReply !== agentReply
      ? { ...reply, agentReply, agentReplyAt: now() } : reply) : previous?.replies
    const incomingMessages = previous?.enrichment ? entry.messages.filter((message) => message.id !== entry.id) : entry.messages
    const mergedMessages = new Map((previous?.messages ?? []).map((message) => [message.id, message]))
    for (const { linearAppNotification, ...message } of incomingMessages) {
      const saved = mergedMessages.get(message.id)
      const sameEvidence = saved && saved.source === message.source && saved.author === message.author &&
        saved.url === message.url && saved.body === message.body
      const fromLinearApp = linearAppNotification ?? (sameEvidence && saved.linearAppNotification)
      const linearIssueLinks = fromLinearApp && (message.linearIssueLinks ?? (sameEvidence ? saved.linearIssueLinks : undefined))
      mergedMessages.set(message.id, { ...message, ...(fromLinearApp && { linearAppNotification: true }), ...(linearIssueLinks && { linearIssueLinks }) })
    }
    const messages = [...mergedMessages.values()].sort(compareMessages)
    const reviewSourceUrl = slackReviewSource(entry.source, messages)
    const subtasks = entry.subtasks?.map((task) => {
      const old = previous?.subtasks?.find((entry) => entry.id === task.id)
      return { ...task, title: old?.titleOverride ?? task.title, titleOverride: old?.titleOverride, done: old?.done ?? false, dismissal: old?.dismissal }
    }) ?? previous?.subtasks
    const proof = entry.resolution && messages.find((message) => message.id === entry.resolution.messageId)
    const validProof = proof && proof.body.includes(entry.resolution.quote)
    const resolvedAtSource = validProof && previous?.closedBy !== "dismissed"
    requireValue(!entry.resolution || validProof, "Resolution needs an exact quote from a source message.")
    const newSourceActivity = messages.some((message) => !previous?.messages.some((old) => old.id === message.id && old.body === message.body) && (!previous?.closureSourceDate || message.date >= previous.closureSourceDate))
    const repeatedProof = validProof && previous?.closedAt && previous.resolution?.messageId === proof.id
    requireValue(!entry.resolution || repeatedProof || !messages.some((message) => message.date > proof.date), "Resolution evidence must come from the latest activity.")
    const reportedUnresolved = previous?.replies?.findLast((reply) => reply.unresolved)
    requireValue(!validProof || !reportedUnresolved || proof.date > reportedUnresolved.date, "Resolution evidence must be newer than the user's unresolved update.")
    let incoming = entry.recommendations ?? previous?.recommendations
    if (entry.recommendations) {
      const kept = previous?.recommendations?.filter((task) => task.userAdded) ?? []
      incoming = [...new Map([...entry.recommendations, ...kept].map((task) => [task.id, task])).values()]
    }
    const recommendations = incoming?.map(({ basis: _oldBasis, ...action }) => {
      const edit = (previous?.taskEdits ?? []).find(({ id, kind }) => id === action.id && (kind ? kind === action.kind : action.kind !== "reply"))
      const merged = edit ? { ...action, ...edit } : action
      if (merged.availableAt && merged.dueAt && merged.availableAt > merged.dueAt) merged.availableAt = merged.dueAt
      return versionRecommendation(merged, { ...entry, messages, reviewedReplyId })
    })
    const priorFindings = previous?.findings ?? []
    const findingsByKey = new Map(priorFindings.map((finding) => [findingKey(finding), finding]))
    const reviewedAt = now()
    const findings = mergeRunFindings(entry.findings, priorFindings.filter((finding) => finding.fromRun)).map((finding) => {
      const prior = findingsByKey.get(findingKey(finding))
      const recordedAt = prior ? prior.recordedAt : reviewedAt
      return recordedAt ? { ...finding, recordedAt } : finding
    })
    const basisFields = [messages, entry.findings, entry.proposal, entry.recipient, entry.draft, entry.url]
    if (recommendations) basisFields.push(recommendations)
    if (reviewedReplyId) basisFields.push(reviewedReplyId)
    const basis = fingerprint(basisFields)
    const reopened = previous?.closedAt && newSourceActivity && entry.reopen && !validProof
    const closedAt = resolvedAtSource ? previous?.closedAt || now() : reopened ? null : previous?.closedAt || null
    const result = {
      ...entry, ...previous?.corrections, corrections: previous?.corrections,
      folderId: previous?.folderOverride ? previous.folderId : folderId, folderOverride: previous?.folderOverride,
      messages, ...(reviewSourceUrl && { reviewSourceUrl }), themes: entry.themes ?? previous?.themes, appointmentAt: entry.appointmentAt ?? previous?.appointmentAt,
      subtasks, recommendations, enrichment: previous?.enrichment,
      basis, closedAt, resolution: resolvedAtSource ? entry.resolution : reopened ? null : previous?.resolution || null,
      closedBy: resolvedAtSource ? "source" : reopened ? null : previous?.closedBy || null,
      closureSourceDate: resolvedAtSource ? proof.date : reopened ? null : previous?.closureSourceDate || null,
      activity: previous?.activity || [], result: previous?.result || "",
      overrides: previous?.overrides || {}, replies, reviewedReplyId,
      openingRequest: previous?.openingRequest,
      taskEdits: previous?.taskEdits,
      dismissedDrafts: previous?.dismissedDrafts,
      dismissedTasks: previous?.dismissedTasks,
      findings, findingsAt: !priorFindings.length && findings.length ? reviewedAt : previous?.findingsAt,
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

const openingRequest = ({ id, date, body, attachments }) => ({ id, date, body, ...(attachments?.length && { attachments }) })

export function addManual(state, input, actor = "you", request) {
  const id = "manual:" + randomUUID()
  const captured = input.text != null
  const body = captured ? text(input.text, 3000, "Item text") : input.body || ""
  const headline = captured ? Array.from(body.split(/\r?\n/, 1)[0]) : []
  const title = captured ? (headline.length > 120 ? headline.slice(0, 119).join("") + "…" : headline.join("")) : input.title
  const date = now()
  const { updated, ...next } = ingest(state, [{
    id, source: "manual", title, theme: input.theme, folderId: input.folderId,
    disposition: "Must act", priority: input.priority || "normal", due: input.due,
    summary: captured ? "" : input.body, proposal: input.proposal, recommendations: input.recommendations,
    messages: [{ id, author: request ? "coop" : "You", body, date }],
  }])
  const item = next.items.at(-1)
  if (request) item.openingRequest = openingRequest(request)
  item.activity = []
  event(item, `Added by ${actor}`)
  if (captured) item.enrichment = { requestedAt: date, completedAt: null }
  return { state: next, item }
}

export function addManualTask(state, { title, taskTitle, body, brief, folderId }, actor, request) {
  const result = addManual(state, { title, body: brief || body, folderId,
    recommendations: [{ id: "task", kind: "task", title: taskTitle || title, body: body || taskTitle || title }] }, actor, request)
  result.item.folderOverride = true
  return result
}


function cosideTaskDone(item, task, queue) {
  return (item.cosideCompleted ?? []).includes(task.id) || queue.some((action) =>
    action.itemId === item.id && actionRecommendationId(action) === task.id && action.basis === task.basis &&
    (action.status === "done" || action.delegation?.review?.status === "reviewed"))
}

export function cosideTodos(state) {
  return state.items.filter((item) => item.cosideChat).flatMap((item) =>
    itemRecommendations(item).filter((task) => task.id.startsWith("coside:") && !dismissedProposal(item, task)).map((task) => ({
      chatKey: item.cosideChat.key, itemId: item.id, id: task.id.slice(7), text: task.title,
      done: Boolean(item.closedAt || cosideTaskDone(item, task, state.queue)),
    })))
}

export function updateCosideTodo(state, input) {
  const chat = input?.chat
  const key = text(chat?.key, 400, "Coside chat ID")
  const id = "coside:" + text(input?.id, 36, "Todo ID")
  requireValue(/^coside:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id), "Invalid todo ID.")
  const saving = input.text !== undefined
  const deleting = input.deleted === true
  requireValue(Number(saving) + Number(deleting) + Number(typeof input.done === "boolean") === 1,
    "Choose how to change this todo.")
  const title = saving ? text(input.text, 250, "Todo") : undefined
  const previous = state.items.find((item) => item.cosideChat?.key === key)
  const priorTask = previous && itemRecommendations(previous).find((task) => task.id === id)
  if (priorTask && dismissedProposal(previous, priorTask)) {
    requireValue(deleting, "This todo has been deleted.")
    return state
  }
  if (deleting && !priorTask) return state
  if (saving && priorTask?.title === title) return state
  requireValue(saving || priorTask, "This todo is no longer available.")

  let item = previous && { ...previous }
  let queue = state.queue
  if (!item) {
    const chatTitle = text(chat.title, 250, "Chat title")
    const href = URL.parse(text(chat.href, 4000, "Chat link"))
    requireValue(href && ["https:", "codex:", "claude:"].includes(href.protocol) &&
      !href.username && !href.password, "Invalid chat link.")
    const added = addManual(state, { title: chatTitle }, "Coside")
    state = added.state
    item = { ...added.item, cosideChat: { key, href: href.href } }
  }

  const attempts = queue.filter((action) => action.itemId === item.id && actionRecommendationId(action) === id)
  const acting = attempts.some((action) => action.status === "claimed")
  requireValue(!acting, "This todo has an agent run in progress.")
  if (saving) {
    if (item.closedAt) item = patchItem(item, { done: false }, { actor: "Coside", queue })
    if (priorTask) item = editTaskRecommendation(item, id, { title, body: title }, "Coside")
    else {
      const [task] = validateRecommendations([{ id, kind: "task", title, body: title }])
      item = appendRecommendations(item, [{ ...task, userAdded: true }], now())
      event(item, "Task added by Coside: " + title)
    }
  } else if (deleting) {
    item = { ...item, proposalHistory: proposalVersions(item), dismissedTasks: [
      ...(item.dismissedTasks ?? []), { id, basis: priorTask.basis, at: now(), actor: "Coside", note: "" },
    ] }
    event(item, "Task dismissed by Coside: " + priorTask.title)
  } else {
    const completedHere = (item.cosideCompleted ?? []).includes(id)
    if (input.done && (item.closedAt || cosideTaskDone(item, priorTask, queue))) return state
    if (!input.done && !completedHere) {
      requireValue(!cosideTaskDone(item, priorTask, queue), "This todo was completed in Coop.")
      if (!item.closedAt) return state
    }
    if (!input.done && item.closedAt) item = patchItem(item, { done: false }, { actor: "Coside", queue })
    const completed = new Set(item.cosideCompleted ?? [])
    if (input.done) completed.add(id)
    else completed.delete(id)
    item = { ...item, cosideCompleted: [...completed] }
    event(item, (input.done ? "Task marked done by Coside: " : "Task reopened by Coside: ") + priorTask.title)
  }

  if (priorTask && (saving || deleting || input.done)) {
    queue = queue.map((action) => attempts.includes(action) && ["approved", "ready", "scheduled"].includes(action.status)
      ? cancelAction(action, "Todo updated in Coside.") : action)
  }
  if (!saving && !item.closedAt && (deleting || input.done) &&
    !itemRecommendations(item).some((task) => !dismissedProposal(item, task) && !cosideTaskDone(item, task, queue)) &&
    !item.subtasks?.some((task) => !task.done && !task.dismissal)) {
    item = patchItem(item, { done: true }, { actor: "Coside", queue })
  }
  return { ...state, items: state.items.map((entry) => entry.id === item.id ? item : entry), queue }
}

export function recoverOpeningRequests(items, states) {
  const legacy = items.filter((item) => item.source === "manual" && !item.openingRequest && item.activity?.some(({ text }) => text === "Added by coop"))
  if (!legacy.length) return items
  const byItem = new Map(legacy.map(({ id }) => [id, []]))
  for (const state of states) {
    for (const message of state.inboxMessages ?? []) {
      if (message.answer !== "Added the task to your inbox.") byItem.get(message.itemId)?.push([message, message.answerAt])
    }
    for (const source of state.items) {
      for (const reply of source.replies ?? []) byItem.get(reply.createdItem?.id)?.push([reply, reply.agentReplyAt])
    }
  }
  return items.map((item) => {
    const candidates = byItem.get(item.id)
    if (!candidates?.length) return item
    const brief = item.messages.find(({ id }) => id === item.id)
    if (!brief) return item
    // A creation links the destination ID and records the answer in the same turn as the brief.
    const createdAt = Date.parse(brief.date)
    const matched = candidates.filter(([request, answerAt]) => request.date <= brief.date &&
      Date.parse(answerAt) >= createdAt && Date.parse(answerAt) - createdAt <= 1000)
    if (matched.length !== 1) return item
    return { ...item, openingRequest: openingRequest(matched[0][0]),
      messages: item.messages.map((message) => message === brief ? { ...message, author: "coop" } : message) }
  })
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
    ...(entry.requiresHuman != null && { requiresHuman: entry.requiresHuman }),
  }
}

export function editTaskRecommendation(item, id, { title, body, ...timing }, actor = "coop") {
  const recommendations = itemRecommendations(item)
  const scheduling = Object.keys(timing).length > 0
  const entry = recommendations.find((candidate) => candidate.id === id && (scheduling ? candidate.kind !== "follow-up" : candidate.kind !== "reply"))
  requireValue(entry && !item.closedAt, "This task is no longer available.")
  const changes = {
    ...(title && { title: text(title, 250, "Task title") }),
    ...(body && { body: text(body, 12_000, "Task details") }),
    ...recommendationDates(timing, entry),
  }
  if (Object.entries(changes).every(([key, value]) => (entry[key] ?? null) === value)) return item
  const edits = item.taskEdits ?? []
  const edit = { ...edits.find((candidate) => candidate.id === id), id, kind: entry.kind, ...changes }
  const updated = {
    ...item,
    recommendations: recommendations.map((candidate) => candidate === entry ? versionRecommendation({ ...entry, ...edit, basis: undefined }, item) : candidate),
    proposalHistory: proposalVersions(item),
    taskEdits: [...edits.filter((candidate) => candidate.id !== id), edit],
  }
  updated.proposalHistory = proposalVersions(updated, now())
  const label = scheduling ? "Task timing updated" : "Task updated"
  event(updated, `${label} by ${actor}: ${changes.taskLabel || changes.title || entry.taskLabel || entry.title || "Agent task"}`)
  return updated
}

export function scheduleTask(item, queue, input, actor) {
  const { id, basis, availableAt, dueAt, taskLabel } = input ?? {}
  requireValue(pendingRecommendations(item, queue).some((task) => task.kind !== "follow-up" && task.id === id && task.basis === basis),
    "This task changed or is no longer available.")
  requireValue(availableAt !== undefined || dueAt !== undefined, "Choose a task start date or deadline.")
  return editTaskRecommendation(item, id, { availableAt, dueAt, taskLabel }, actor)
}

export function dismissDraft(item, queue, { id, basis } = {}) {
  const entry = pendingRecommendations(item, queue).find((candidate) => candidate.kind === "reply" && candidate.id === id && candidate.basis === basis)
  requireValue(entry && !item.closedAt, "This draft is no longer available to dismiss.")
  return { ...item, proposalHistory: proposalVersions(item), dismissedDrafts: [...(item.dismissedDrafts ?? []), { id, basis, at: now() }] }
}

export function dismissTask(state, item, { type, id, basis }, { actor = "you", note = "" } = {}) {
  requireValue(!item.closedAt, "This item is already closed.")
  let next = { ...item }
  let queue = state.queue
  const dismissal = { at: now(), actor, note: text(note, 2000, "Dismissal note", true) }
  if (type === "subtask") {
    const task = item.subtasks?.find((entry) => entry.id === id && !entry.done && !entry.dismissal)
    requireValue(task, "This task is no longer available to dismiss.")
    next.subtasks = item.subtasks.map((entry) => entry === task ? { ...entry, dismissal } : entry)
  } else if (type === "action") {
    const task = queue.find((entry) => entry.id === id && entry.itemId === item.id && entry.kind !== "reply" &&
      ["approved", "ready", "scheduled", "needs-review"].includes(entry.status))
    requireValue(task, "This task is no longer available to dismiss.")
    const recommendationId = actionRecommendationId(task)
    const history = proposalVersions(item)
    if (history.some((entry) => entry.id === recommendationId && entry.basis === task.basis)) {
      next.proposalHistory = history
      next.dismissedTasks = [...(item.dismissedTasks ?? []), { id: recommendationId, basis: task.basis, ...dismissal }]
    }
    queue = queue.map((entry) => entry === task ? { ...task, status: "dismissed", dismissal, nextRunAt: null } : entry)
  } else {
    requireValue(type === "proposal", "Choose a task to dismiss.")
    const task = pendingRecommendations(item, queue).find((entry) => entry.kind !== "reply" && entry.id === id && entry.basis === basis)
    requireValue(task, "This task is no longer available to dismiss.")
    next = { ...item, proposalHistory: proposalVersions(item), dismissedTasks: [...(item.dismissedTasks ?? []), { id, basis, ...dismissal }] }
  }
  return { ...state, items: state.items.map((entry) => entry.id === item.id ? next : entry), queue }
}

export function actionIsReady(action, at = Date.now()) {
  return action.status === "ready" || (action.status === "scheduled" && Date.parse(action.nextRunAt) <= at && followUpStillOpen(action.schedule, at))
}

export function resolveDelegationReview(state, item, actionId, status, actor = "you") {
  requireValue(status === "reviewed" || status === "dismissed", "Choose how to close the review.")
  const action = state.queue.find((entry) => entry.id === actionId && entry.itemId === item.id)
  if (action?.delegation?.review?.status === status) return state
  requireValue(!item.closedAt && needsDelegationReview(action), "This output review is no longer open.")
  const updated = { ...item }
  event(updated, `${status === "reviewed" ? "Output reviewed" : "Output review dismissed"} by ${actor}: ${action.title || "Agent task"}`)
  const review = { status, at: updated.activity[0].date, actor, subject: "output" }
  return { ...state,
    items: state.items.map((entry) => entry.id === item.id ? updated : entry),
    queue: state.queue.map((entry) => entry === action ? { ...action, delegation: { ...action.delegation, review } } : entry),
  }
}

export function resolveDeployment(state, item, actionId, status, actor = "you") {
  requireValue(status === "done" || status === "dismissed", "Choose how to close the deployment task.")
  const action = state.queue.find((entry) => entry.id === actionId && entry.itemId === item.id)
  const release = action?.delegation?.release
  if (release?.resolution?.status === status) return state
  requireValue(!item.closedAt && needsDeployment(action) && !release.deploying, "This deployment task is no longer open.")
  const updated = { ...item }
  event(updated, `Deployment ${status === "done" ? "marked done" : "dismissed"} by ${actor}: ${action.title || "Agent task"}`)
  const resolution = { status, actor, at: updated.activity[0].date }
  return { ...state, items: state.items.map((entry) => entry === item ? updated : entry),
    queue: state.queue.map((entry) => entry === action ? { ...action, delegation: { ...action.delegation, release: { ...release, resolution } } } : entry) }
}

export function finishManually(action, label) {
  requireValue(["approved", "ready", "scheduled"].includes(action.status) || (action.delegation && action.status === "needs-review"), "This action is no longer available to complete manually.")
  const outcomeLabel = text(label, 120, "Outcome label", true)
  return { ...action, status: "done", completedBy: "user", finishedAt: now(), ...(action.schedule ? { nextRunAt: null } : {}),
    ...(outcomeLabel && { outcomeLabel }) }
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

export function correctItem(item, input, actor) {
  const title = text(input.title, 250, "Item title", true)
  const summary = text(input.summary, 3000, "Item summary", true)
  requireValue(title || summary, "Say what should be corrected on the item.")
  const changes = { ...(title && { title }), ...(summary && { summary }) }
  if (Object.entries(changes).every(([key, value]) => item[key] === value)) return item
  const updated = { ...item, ...changes, corrections: { ...item.corrections, ...changes } }
  event(updated, `Item corrected by ${actor}`)
  return updated
}

export function patchItem(item, input, { actor = "you", queue = [] } = {}) {
  const result = { ...item, overrides: { ...item.overrides } }
  if (input.reviewSourceUrl !== undefined) {
    const url = link(text(input.reviewSourceUrl, 4000, "Review source link", true))
    if (url) {
      const destination = new URL(url)
      requireValue(!destination.port && reviewSources.includes(sourceForUrl(destination).source) &&
        (destination.pathname !== "/" || destination.hash || destination.search), "Choose a direct link to a reviewable source.")
    }
    if (url !== (item.overrides?.reviewSourceUrl ?? "")) {
      if (url) result.overrides.reviewSourceUrl = url
      else delete result.overrides.reviewSourceUrl
      event(result, `Review source ${url ? "updated" : "reset"} by ${actor}`)
    }
  }
  if (input.disposition != null) result.overrides.disposition = option(input.disposition, dispositions, "disposition")
  if (input.priority != null) {
    result.overrides.priority = option(input.priority, priorities, "priority")
    if (input.priority === "urgent") delete result.overrides.clearedEscalationDue
  }
  if (input.theme != null) result.overrides.theme = text(input.theme, 100, "Theme", true)
  if (input.due != null) {
    const due = date(input.due, "Response target", true)
    if (due !== (item.overrides?.due ?? item.due ?? "")) {
      result.overrides.due = due
      event(result, `Response deadline ${due ? "updated" : "cleared"} by ${actor}`)
    }
  }
  if (input.appointmentAt != null) result.overrides.appointmentAt = date(input.appointmentAt, "Appointment", true)
  if (input.clearEscalation === true && !item.closedAt) {
    const at = Date.now()
    const deadline = itemDeadline(result, pendingRecommendations(result, queue, at).filter((task) => !isUpcomingTask(task, at)))
    const urgent = (result.overrides.priority ?? result.priority) === "urgent"
    const overdue = Date.parse(deadline) < at && result.overrides.clearedEscalationDue !== deadline
    if (urgent) result.overrides.priority = "normal"
    if (overdue) result.overrides.clearedEscalationDue = deadline
    if (urgent || overdue) event(result, `Escalation cleared by ${actor}`)
  }
  if (input.subtask != null) {
    const { id, done } = input.subtask
    const task = item.subtasks?.find((subtask) => subtask.id === id && !subtask.dismissal)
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
    if (!dismissed && item.cosideChat) {
      result.cosideCompleted = itemRecommendations(item).filter((task) => task.id.startsWith("coside:") &&
        !dismissedProposal(item, task) && (!cosideTaskDone(item, task, queue) || item.cosideCompleted?.includes(task.id)))
        .map((task) => task.id)
    }
    result.closureSourceDate = item.messages.at(-1)?.date || result.closedAt
    event(result, dismissed ? `Dismissed by ${actor}` : `Marked done by ${actor}`)
  } else if (input.done === false && item.closedAt) {
    result.closedAt = null
    result.closedBy = null
    result.resolution = null
    event(result, item.closedBy === "dismissed" ? `Restored by ${actor}` : `Reopened by ${actor}`)
  } else if (["disposition", "priority", "theme", "appointmentAt"].some((key) => (key !== "priority" || input.priority != null) && result.overrides[key] !== item.overrides?.[key])) {
    event(result, `Triage updated by ${actor}`)
  }
  return input.title === undefined ? result : correctItem(result, { title: input.title }, actor)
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
