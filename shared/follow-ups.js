const dayMs = 86_400_000
const formatters = new Map()

function localParts(time, timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }))
  }
  const parts = Object.fromEntries(formatters.get(timeZone).formatToParts(time).map(({ type, value }) => [type, value]))
  return { day: parts.year + "-" + parts.month + "-" + parts.day, time: parts.hour + ":" + parts.minute }
}

export const calendarDay = (time, timeZone) => localParts(time, timeZone).day
export const shiftDay = (day, days) => new Date(Date.parse(day + "T00:00:00Z") + days * dayMs).toISOString().slice(0, 10)

function wallTime(day, time, timeZone) {
  const expected = Date.parse(day + "T" + time + ":00Z")
  let instant = expected
  for (let attempt = 0; attempt < 3; attempt++) {
    const actual = localParts(instant, timeZone)
    if (actual.day === day && actual.time === time) return instant
    instant += expected - Date.parse(actual.day + "T" + actual.time + ":00Z")
  }
  // A wall time can be missing on the day clocks advance.
  return null
}

export function nextFollowUp(schedule, after = Date.now(), tomorrow = false) {
  let day = calendarDay(after, schedule.timeZone)
  if (tomorrow) day = shiftDay(day, 1)
  while (day <= schedule.through) {
    const instant = wallTime(day, schedule.time, schedule.timeZone)
    if (instant != null && instant > after) return new Date(instant).toISOString()
    day = shiftDay(day, 1)
  }
  return null
}

export function followUpStillOpen(schedule, at = Date.now()) {
  return calendarDay(at, schedule.timeZone) <= schedule.through
}
