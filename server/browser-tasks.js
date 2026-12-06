import { randomUUID } from "node:crypto"
import { requireValue, text } from "./digest.js"

const leaseMs = 20 * 60_000

function browserEvent(events, type, message, at) {
  return [...(events ?? []), { id: randomUUID(), type, text: message, at }]
}

export function queueBrowserTask(action, at = new Date().toISOString()) {
  return { ...action, status: "ready", delegation: { ...action.delegation, route: "browser",
    events: browserEvent(action.delegation?.events, "handoff", "Waiting for the Chrome agent", at) } }
}

export function browserTaskActive(state) {
  return state.queue.some((action) => action.delegation?.route === "browser" && action.status === "claimed")
}

export function pendingBrowserTask(state) {
  if (!state.browserAccess?.profile) return
  return state.queue.find((action) => action.delegation?.route === "browser" && action.status === "ready" &&
    state.items.some((item) => item.id === action.itemId && !item.closedAt))
}

export function claimBrowserTask(state, action, at = Date.now()) {
  const startedAt = new Date(at).toISOString()
  const claimed = { ...action, status: "claimed", claimedAt: startedAt, claimId: randomUUID(),
    delegation: { ...action.delegation, startedAt,
      events: browserEvent(action.delegation.events, "working", "Chrome agent started the investigation", startedAt) } }
  return {
    state: { ...state, queue: state.queue.map((entry) => entry === action ? claimed : entry) },
    work: { kind: "investigation", actionId: claimed.id, claimId: claimed.claimId, title: action.title, body: action.body,
      browserAccess: state.browserAccess, expiresAt: new Date(at + leaseMs).toISOString() },
  }
}

function browserResult(action, result, finishedAt) {
  const { claimId, ...rest } = action
  return { ...rest, status: "needs-review", result, finishedAt, delegation: { ...action.delegation, finishedAt } }
}

export function finishBrowserTask(state, report, at = Date.now(), retryable = false) {
  const action = state.queue.find((entry) => entry.id === report?.actionId)
  requireValue(action?.delegation?.route === "browser" && action.status === "claimed" && report.claimId === action.claimId &&
    Date.parse(action.claimedAt) + leaseMs > at, "This Chrome investigation claim is no longer active.")
  const result = text(report.result, 12_000, "Investigation result")
  const finished = browserResult(action, result, new Date(at).toISOString())
  if (retryable) finished.delegation.retryable = true
  return { ...state, queue: state.queue.map((entry) => entry === action ? finished : entry) }
}

export function expireBrowserTasks(state, paused, at = Date.now()) {
  if (!browserTaskActive(state) && state.browserAccess?.profile) return state
  const finishedAt = new Date(at).toISOString()
  const queue = state.queue.map((action) => {
    if (action.delegation?.route !== "browser") return action
    if (action.status === "ready" && !state.browserAccess?.profile) {
      return browserResult(action, "Set a Chrome profile in Sources to run this investigation.", finishedAt)
    }
    if (action.status !== "claimed" ||
      (!paused && Date.parse(action.claimedAt) + leaseMs > at)) return action
    return browserResult(action, paused ? "Agent work was paused." : "The Chrome agent stopped before reporting a result.", finishedAt)
  })
  return queue.some((action, index) => action !== state.queue[index]) ? { ...state, queue } : state
}
