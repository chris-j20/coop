import { randomUUID } from "node:crypto"
import { ingest, recordReview, requireValue, reviewSources, text } from "./digest.js"
import { pendingContextReply } from "../shared/item-actions.js"
import { reviewWaitingForWindow } from "../shared/review-schedule.js"

const claimDuration = 20 * 60_000
const day = 86_400_000

function enabledSources(state) {
  return reviewSources.filter((source) => state.sourceCoverage?.[source]?.enabled)
}

function requestedSources(state) {
  if (!state.scans.requestedAt) return []
  const target = state.scans.requestedSource
  if (target && !state.sourceCoverage && reviewSources.includes(target)) return [target]
  return enabledSources(state).filter((source) => !target || source === target)
}

export function sourceReviewActive(state, at = Date.now()) {
  const claim = state.sourceReview?.claim
  return Boolean(claim && claim.request === state.scans.requestedAt &&
    requestedSources(state).includes(claim.source) && Date.parse(claim.expiresAt) > at)
}

function saveEvent(state, source, at, outcome, summary, progress) {
  const review = state.sourceReview ?? {}
  const events = [...(review.events ?? []), { id: randomUUID(), source, at, type: outcome, summary }].slice(-160)
  const sources = progress ? { ...review.sources, [source]: { ...review.sources?.[source], ...progress } } : review.sources
  return { ...state, sourceReview: { ...review, events, sources } }
}

export function sourceStatus(state, paused, at = Date.now()) {
  const review = state.sourceReview
  const requested = requestedSources(state)
  const working = !paused && sourceReviewActive(state, at) ? review.claim.source : null
  return {
    events: review?.events ?? [],
    sources: [...new Set([...enabledSources(state), ...requested])].map((id) => {
      const progress = review?.sources?.[id]
      return {
        id, lastSyncedAt: progress?.lastSyncedAt, error: progress?.error,
        running: working === id,
        waiting: !paused && working !== id && requested.includes(id) && progress?.request !== state.scans.requestedAt,
      }
    }),
  }
}

export function expireSourceClaim(state, at = Date.now(), paused = false) {
  const claim = state.sourceReview?.claim
  if (!claim || (!paused && sourceReviewActive(state, at))) return state
  const next = { ...state, sourceReview: { ...state.sourceReview, claim: null } }
  const summary = paused ? "The review was paused." : "The review stopped before reporting a result."
  return saveEvent(next, claim.source, new Date(at).toISOString(), "failed", summary, { error: summary })
}

export function retryFailedSources(state, target) {
  const request = state.scans.requestedAt
  const previous = state.sourceReview
  if (!request || previous?.claim) return state
  const failed = Object.entries(previous?.sources ?? {}).filter(([source, entry]) =>
    (!target || source === target) && entry.request === request && entry.error)
  if (!failed.length) return state
  const sources = { ...previous.sources }
  for (const [source, entry] of failed) sources[source] = { ...entry, request: null }
  return { ...state, sourceReview: { ...previous, sources } }
}

export function claimSource(state, at = Date.now(), target) {
  if (state.sourceReview?.claim || (!target && reviewWaitingForWindow(state, at))) return null
  const request = state.scans.requestedAt
  const source = requestedSources(state).find((id) => (!target || id === target) && state.sourceReview?.sources?.[id]?.request !== request)
  if (!source) return null
  const progress = state.sourceReview?.sources?.[source]
  const startedAt = new Date(at).toISOString()
  const claim = { id: randomUUID(), source, request, startedAt, expiresAt: new Date(at + claimDuration).toISOString() }
  const next = saveEvent(state, source, startedAt, "started", undefined, { error: null })
  next.sourceReview.claim = claim
  const relevant = (item) => item.source === source || item.messages?.some((message) => message.source === source)
  const contextReviews = state.items.filter((item) => {
    const reply = pendingContextReply(item)
    return reply && (reply.reviewSource ? reply.reviewSource === source : relevant(item))
  })
  return {
    state: next,
    work: {
      claimId: claim.id, source, startedAt, expiresAt: claim.expiresAt,
      since: progress?.checkedThrough ?? state.scans.lastSuccess ?? new Date(Date.parse(request) - state.settings.days * day).toISOString(),
      advice: state.sourceCoverage?.[source]?.advice ?? "",
      browserAccess: state.browserAccess ?? null,
      guidance: (state.guidance ?? []).filter((entry) => !entry.source || entry.source === source),
      folders: state.folders ?? [], contextReviews,
      outstanding: state.items.filter((item) => relevant(item) && !item.closedAt && !contextReviews.includes(item)),
    },
  }
}

export function finishSource(state, input, at = Date.now()) {
  const claim = state.sourceReview?.claim
  requireValue(sourceReviewActive(state, at) && input?.claimId === claim.id, "This source review claim is no longer active.")
  requireValue(typeof input.success === "boolean", "Report whether the source was checked.")
  const summary = text(input.summary, 3000, "Source review summary")
  const items = input.items ?? []
  requireValue(Array.isArray(items) && (input.success || !items.length), "Provide findings only for a completed review.")
  requireValue(items.every((item) => item?.source === claim.source ||
    (item?.reviewReplyId && state.items.some((entry) => entry.id === item.id && entry.source === item.source &&
      pendingContextReply(entry)?.reviewSource === claim.source))), "Findings must belong to the claimed source.")
  const { updated, ...nextState } = items.length ? ingest(state, items) : state
  const finishedAt = new Date(at).toISOString()
  const next = saveEvent(nextState, claim.source, finishedAt, input.success ? "finished" : "failed", summary, {
    request: claim.request, error: input.success ? null : summary,
    ...(input.success && { lastSyncedAt: finishedAt, checkedThrough: claim.startedAt }),
  })
  next.sourceReview.claim = null
  const results = requestedSources(state).map((source) => next.sourceReview.sources[source])
  if (results.every((result) => result?.request === claim.request)) {
    const errors = results.filter((result) => result.error).length
    next.scans = recordReview(next.scans, errors ? "failed" : "finished", errors
      ? `${errors} of ${results.length} sources could not be reviewed. See source activity for details.`
      : `Reviewed ${results.length} ${results.length === 1 ? "source" : "sources"}.`)
    if (state.scans.requestedSource) next.scans.lastSuccess = state.scans.lastSuccess
  }
  return next
}
