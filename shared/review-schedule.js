import { reviewHistory } from "./conversation.js"

export const reviewDays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
export const reviewStepMinutes = 30
export const minutesPerDay = 24 * 60
export const fullReviewDay = { enabled: true, start: 0, end: minutesPerDay }

export function validReviewWindow(window) {
  return typeof window?.enabled === "boolean" &&
    Number.isInteger(window.start) && Number.isInteger(window.end) &&
    window.start >= 0 && window.end <= minutesPerDay && window.start < window.end &&
    window.start % reviewStepMinutes === 0 && window.end % reviewStepMinutes === 0
}

export function reviewWindowOpen(settings, at = Date.now()) {
  if (!settings.minutes || settings.scheduleEnabled === false) return false
  const local = new Date(at)
  const day = (local.getDay() + 6) % reviewDays.length
  const window = settings.scheduleWindows?.[day] ?? fullReviewDay
  const minute = local.getHours() * 60 + local.getMinutes()
  return window.enabled && minute >= window.start && minute < window.end
}

export function scheduledReviewPending(scans) {
  return Boolean(scans.requestedAt && reviewHistory(scans).at(-1)?.type === "scheduled")
}

export function reviewWaitingForWindow(state, at = Date.now()) {
  return scheduledReviewPending(state.scans) && !reviewWindowOpen(state.settings, at)
}

export function scheduledReviewDue(state, createdAt, at = Date.now()) {
  return !state.scans.requestedAt && reviewWindowOpen(state.settings, at) &&
    at - Date.parse(state.scans.finishedAt || createdAt) >= state.settings.minutes * 60_000
}
