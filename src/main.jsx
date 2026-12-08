import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import Markdown from "react-markdown"
import { Slider } from "radix-ui"
import { useDefaultLayout } from "react-resizable-panels"
import { Activity, ArrowLeft, ArrowUp, ArrowUpRight, Bot, CalendarClock, Check, CheckCircle2, ChevronLeft, ChevronRight, Circle, CircleDot, CircleX, Cog, Copy, Download, Ellipsis, FileDiff, FileText, FolderClosed, FolderInput, FolderOpen, Inbox, Link, ListFilter, ListTodo, LoaderCircle, PersonStanding, Pipette, Play, Plus, RefreshCw, RotateCcw, Send, Sparkles, SquareCheck, Tags, UserRound, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group"
import codexAppIcon from "@/assets/codex-app.png"
import xLogo from "@/assets/x-logo.svg"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { AgentSettings } from "@/components/agent-settings"
import { awaitsDeployment, canDelegateQueuedTask, delegationReviewReason, hasItemActions, isActiveAction, isUpcomingTask, itemDeadline, itemRecommendations, itemThemes, legacyHandoffFailure, manualUnreadPrefix, needsDelegationReview, needsDeployment, pendingContextReply, pendingRecommendations, requiresHuman } from "../shared/item-actions.js"
import { capturedBrief, conversationEntries, groupReplyEffects, groupTaskChanges, groupTimelineTimes, reviewHistory, taskActivityParts } from "../shared/conversation.js"
import { folderPaths, folderSubtreeIds, folderTree } from "../shared/folders.js"
import { attachmentImages, attachmentLimits, maxAttachmentBytes, maxAttachments, maxMessageAttachmentBytes } from "../shared/attachments.js"
import { allInboxesId, cosideUrl, inboxPath, itemPath, readRoute } from "../shared/routes.js"
import { useItemNotifications } from "./item-notifications.js"
import { applyTint, readTint, saveTint, tintContrast, tintPresets } from "./primary-tint.js"
import { taskSource } from "../shared/task-source.js"
import { fullReviewDay, minutesPerDay, reviewDays, reviewStepMinutes } from "../shared/review-schedule.js"
import "@fontsource-variable/geist"
import "./index.css"

const stages = [["Inbox", Inbox], ["Queue", Bot], ["Completed", SquareCheck], ["Activity", Activity]]
const names = { coside: "Coside", coop: "Coop", gmail: "Gmail", outlook: "Outlook", slack: "Slack", linear: "Linear", figma: "Figma", notion: "Notion", calendar: "Calendar", firebase: "Firebase", x: "𝕏", agent: "Agent" }
const favicons = { gmail: "gmail.ico", outlook: "outlook.ico", slack: "slack.png", linear: "linear.ico", figma: "figma.png", notion: "notion.ico", calendar: "calendar.ico", firebase: "firebase.png" }
const sourceImages = { coside: "/source-icons/coside.svg", coop: "/coop.svg", x: xLogo }
const priorityLabels = { urgent: "Escalated", today: "Due today", normal: "Normal", low: "Low" }
const actionStatuses = {
  approved: ["Approved", "indigo"], ready: ["Ready for agent", "indigo"], scheduled: ["Scheduled", "indigo"], claimed: ["In progress", "indigo"],
  done: ["Work done", "green"], expired: ["Ended", "muted"], "needs-review": ["Needs review", "amber"], skipped: ["Skipped", "muted"], cancelled: ["Cancelled", "muted"], dismissed: ["Dismissed", "muted"],
}
const waitingForChrome = (action) => action.status === "ready" && action.delegation?.route === "browser"
const chromeWaitingStatus = ["Waiting for Chrome", "indigo"]
const actionStatus = (action) => waitingForChrome(action) ? chromeWaitingStatus : actionStatuses[action.status]
const manualStatus = ["Done", "green"]
const releaseStatuses = { "awaiting-deploy": ["Awaiting deploy", "amber"], "awaiting-backend-deploy": ["Awaiting backend deploy", "amber"], "rebuild-required": ["Rebuild required", "amber"], deployed: ["Deployed", "green"] }
function releaseStatus(action) {
  const release = action?.delegation?.release
  if (release?.deploying) return ["Deploying", "indigo"]
  if (release?.resolution?.status === "dismissed") return ["Deployment dismissed", "muted"]
  if (release?.resolution?.status === "done") return ["Deploy marked done", "green"]
  if (release?.resolution?.status === "deployed") return releaseStatuses.deployed
  if (release?.rebuildRequired) return releaseStatuses["rebuild-required"]
  if (awaitsDeployment(action) && action.delegation.review) return null
  return releaseStatuses[release?.status]
}
const completedWithoutDeploy = (action) => awaitsDeployment(action) && Boolean(action.finishedAt || action.delegation.release.deploying)
const runNotDone = (action) => action?.status === "needs-review" && action.delegation?.retryable === true
const dispositions = ["Must act", "Can contribute", "FYI", "Ignored"]
const processedDispositions = dispositions.slice(1)
const allInboxes = { id: allInboxesId, name: "All inboxes" }
const actorNames = { coop: "Coop", codex: "Codex", subagent: "Subagent", task: "Task" }
const actorName = (actor) => actor === "coop" ? actorNames.coop : actor
const activityLabel = (value) => value.startsWith("coop logged:")
  ? value.replace(/^coop/, "Coop") : value.replace(/ by coop(?=:|$)/, " by Coop")
const allFolders = ":all-folders"
const rootFolder = ":root"
const inboxColors = ["#e98b7c", "#7da9ed", "#79c79b", "#ad96e5", "#ddc153", "#e8a66c", "#df8cb8", "#72c4c6"]
const dateTime = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
const completionDay = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" })
const completionDayWithYear = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" })
const taskDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" })
const taskDeadline = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" })
const compactViewport = window.matchMedia("(max-width: 720px)")
const fullScreenRunViewport = window.matchMedia("(max-width: 720px), (max-height: 500px) and (pointer: coarse)")
const runDismissDistance = 80
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")
const systemDark = window.matchMedia("(prefers-color-scheme: dark)")
const hasMobileWebKit = CSS.supports("-webkit-touch-callout: none") && window.matchMedia("(pointer: coarse)").matches
const appearances = [["system", "System"], ["light", "Light"], ["dark", "Dark"]]
let appearance = "system"
try {
  const saved = localStorage.getItem("coop:appearance")
  if (appearances.some(([id]) => id === saved)) appearance = saved
} catch {}

function updateAppearance() {
  const dark = appearance === "dark" || (appearance === "system" && systemDark.matches)
  document.documentElement.classList.toggle("dark", dark)
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#191919" : "#fafafa")
}

function setAppearance(value) {
  appearance = value
  try { localStorage.setItem("coop:appearance", value) } catch {}
  updateAppearance()
}

updateAppearance()
systemDark.addEventListener("change", updateAppearance)

function subscribeViewport(listener) {
  compactViewport.addEventListener("change", listener)
  return () => compactViewport.removeEventListener("change", listener)
}

function animateView(type, update) {
  if (reducedMotion.matches || !document.startViewTransition || !CSS.supports("selector(:active-view-transition-type(detail))")) {
    update()
    return
  }
  const transition = document.startViewTransition({ types: [type], update: () => flushSync(update) })
  void transition.ready.catch(() => {}) // Rapid navigation can supersede the animation.
  return transition.updateCallbackDone
}

function dateLabel(value) { return value ? dateTime.format(new Date(value)) : "" }
function localDateInput(value) {
  const parsed = new Date(value)
  return value && Number.isFinite(parsed.getTime()) ? new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : ""
}

function scheduleLabel(schedule) {
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" })
    .format(new Date("2000-01-01T" + schedule.time + ":00Z"))
  const end = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
    .format(new Date(schedule.through + "T00:00:00Z"))
  return "Daily at " + time + " through " + end + " · " + schedule.timeZone
}

const sourceIdentityCache = new Map()

function useSourceReference(reference) {
  const origin = reference?.source === "website" ? new URL(reference.url).origin : null
  const [resolved, setResolved] = useState(null)
  useEffect(() => {
    if (!origin) return
    if (!sourceIdentityCache.has(origin)) {
      if (sourceIdentityCache.size >= 256) sourceIdentityCache.delete(sourceIdentityCache.keys().next().value)
      sourceIdentityCache.set(origin, api("source-identity?origin=" + encodeURIComponent(origin)).catch(() => null))
    }
    let active = true
    sourceIdentityCache.get(origin).then((identity) => {
      if (active && identity) setResolved({ origin, identity })
    })
    return () => { active = false }
  }, [origin])
  if (!origin || resolved?.origin !== origin) return reference
  return { ...reference, name: resolved.identity.name || reference.name, image: resolved.identity.image }
}

function SourceIcon({ source, image }) {
  const [broken, setBroken] = useState(null)
  const favicon = image ?? sourceImages[source] ?? (favicons[source] && "/source-icons/" + favicons[source])
  const Symbol = source === "agent" ? Sparkles : source === "website" ? Link : Circle
  return <span className={"source-icon source-" + source} aria-hidden="true">
    {favicon && favicon !== broken ? <img src={favicon} alt="" width={16} height={16} onError={() => setBroken(favicon)} /> : <Symbol size={15} />}
  </span>
}

function SourceLink({ source, url, contact, compact = false, reference }) {
  const name = reference?.name ?? names[source]
  const sourceLabel = name || "Source"
  if (reference) {
    source = reference.source
    url = reference.url
    contact = null
  }
  const linkLabel = `${reference ? "View" : "Open"} in ${sourceLabel}`
  const label = contact || (url ? linkLabel : name)
  if (!url && compact) return <span className="source-unlinked" role="img" aria-label={sourceLabel} title={sourceLabel}><SourceIcon source={source} /></span>
  if (!label) return null
  const content = <>
    {(name || url) && <SourceIcon source={source} image={reference?.image} />}
    {!compact && <><span>{label}</span>{url && <ArrowUpRight size={13} aria-hidden="true" />}</>}
  </>
  if (!url) return <span className="detail-source">{content}</span>
  return <a className={compact ? "source-link compact" : "source-link detail-source"} href={url} target="_blank" rel="noreferrer"
    aria-label={compact ? linkLabel : contact ? `${contact} · ${linkLabel}` : undefined} title={linkLabel}>
    {content}
  </a>
}

function MarkdownText({ children }) {
  return <div className="markdown"><Markdown disallowedElements={["img", "h1", "h2", "h3", "h4", "h5", "h6"]} unwrapDisallowed
    components={{ a: ({ href, children: content }) => href?.startsWith("https://") ? <a href={href} target="_blank" rel="noreferrer">{content}</a> : <span>{content}</span> }}
  >{children}</Markdown></div>
}

async function api(path, { method = "GET", body, inbox } = {}) {
  const response = await fetch("/api/" + path, {
    method, headers: { "Content-Type": "application/json", "X-Coop-Client": "1", ...(inbox ? { "X-Coop-Inbox": inbox } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    const result = await response.json().catch(() => ({}))
    throw new Error(result.error || "Coop could not finish the request.")
  }
  return response.json()
}

const itemKey = (inboxId, id) => `${inboxId}/item/${id}`

function visibleItem(item, state, inbox) {
  const at = Date.now()
  const values = { ...item, ...item.overrides, inbox, key: itemKey(inbox.id, item.id) }
  values.folder = state.folders?.find((folder) => folder.id === item.folderId)
  values.person ||= item.recipient
  values.themeLabels = itemThemes(item)
  values.sourceIds = [...new Set([item.source, ...item.messages.map((message) => message.source), ...item.findings.map((finding) => finding.source)])]
  const itemActions = state.queue.filter((entry) => entry.itemId === item.id)
  if (item.source === "manual") {
    const tasks = [...itemActions, ...itemRecommendations(item)].filter((entry) => entry.kind === "task")
    if (tasks.length) {
      values.sourceReference = taskSource(item.openingRequest?.body, tasks.map(({ body }) => body).join("\n"), item.summary)
      if (!values.sourceReference && capturedBrief(item)) values.sourceReference = { source: "coop", name: names.coop }
    }
  }
  if (values.reviewSourceUrl) {
    const reference = taskSource(values.reviewSourceUrl)
    if (item.overrides?.reviewSourceUrl || (item.messages.some(({ linearAppNotification }) => linearAppNotification)
      && (!state.sourceCoverage || state.sourceCoverage[reference?.source]?.enabled))) {
      values.sourceReference = reference
    }
  }
  if (item.cosideChat) values.sourceReference = {
    source: "coside", name: names.coside, url: cosideUrl(state.cosideWebUrl, item.cosideChat.key),
  }
  if (values.sourceReference && !values.sourceIds.includes(values.sourceReference.source)) values.sourceIds.push(values.sourceReference.source)
  values.sourceUrl = item.url || [...item.messages].reverse().find((message) => message.source === item.source && message.url)?.url
  values.appointmentAt ??= item.messages.find((message) => message.source === "calendar" && Date.parse(message.date) > at)?.date
  values.pending = item.closedAt ? [] : pendingRecommendations(item, state.queue, at)
  values.upcomingTasks = values.pending.filter((entry) => isUpcomingTask(entry, at))
  values.actionable = values.pending.filter((entry) => !isUpcomingTask(entry, at))
  values.coordinatorReady = state.coordinatorReady
  values.chromePaired = state.chromePaired
  values.unread = typeof state.unreadItems?.[item.id] === "string"
  values.working = state.coordinatorWorkingOn === item.id || itemActions.some((entry) => entry.status === "claimed")
  values.waitingForChrome = itemActions.some(waitingForChrome)
  values.waitingForWorker = itemActions.some((entry) => ["approved", "ready"].includes(entry.status) && !requiresHuman(entry))
  const appointment = item.closedBy !== "dismissed" && Date.parse(values.appointmentAt) > at ? values.appointmentAt : null
  const nextTask = values.upcomingTasks.map((entry) => entry.availableAt).sort()[0]
  const actions = itemActions.filter((entry) => !["cancelled", "dismissed"].includes(entry.status))
  const latestAttempts = new Map(actions.map((entry) => [entry.recommendationId || entry.id, entry]))
  values.reviewCount = actions.filter(needsDelegationReview).length
  values.deploymentPending = actions.some(needsDeployment)
  const activeWork = values.reviewCount || values.deploymentPending || actions.some(isActiveAction) ||
    [...latestAttempts.values()].some((entry) => entry.status === "needs-review" && !entry.delegation)
  const onlyUpcomingTasks = !values.actionable.length && !values.working && !activeWork && !pendingContextReply(item) &&
    !item.subtasks?.some((task) => !task.done && !task.dismissal)
  values.upcomingAt = values.reviewCount || values.deploymentPending ? undefined : appointment || (onlyUpcomingTasks ? nextTask : undefined)
  values.responseDue = values.due
  values.due = itemDeadline(item, values.actionable)
  values.overdue = Boolean(!item.closedAt && !values.upcomingAt && values.due && Date.parse(values.due) < at)
  values.escalated = !item.closedAt && (values.priority === "urgent" || (values.overdue && values.due !== item.overrides?.clearedEscalationDue))
  return values
}

function filterRank(item) {
  if (item.escalated) return 0
  if (item.priority === "today") return 1
  return item.priority === "normal" ? 2 : 3
}

function workLabel(item, actions) {
  const recent = [...actions].reverse().find((action) => action.itemId === item.id && action.status !== "cancelled")
  if (item.closedBy === "source") return ["Resolved at source", "green"]
  if (item.closedBy === "agent") return ["Work done", "green"]
  if (item.closedBy === "dismissed") return ["Dismissed", "muted"]
  if (item.closedAt) return ["Completed", "green"]
  if (releaseStatus(recent)) return releaseStatus(recent)
  if (item.working) return [<><LoaderCircle aria-hidden="true" /><span className="sr-only">Working</span></>, "working"]
  if (item.waitingForChrome) return item.chromePaired ? chromeWaitingStatus : ["Pair Chrome", "amber"]
  if (item.waitingForWorker) return ["Queued", "indigo"]
  if (pendingContextReply(item)) return ["Reply awaiting review", "indigo"]
  if (item.reviewCount) return [item.reviewCount + " to review", "amber"]
  const tasks = item.actionable
  if (tasks.length && tasks.every(requiresHuman)) return ["Needs human", "amber"]
  if (tasks.length > 1) return [tasks.length + " proposed", "indigo"]
  if (tasks[0]?.retryActionId) return [runNotDone(actions.find(({ id }) => id === tasks[0].retryActionId)) ? "Try again" : "Needs review", "amber"]
  if (tasks[0]?.kind === "reply") return ["Draft ready", "teal"]
  if (tasks[0]?.schedule) return ["Follow-up proposed", "indigo"]
  if (tasks.length) return ["Action proposed", "indigo"]
  if (item.upcomingAt) {
    const count = item.upcomingTasks.length
    return count ? [<>{count}<CalendarClock aria-hidden="true" /><span className="sr-only"> upcoming {count === 1 ? "task" : "tasks"}</span></>, "muted"] : null
  }
  if (recent?.status === "scheduled") return ["Scheduled", "indigo"]
  if (recent?.status === "claimed") return ["In progress", "indigo"]
  if ((recent?.status === "needs-review" && !recent.delegation) || recent?.status === "skipped") return ["Needs review", "amber"]
  if (item.enrichment && !item.enrichment.completedAt) return ["Needs enrichment", "muted"]
  if (recent?.status === "done" || recent?.status === "expired") return ["Awaiting follow-up", "muted"]
  if (item.disposition !== "Must act") return [item.disposition, "muted"]
  return null
}

function Status({ value, children }) {
  return value && <Badge variant="secondary" className={"state-badge tone-" + value[1]} title={value[2]}>{value[0]}{children}</Badge>
}

function CountBadge({ count, urgent }) {
  return <span className={"stage-count" + (urgent && count > 0 ? " urgent-count" : "")} aria-live="polite"><span key={count}>{count}</span></span>
}

function useUpcomingExpansion(view) {
  const key = `coop:upcoming:${view}`
  const [expanded, setExpanded] = useState(() => {
    try { return localStorage.getItem(key) !== "collapsed" } catch { return true }
  })
  function toggle() {
    const next = !expanded
    setExpanded(next)
    try { localStorage.setItem(key, next ? "expanded" : "collapsed") } catch {}
  }
  return [expanded, toggle]
}

function priority(item) {
  if (item.closedAt || item.upcomingAt) return null
  if (item.overdue && item.escalated) {
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(item.due)) / 60_000))
    const hours = Math.floor(minutes / 60)
    const days = Math.floor(hours / 24)
    let age = "<1 min"
    if (days) age = days === 1 ? "1 day" : days + " days"
    else if (hours) age = hours + " hr"
    else if (minutes > 0) age = minutes + " min"
    return [age, "red", "Overdue by " + (minutes > 0 ? age : "less than a minute")]
  }
  if (item.priority === "urgent") return ["Escalated", "red"]
  if (item.priority === "today") return ["Due today", "amber"]
  return null
}

function Choice({ label, value, onChange, options, compact = true, borderless = false, disabled, onCloseAutoFocus }) {
  const triggerClass = compact ? "compact-select" : "w-full"
  return <Select value={value} onValueChange={onChange} disabled={disabled}>
    <SelectTrigger aria-label={label} size="sm" className={borderless ? `${triggerClass} inbox-picker-trigger` : triggerClass}><SelectValue placeholder={label} /></SelectTrigger>
    <SelectContent position="popper" className={borderless ? "inbox-picker-menu border-0 shadow-lg" : undefined} onCloseAutoFocus={onCloseAutoFocus}>
      {options.map(([key, option]) => <SelectItem key={key} value={key}>{option}</SelectItem>)}
    </SelectContent>
  </Select>
}

function ItemLink({ inboxId, itemId, onOpen, ...props }) {
  return <a {...props} href={itemPath(inboxId, itemId)} onClick={(event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onOpen()
  }} />
}

function Row({ item, queue, selected, current, onSelect, queueAction, reviewReply, departure, showInbox, showColor, showDone, currentFolder }) {
  const sourceReference = useSourceReference(item.sourceReference)
  const completed = departure ? departure === "Completed" || departure === "Done manually" : showDone
  const label = reviewReply ? ["Reply awaiting review", "indigo"]
    : queueAction ? (queueAction.completedBy === "user" ? manualStatus
      : waitingForChrome(queueAction) && !item.chromePaired ? ["Pair Chrome", "amber"] : actionStatus(queueAction)) : workLabel(item, queue)
  const title = queueAction?.title || item.title
  const context = queueAction ? [queueAction.title ? item.title : "", queueAction.recipient || (queueAction.nextRunAt ? "Next " + dateLabel(queueAction.nextRunAt) : "")].filter(Boolean)
    : reviewReply ? [reviewReply.body.slice(0, 160)] : [item.upcomingAt && (item.upcomingAt === item.appointmentAt ? dateLabel(item.upcomingAt) : taskDate.format(new Date(item.upcomingAt))), sourceReference?.name || item.person || names[item.source]].filter(Boolean)
  const location = item.folder && item.folder.id !== currentFolder ? <FolderName folder={item.folder} inbox={item.inbox} />
    : showInbox && !item.folderId ? <span className="folder-name"><InboxPickerMark inbox={item.inbox} /><span>{item.inbox.name}</span></span> : null
  const color = item.folder?.color ?? (showColor ? item.inbox.color : undefined)
  const text = <span className="row-text">
    <span className="row-title">
      {item.unread && <span className="row-unread-dot" aria-hidden="true" />}
      <span className="row-title-copy">{title}</span>
      {item.unread && <span className="sr-only">Unread</span>}
    </span>
    {(location || context.length > 0) && <span className="row-context">
      {location}{context.length > 0 && <span className="row-context-copy">{location && "· "}{context.join(" · ")}</span>}
    </span>}
  </span>
  return <div className={"item-row" + (color ? " inbox-row" : "") + (departure ? " departed-row" : "") + (selected ? " selected" : "")}
    style={color ? { "--inbox-color": color } : undefined} title={showInbox ? item.inbox.name : undefined}>
    <SourceLink source={item.source} url={item.sourceUrl} reference={sourceReference} compact />
    <ItemLink inboxId={item.inbox.id} itemId={item.id} className="row-select" onOpen={onSelect} aria-current={current ? "page" : undefined}>
      {showInbox && item.folderId && <span className="sr-only">{item.inbox.name} inbox</span>}
      {text}
      <span className="row-badges">{completed
        ? <><CheckCircle2 size={16} className="completed-task-icon" aria-hidden="true" /><span className="sr-only">Done</span></>
        : departure
        ? <Badge variant="secondary" className={"state-badge departure-marker tone-" + (departure === "Dismissed" ? "muted" : "indigo")}>{departure}</Badge>
        : <><Status value={priority(item)} /><Status value={label} /></>}</span>
    </ItemLink>
  </div>
}

function completedByDay(entries) {
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const days = new Map()
  for (const row of entries) {
    const date = new Date(row.item.closedAt)
    const day = date.toDateString()
    if (!days.has(day)) {
      const formatter = date.getFullYear() === today.getFullYear() ? completionDay : completionDayWithYear
      const label = day === today.toDateString() ? "Today" : day === yesterday.toDateString() ? "Yesterday" : formatter.format(date)
      days.set(day, { label, entries: [], showDone: true })
    }
    days.get(day).entries.push(row)
  }
  return [...days.values()]
}

function InboxCompletionReceipts({ scope, groups, itemsByKey, setDepartures }) {
  const prior = useRef(null)
  useLayoutEffect(() => {
    const current = groups.flatMap(({ label, shown }) => shown.flatMap((row, index) =>
      row.departure || row.item.closedAt ? [] : [{ ...row, scope, group: label, index }]))
    const previous = prior.current
    prior.current = { scope, rows: current }
    if (previous?.scope !== scope) return
    const receipts = previous.rows.flatMap((row) => {
      const item = itemsByKey.get(row.item.key)
      return item?.closedAt ? [{ ...row, departure: item.closedBy === "dismissed" ? "Dismissed" : "Completed" }] : []
    })
    if (receipts.length) setDepartures((existing) => {
      const added = receipts.filter((row) => !existing.some((entry) => entry.scope === scope && entry.id === row.id))
      return added.length ? [...existing, ...added] : existing
    })
  }, [scope, groups, itemsByKey, setDepartures])
  return null
}

function InboxName({ inbox, showIcon = false }) {
  return <span className="inbox-name">{showIcon ? <InboxPickerMark inbox={inbox} /> : inbox.color && <span className="inbox-color" style={{ backgroundColor: inbox.color }} aria-hidden="true" />}
    <span>{inbox.name}</span>
  </span>
}

function FolderName({ folder, inbox }) {
  return <span className="folder-name"><FolderClosed size={15} aria-hidden="true" style={{ color: folder.color ?? inbox.color }} /><span>{folder.name}</span></span>
}

function runIdentity(delegation) {
  if (delegation.route === "browser") return { actor: "subagent", label: "Chrome agent" }
  if (delegation.route === "subagent") return { actor: "codex", label: "Codex" }
  if (delegation.route === "project" || delegation.project || delegation.threadId) {
    return { actor: "codex", label: delegation.project ? `Codex · ${delegation.project}` : "Codex project thread" }
  }
  if (delegation.route === "queue") return { actor: "task", label: "Agent queue" }
  return { actor: "coop", label: "Assigned to Coop" }
}

function runLabel(action) {
  if (completedWithoutDeploy(action)) return "Completed without deploy"
  if (action.status === "claimed") return "Working"
  if (waitingForChrome(action)) return "Waiting for the Chrome agent"
  if (runNotDone(action)) return "Not done"
  if (releaseStatus(action)) return releaseStatus(action)[0]
  const review = action.delegation.review?.status
  if (review) return review === "reviewed" ? "Reviewed" : "Review dismissed"
  if (needsDelegationReview(action)) return "Needs human review"
  return actionStatuses[action.status]?.[0] || "Run ended"
}

function runOutcome(action, chromePaired) {
  if (waitingForChrome(action) && !chromePaired) return "Pair this inbox’s Chrome profile in Settings → Sources to start."
  const label = runLabel(action)
  if (label === "Working" || !action.finishedAt) return label
  if (legacyHandoffFailure(action)) return `${label} · ${delegationReviewReason(action)}`
  let summary = action.result
  if (completedWithoutDeploy(action) || summary === "Codex finished its turn. Review the result below.") {
    const finalMessage = action.delegation.events?.findLast(({ type }) => type === "message")?.text
    summary = finalMessage?.trim().split(/\n\s*\n/, 1)[0] || (completedWithoutDeploy(action) ? "" : delegationReviewReason(action))
  }
  return summary?.startsWith(`${label} `) ? summary : [label, summary].filter(Boolean).join(" · ")
}

function RunStateIcon({ action }) {
  if (completedWithoutDeploy(action) || action.status === "done") return <CheckCircle2 className="completed-task-icon" aria-hidden="true" />
  if (action.status === "claimed") return <LoaderCircle className="run-working" aria-hidden="true" />
  if (runNotDone(action)) return <CircleX className="run-not-done" aria-hidden="true" />
  return <ActorIcon actor={runIdentity(action.delegation).actor} />
}

function runReceipt(action) {
  const review = action.delegation.review
  const deployment = action.delegation.release?.resolution
  const resolution = deployment ?? review
  if (!resolution) return null
  const { status, actor, at } = resolution
  const subject = review?.subject === "output" ? "Output" : "Run"
  const label = deployment ? { done: "Deployment marked done", dismissed: "Deployment dismissed", deployed: "Deployed" }[status]
    : status === "dismissed" ? `${subject} review dismissed` : `${subject} reviewed`
  return { at, label: `${label} by ${actorName(actor)}`, dismissed: status === "dismissed" }
}

function RunFollowUp({ action, closed, onDeployment, onReviewRun }) {
  const receipt = runReceipt(action)
  if (receipt) {
    const Icon = receipt.dismissed ? CircleX : CheckCircle2
    return <div className={"reply-receipt run-follow-up" + (receipt.dismissed ? " run-follow-up-dismissed" : "")}>
      <Icon aria-hidden="true" /><span>{receipt.label}</span>
      <time className="sr-only" dateTime={receipt.at}>{dateLabel(receipt.at)}</time>
    </div>
  }
  if (closed) return null
  if (needsDeployment(action)) {
    const { status, deploying, rebuildRequired, error } = action.delegation.release
    const title = releaseStatus(action)[0]
    return <section className="run-follow-up" aria-label={title}>
      <div className="run-follow-up-controls"><strong>{title}</strong>
        {status === "awaiting-deploy" && <Button size="xs" disabled={deploying || rebuildRequired} onClick={() => void onDeployment(action.id, "deploy").catch(() => {})}><Bot /> Deploy</Button>}
        <Button size="xs" variant="ghost" disabled={deploying} onClick={() => void onDeployment(action.id, "done").catch(() => {})}><UserRound /> Done</Button>
        <Button size="xs" variant="ghost" disabled={deploying} onClick={() => void onDeployment(action.id, "dismissed").catch(() => {})}><X /> Dismiss</Button>
      </div>
      {error && <p className="run-follow-up-note" role="status">{error}</p>}
    </section>
  }
  if (!needsDelegationReview(action)) return null
  return <section className="run-follow-up" aria-label="Review output">
    <div className="run-follow-up-controls"><strong>Review output</strong>
      <Button size="xs" variant="outline" onClick={() => void onReviewRun(action.id, "reviewed").catch(() => {})}><UserRound /> Mark reviewed</Button>
      <Button size="xs" variant="outline" onClick={() => void onReviewRun(action.id, "dismissed").catch(() => {})}><X /> Dismiss</Button>
    </div>
    <div className="run-follow-up-note"><MarkdownText>{delegationReviewReason(action)}</MarkdownText></div>
    <RunOutputFiles action={action} />
  </section>
}

function ActorIcon({ actor, size = 16 }) {
  if (actor === "coop") return <img src="/coop.svg" width={size} height={size} alt="" />
  if (actor === "codex") return <img className="codex-app-icon" src={codexAppIcon} width={size} height={size} alt="" />
  const Icon = actor === "subagent" ? Bot : actor === "task" ? ListTodo : Inbox
  return <Icon size={size} aria-hidden="true" />
}

function inboxChat(messages = [], recent) {
  const entries = recent && !messages.some(({ id }) => id === recent.id) ? [...messages, recent] : messages
  return entries.flatMap(({ id, date, body, attachments, answer, answerAt }) => [
    { id, at: date, author: "You", text: body, attachments },
    ...(answer ? [{ id: `${id}:answer`, at: answerAt ?? date, author: actorNames.coop, text: answer }] : []),
  ])
}

const attachmentImageTypes = Object.values(attachmentImages)

function attachmentUrl({ id, name, type, data }) {
  return data ? `data:${type};base64,${data}` : `/api/attachments/${id}?name=${encodeURIComponent(name)}`
}

function AttachmentGallery({ images, selection, setSelection, trigger }) {
  const { index, open } = selection
  const image = images[index]
  if (!image) return null
  const url = attachmentUrl(image)
  const multiple = images.length > 1

  function move(step) {
    setSelection(({ index, open }) => ({ index: (index + step + images.length) % images.length, open }))
  }

  return <Dialog open={open} onOpenChange={(open) => setSelection({ index, open })}>
    <DialogContent className="attachment-gallery sm:max-w-6xl" showCloseButton={false} aria-describedby={undefined}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        trigger.current?.focus({ preventScroll: true })
      }}
      onKeyDown={(event) => {
        if (!multiple || !["ArrowLeft", "ArrowRight"].includes(event.key)) return
        event.preventDefault()
        move(event.key === "ArrowLeft" ? -1 : 1)
      }}>
      <div className="attachment-gallery-header">
        <DialogTitle className="attachment-gallery-title" title={image.name}>{image.name}</DialogTitle>
        <DialogClose asChild><Button size="icon" variant="ghost" aria-label="Close image viewer"><X /></Button></DialogClose>
      </div>
      <div className="attachment-gallery-stage"><img src={url} alt={image.name} /></div>
      <div className="attachment-gallery-controls">
        {multiple && <div className="attachment-gallery-navigation">
          <Button size="icon" variant="ghost" aria-label="Previous image" onClick={() => move(-1)}><ChevronLeft /></Button>
          <span aria-live="polite">{index + 1} / {images.length}</span>
          <Button size="icon" variant="ghost" aria-label="Next image" onClick={() => move(1)}><ChevronRight /></Button>
        </div>}
        <Button asChild size="icon" variant="ghost" className="attachment-gallery-download">
          <a href={`${url}&download=1`} download={image.name} aria-label="Download image" title="Download image"><Download /></a>
        </Button>
      </div>
    </DialogContent>
  </Dialog>
}

function MessageAttachments({ files, onRemove, preview = false }) {
  const [selection, setSelection] = useState({ index: 0, open: false })
  const trigger = useRef(null)
  if (!files?.length) return null
  const images = preview || onRemove ? [] : files.filter(({ type, data }) => !data && attachmentImageTypes.includes(type))

  return <>
    <span className="message-attachments" role="group" aria-label="Attachments">
      {files.map((file, index) => {
        const { id, name, type, data } = file
        const url = attachmentUrl(file)
        const imageIndex = images.indexOf(file)
        const suffix = name.match(/\.[a-z0-9]{1,10}$/i)
        const extension = suffix?.index ? suffix[0] : ""
        const FileIcon = [".patch", ".diff"].includes(extension.toLowerCase()) ? FileDiff : FileText
        const content = attachmentImageTypes.includes(type) ? <img src={url} alt={name} loading="lazy" /> : <>
          <FileIcon aria-hidden="true" />
          <span className="attachment-filename">
            <span className="attachment-stem">{name.slice(0, name.length - extension.length)}</span>
            {extension && <span className="attachment-extension">{extension}</span>}
          </span>
        </>
        return <span className="message-attachment" key={`${id ?? name}:${index}`}>
          {preview || onRemove || data ? <span title={name} className="attachment-media">{content}</span>
            : imageIndex >= 0 ? <button type="button" className="attachment-media attachment-image-trigger" title={name}
              aria-label={`View ${name}`} aria-haspopup="dialog" onClick={(event) => {
                trigger.current = event.currentTarget
                setSelection({ index: imageIndex, open: true })
              }}>{content}</button>
              : <a href={url} title={name} aria-label={name} className="attachment-media" download={name}>{content}</a>}
          {onRemove && <Button size="icon-xs" type="button" className="attachment-remove" title={`Remove ${name}`} aria-label={`Remove ${name}`}
            onClick={() => onRemove(index)}><X /></Button>}
        </span>
      })}
    </span>
    <AttachmentGallery images={images} selection={selection} setSelection={setSelection} trigger={trigger} />
  </>
}

function RunOutputFiles({ action }) {
  const { artifacts, artifactNote } = action?.delegation ?? {}
  if (!artifacts?.length && !artifactNote) return null
  return <div className="run-output-files">
    <MessageAttachments files={artifacts} />
    {artifactNote && <p className="minor">{artifactNote}</p>}
  </div>
}

function groupRunEntries(events) {
  const chats = new Map()
  const timeline = events.filter((entry) => {
    if (!["delegate-activity", "delegate-message", "delegate-result"].includes(entry.type)) return true
    const actionId = entry.value.action.id
    const chat = chats.get(actionId) ?? []
    chat.push(entry)
    chats.set(actionId, chat)
    return false
  })
  return { chats, timeline }
}

function ChatLog({ entries, thinking, children }) {
  const list = useRef(null)
  const pinned = useRef(true)
  useLayoutEffect(() => {
    if (pinned.current && list.current) list.current.scrollTop = list.current.scrollHeight
  }, [entries.length, thinking])
  return <div ref={list} className="run-chat dialog-chat" onScroll={(event) => {
    const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
    pinned.current = scrollHeight - scrollTop - clientHeight < 32
  }}>
    {children}
    {entries.map(({ id, at, author, actor, label, text, threadId, attachments }) => {
      const outgoing = author === "You"
      const showAuthor = author !== actorNames.coop
      const speaker = <strong className={showAuthor ? undefined : "sr-only"}>{author}</strong>
      return <div key={id} className={outgoing ? "dialog-chat-message context-message-outgoing" : "dialog-chat-message"}>
        {(showAuthor || label || at) ? <div className="message-header">
          {!outgoing && actor && actor !== "coop" && <ActorIcon actor={actor} />}
          {speaker}{label && <span className="minor">{label}</span>}{at && <time dateTime={at}>{dateLabel(at)}</time>}
        </div> : speaker}
        <MessageAttachments files={attachments} />
        {(text || threadId) && <div className={outgoing ? "source-quote context-bubble" : "source-quote context-bubble proposal-bubble"}>
          {outgoing ? <span>{text}</span> : <MarkdownText>{text}</MarkdownText>}
          <CodexThreadLink threadId={threadId} />
        </div>}
      </div>
    })}
    {thinking && <span className="context-progress" role="status"><LoaderCircle size={14} aria-hidden="true" /> Thinking…</span>}
  </div>
}

function RunTaskDescription({ body }) {
  const reference = useSourceReference(taskSource(body))
  return body && <details className="run-task-description source-quote context-bubble" open>
    <summary>Task description</summary>
    {reference && <SourceLink reference={reference} />}
    <MarkdownText>{body}</MarkdownText>
  </details>
}

function ChatDialog({ title, description, entries, thinking, onViewItem, run, children }) {
  return <Dialog>
    <DialogTrigger asChild>{children}</DialogTrigger>
    <DialogContent className={run ? "sm:max-w-2xl activity-run-dialog" : "sm:max-w-2xl"}>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
      <RunOutputFiles action={run} />
      <ChatLog entries={entries} thinking={thinking}><RunTaskDescription body={run?.body} /></ChatLog>
      {onViewItem && <DialogFooter><DialogClose asChild><Button variant="outline" size="sm" onClick={onViewItem}>View item</Button></DialogClose></DialogFooter>}
    </DialogContent>
  </Dialog>
}

function UnreadDivider({ as: Tag = "div" }) {
  return <Tag className="unread-divider"><span>Unread activity</span></Tag>
}

function ActivityFeed({ states, inboxes, onSelect, onOpenItem, selection, combined }) {
  const [limit, setLimit] = useState(80)
  const [clock, setClock] = useState(Date.now)
  useEffect(() => {
    const interval = setInterval(() => setClock(Date.now()), 30_000)
    return () => clearInterval(interval)
  }, [])
  const syncSources = inboxes.flatMap((inbox) => (states.get(inbox.id).sourceSync?.sources ?? []).map((source) => ({ ...source, inbox })))
  const entries = groupTaskChanges(inboxes.flatMap((inbox) => {
    const state = states.get(inbox.id)
    const reviews = reviewHistory(state.scans).map((entry, index) => ({ at: entry.at, id: `review:${index}`, icon: RefreshCw,
      title: { scheduled: "Scheduled review requested", requested: "Review requested", failed: "Review needs attention", finished: "Review completed" }[entry.type], detail: entry.summary }))
    const syncs = (state.sourceSync?.events ?? []).map(({ id, at, source, type, summary }) => ({ id, at, icon: RefreshCw,
      title: `${names[source]} ${{ started: "sync started", finished: "sync completed", failed: "sync failed" }[type]}`,
      detail: summary, sourceReport: Boolean(summary) }))
    const composeChat = inboxChat(state.inboxMessages)
    const linked = state.inboxMessages?.findLast(({ itemId }) => itemId)
    const location = linked?.itemInboxId && { id: linked.itemId, inboxId: linked.itemInboxId, folderId: linked.itemFolderId, closed: linked.itemClosed }
    const requests = composeChat.length ? [{ id: "inbox-chat", icon: UserRound, title: "Inbox chat", detail: composeChat.at(-1).text,
      at: composeChat.at(-1).at, itemId: linked?.itemId, location, chat: composeChat }] : []
    const actionsByItem = new Map()
    for (const action of state.queue) {
      const actions = actionsByItem.get(action.itemId) ?? []
      actions.push(action)
      actionsByItem.set(action.itemId, actions)
    }
    const activity = state.items.flatMap((item) => {
      const { chats, timeline } = groupRunEntries(conversationEntries(item, actionsByItem.get(item.id) ?? [], []))
      const unviewed = new Set(state.unreadActivity?.[item.id])
      const itemChat = timeline.filter((entry) => ["reply", "agent-reply"].includes(entry.type)).map(({ id, type, at, value }) => ({
        id, at, author: type === "reply" ? "You" : actorNames.coop, text: type === "reply" ? value.body : value.agentReply,
        attachments: type === "reply" ? value.attachments : undefined,
      }))
      const replyActivity = itemChat.length ? [{ id: `${item.id}:chat`, itemId: item.id, title: item.title,
        icon: UserRound, at: itemChat.at(-1).at, detail: itemChat.at(-1).text, chat: itemChat, unread: itemChat.some(({ id }) => unviewed.has(id)) }] : []
      return [...replyActivity, ...timeline.flatMap(({ id, type, at, value }) => {
      const entry = { id: `${item.id}:${id}`, itemId: item.id, at, detail: item.title, icon: Activity, unread: unviewed.has(id) }
      if (type === "activity") {
        const taskActivity = taskActivityParts(value)
        return [{ ...entry, title: taskActivity?.title ?? activityLabel(value), taskActivity }]
      }
      if (type === "task-dismissed") return [{ ...entry, title: `Dismissed task · ${value.title}`, icon: CircleX }]
      if (type === "proposal" && value.dismissal) return [{ ...entry, title: `Dismissed ${value.entry.kind === "reply" ? "draft" : "task"} · ${value.entry.title}`, icon: CircleX }]
      if (type === "delegation") {
        const { actor } = runIdentity(value.delegation)
        const label = runLabel(value)
        const chat = [{ id: `${id}:assigned`, at, author: actorNames.coop, text: "Assigned to Coop" }, ...(chats.get(value.id) ?? []).map(({ id, type, at, value }) => {
          const speaker = type === "delegate-result" || value.type === "handoff" ? "coop" : actor
          const review = type === "delegate-result" && (needsDelegationReview(value.action) || value.action.delegation.review)
          return { id, at, actor: speaker, author: actorNames[speaker], ...(type === "delegate-result" && { label }),
            text: review ? delegationReviewReason(value.action) : value.text || value.action.result || "Run ended.",
            threadId: value.type === "thread" ? value.action.delegation.threadId : undefined }
        })]
        return [{ ...entry, title: value.title || "Agent task", run: value, at: chat.at(-1).at,
          detail: label === "Working" ? "" : runOutcome(value, state.chromePaired), chat }]
      }
      if (type === "approval") return [{ ...entry, title: `Assigned to Coop · ${value.title || "Agent task"}`, icon: ListTodo }]
      if (type === "task-completed") return [{ ...entry, title: value.title || "Task completed", detail: value.outcomeLabel || item.title, icon: CheckCircle2 }]
      if (type === "outcome") return [{ ...entry, title: `${value.completedBy === "user" ? "Marked done by you" : actionStatuses[value.status]?.[0] || "Agent result"}${value.title ? ` · ${value.title}` : ""}`, icon: CheckCircle2 }]
      if (type === "resolution") return [{ ...entry, title: "Resolved at source", icon: CheckCircle2 }]
      return []
      })]
    })
    return [...reviews, ...syncs, ...requests, ...activity].filter((entry) => entry.at && entry.title).map((entry) => ({ ...entry, inbox }))
  }).sort((a, b) => b.at.localeCompare(a.at)))
  if (!entries.length && !syncSources.length) return <p className="list-empty">No activity yet.</p>
  const firstUnread = entries.findIndex(({ unread }) => unread)
  return <>
    {syncSources.length > 0 && <ul className="source-sync-status" aria-label="Source sync status">
      {syncSources.map(({ id, inbox, lastSyncedAt, running, waiting, error }) => {
        const minutes = Math.max(0, Math.floor((clock - Date.parse(lastSyncedAt)) / 60_000))
        const elapsed = minutes >= 1440 ? `${Math.floor(minutes / 1440)}d ago` : minutes >= 60 ? `${Math.floor(minutes / 60)}h ago` : minutes ? `${minutes}m ago` : "just now"
        const lastSync = lastSyncedAt && <time dateTime={lastSyncedAt} title={dateLabel(lastSyncedAt)}>{elapsed}</time>
        const failed = !running && !waiting && Boolean(error)
        const status = running ? "Syncing in Chrome" : waiting ? "Queued" : failed ? "Sync failed"
          : lastSync ? <>Synced {lastSync}</> : "No sync yet"
        const row = <>
          <SourceIcon source={id} />
          <span><strong>{names[id]}</strong>{combined && <small>{inbox.name}</small>}</span>
          <span className={failed ? "source-sync-result sync-failed" : "source-sync-result"}>
            {status}
            {(running || waiting || failed) && lastSync && <small>Last successful sync {lastSync}</small>}
          </span>
        </>
        return <li key={`${inbox.id}:${id}`}>
          {failed ? <details className="sync-report">
            <summary className="source-sync-row">{row}<ChevronRight size={14} aria-hidden="true" /></summary>
            <p>{error}</p>
          </details> : <div className="source-sync-row">{row}</div>}
        </li>
      })}
    </ul>}
    <ol aria-label="Recent activity" className="activity-feed">
      {entries.slice(0, limit).map(({ id, at, title, detail, sourceReport, taskActivity, run, icon: Icon, inbox, itemId, location, chat }, index) => {
        const key = itemId && itemKey(inbox.id, itemId)
        const viewItem = location ? () => onOpenItem(location) : key ? () => onSelect(inbox.id, itemId) : undefined
        const attachmentMessage = chat?.findLast(({ author }) => author === "You")
        const hasAttachments = Boolean(attachmentMessage?.attachments?.length)
        const time = <time dateTime={at}>{dateLabel(at)}</time>
        const content = <>{run ? <RunStateIcon action={run} /> : <Icon size={16} aria-hidden="true" />}<span className="activity-copy"><strong>{run || sourceReport ? <DisclosureTitle title={title} iconClass={sourceReport ? "sync-disclosure" : "run-disclosure"} /> : title}</strong>
          {run && runLabel(run) === "Working" && <span className="sr-only">Working</span>}
          {hasAttachments && <MessageAttachments files={attachmentMessage.attachments} preview />}
          {hasAttachments && attachmentMessage.text && attachmentMessage.text !== detail && <span>{attachmentMessage.text}</span>}
          {taskActivity ? <>
            {taskActivity.details.map((change, index) => <span key={index}>{activityLabel(change)}</span>)}
            {combined && <span>{inbox.name}</span>}
          </> : ((detail && !sourceReport) || combined) && <span className={run ? "run-outcome" : undefined}>{[!sourceReport && detail, combined && inbox.name].filter(Boolean).join(" · ")}</span>}</span>
          {time}</>
        return <React.Fragment key={`${inbox.id}:${id}`}>{index === firstUnread && <UnreadDivider as="li" />}
          <li>{chat ? <ChatDialog title={title} description={inbox.name} entries={chat} onViewItem={viewItem} run={run}>
          <button type="button" className="activity-entry">{content}</button>
        </ChatDialog> : sourceReport ? <details className="sync-report">
          <summary className="activity-entry">{content}</summary><p>{detail}</p>
        </details> : itemId ? <ItemLink inboxId={inbox.id} itemId={itemId} aria-current={selection === key ? "page" : undefined}
          className="activity-entry" onOpen={viewItem}>{content}</ItemLink> : <div className="activity-entry">{content}</div>}</li>
        </React.Fragment>
      })}
    </ol>
    {entries.length > limit && <Button variant="ghost" size="sm" onClick={() => setLimit((count) => count + 80)}>Show older activity</Button>}
  </>
}

function InboxPickerMark({ inbox, folder, filled = false, selected = false }) {
  if (filled && inbox.id === allInboxesId) return <svg className="inbox-picker-mark size-[1.65rem]" viewBox="19 19 92 92" aria-hidden="true">
    <use href="/coop.svg?v=2#glyph" />
  </svg>
  const color = folder?.color ?? inbox.color
  const Icon = folder ? (selected ? FolderOpen : FolderClosed) : Inbox
  if (!filled) return <Icon aria-hidden="true" className="inbox-picker-mark inbox-picker-glyph size-4 text-current"
    strokeWidth={2} style={{ color }} />

  let markStyle
  if (color) {
    const [r, g, b] = [1, 3, 5].map((start) => {
      const channel = Number.parseInt(color.slice(start, start + 2), 16) / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    const luminance = r * 0.2126 + g * 0.7152 + b * 0.0722
    markStyle = { backgroundColor: color, color: luminance >= 0.65 ? "#000" : undefined }
  }
  return <span className="brand-mark inbox-picker-mark" aria-hidden="true" style={markStyle}>
    <Icon className="size-3.5 text-current" strokeWidth={2.3} />
  </span>
}

function InboxSwitcher({ inbox, inboxes, folder, onSelect, onCreate, disabled }) {
  const [open, setOpen] = useState(false)
  const selectedFolder = inbox.folders?.find(({ id }) => id === folder)
  const name = selectedFolder?.name ?? inbox.name
  return <>
    <Select value={selectedFolder ? `${inbox.id}/${selectedFolder.id}` : inbox.id} disabled={disabled} onValueChange={(value) => {
      if (value === ":new") { setOpen(true); return }
      const [id, folderId = allFolders] = value.split("/")
      onSelect(id, folderId)
    }}>
      <SelectTrigger size="sm" className="inbox-switcher inbox-picker-trigger" aria-label="Switch inbox or folder" title={name}>
        <InboxPickerMark inbox={inbox} folder={selectedFolder} filled selected />
        <SelectValue>{name}</SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" align="start" className="inbox-picker-menu min-w-44 max-w-[calc(100vw-2rem)] border-0 shadow-lg">
        {inboxes.length > 1 && <SelectItem value={allInboxes.id}><InboxPickerMark inbox={allInboxes} />{allInboxes.name}</SelectItem>}
        {inboxes.map((entry) => {
          const folders = folderPaths(entry.folders)
          return <SelectGroup key={entry.id} aria-label={entry.name}>
            <SelectItem value={entry.id} textValue={entry.name}><InboxPickerMark inbox={entry} />{entry.name}</SelectItem>
            {folders.map((child) => <SelectItem key={child.id}
              value={`${entry.id}/${child.id}`} textValue={child.name} title={child.path}
              style={{ paddingInlineStart: `${1.75 + Math.min(child.depth, 8) * 0.85}rem` }}>
              <InboxPickerMark inbox={entry} folder={child} selected={entry.id === inbox.id && child.id === selectedFolder?.id} />{child.name}
            </SelectItem>)}
          </SelectGroup>
        })}
        <SelectItem value=":new"><Plus className="size-4" />New inbox</SelectItem>
      </SelectContent>
    </Select>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader><DialogTitle>New inbox</DialogTitle><DialogDescription>Give this inbox a name.</DialogDescription></DialogHeader>
        <CollectionEditor type="inbox" defaultColor={inboxColors[inboxes.length % inboxColors.length]} onCancel={() => setOpen(false)}
          onSave={async (input) => { await onCreate(input); setOpen(false) }} />
      </DialogContent>
    </Dialog>
  </>
}

function TriageDialog({ item, folders, onChange, onClose, onCloseAutoFocus }) {
  const [disposition, setDisposition] = useState(item.disposition)
  const [level, setLevel] = useState(item.priority)
  const [folder, setFolder] = useState(item.folderId ?? ":unfiled")
  async function submit(event) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const title = data.get("title")?.trim()
    const target = data.get("due")
    const theme = data.get("theme")
    const appointment = data.get("appointmentAt")
    try {
      await onChange({
        ...(title !== item.title && { title }),
        ...(disposition !== item.disposition && { disposition }),
        ...(level !== item.priority && { priority: level }),
        ...(theme !== (item.theme ?? "") && { theme }),
        ...(target !== localDateInput(item.responseDue) && { due: target ? new Date(target).toISOString() : "" }),
        ...(folder !== (item.folderId ?? ":unfiled") && { folderId: folder === ":unfiled" ? null : folder }),
        ...(appointment !== localDateInput(item.appointmentAt) && { appointmentAt: appointment ? new Date(appointment).toISOString() : "" }),
      })
      onClose()
    } catch {}
  }
  return <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
    <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
      <DialogHeader><DialogTitle>Private triage</DialogTitle><DialogDescription>Set how this item appears in your digest.</DialogDescription></DialogHeader>
      <form className="field-form" onSubmit={submit}>
        <label>Item title<Input name="title" required maxLength={250} defaultValue={item.title} /></label>
        <label>Participation<Choice label="Participation" value={disposition} onChange={setDisposition} options={dispositions.map((value) => [value, value])} compact={false} /></label>
        <label>Priority<Choice label="Priority" value={level} onChange={setLevel} options={Object.entries(priorityLabels)} compact={false} /></label>
        <label>Response target<Input name="due" type="datetime-local" defaultValue={localDateInput(item.responseDue)} /></label>
        <label>Appointment<Input name="appointmentAt" type="datetime-local" defaultValue={localDateInput(item.appointmentAt)} /></label>
        <label>Theme<Input name="theme" maxLength={100} defaultValue={item.theme} /></label>
        {folders.length > 0 && <label>Move to folder<Choice label="Move to folder" value={folder} onChange={setFolder}
          options={[[":unfiled", "Inbox"], ...folderPaths(folders).map(({ id, path }) => [id, path])]} compact={false} /></label>}
        <DialogFooter><Button type="submit">Save triage</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

function MoveItemDialog({ item, inboxes, onMove, onClose, onCloseAutoFocus }) {
  const [inboxId, setInboxId] = useState(item.inbox.id)
  const [folderId, setFolderId] = useState(item.folderId ?? rootFolder)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const destination = inboxes.find(({ id }) => id === inboxId)
  const paths = folderPaths(destination?.folders)
  const folder = paths.find(({ id }) => id === folderId)
  const canMove = destination && (folderId === rootFolder || folder) &&
    (inboxId !== item.inbox.id || folderId !== (item.folderId ?? rootFolder))

  async function submit(event) {
    event.preventDefault()
    if (saving || !canMove) return
    setSaving(true)
    setError("")
    try {
      await onMove({ inboxId, folderId: folder?.id ?? null }, folder ? `${destination.name} / ${folder.path}` : destination.name)
      onClose()
    } catch (failure) { setError(failure.message) }
    finally { setSaving(false) }
  }

  return <Dialog open onOpenChange={(next) => { if (!next && !saving) onClose() }}>
    <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
      <DialogHeader><DialogTitle>Move item</DialogTitle><DialogDescription>{item.title}</DialogDescription></DialogHeader>
      <form className="field-form" onSubmit={submit}>
        <label>Destination inbox<Choice label="Destination inbox" value={inboxId} compact={false} disabled={saving}
          options={inboxes.map(({ id, name }) => [id, name])} onChange={(id) => {
            setInboxId(id)
            setFolderId(id === item.inbox.id ? item.folderId ?? rootFolder : rootFolder)
          }} /></label>
        <label>Destination folder<Choice label="Destination folder" value={folderId} onChange={setFolderId} compact={false} disabled={saving}
          options={[[rootFolder, "Inbox (no folder)"], ...paths.map(({ id, path }) => [id, path])]} /></label>
        {error && <p className="agent-error" role="alert">{error}</p>}
        <DialogFooter>
          <DialogClose asChild><Button type="button" variant="ghost" disabled={saving}>Cancel</Button></DialogClose>
          <Button type="submit" disabled={saving || !canMove}>Move item</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

function ItemActionsMenu({ item, folders, inboxes, onChange, onMove, onMarkUnread, notify }) {
  const [dialog, setDialog] = useState(null)
  const trigger = useRef(null)
  const close = () => setDialog(null)
  function restoreFocus(event) {
    event.preventDefault()
    trigger.current?.focus({ preventScroll: true })
  }
  async function copyLink() {
    const url = new URL(itemPath(item.inbox.id, item.id), window.location.origin)
    try {
      await navigator.clipboard.writeText(url.href)
      notify("Item link copied.")
    } catch { notify("Couldn’t copy the item link.") }
  }

  return <>
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} type="button" variant="ghost" size="icon" className="detail-actions-trigger" aria-label="Item actions" title="Item actions"><Ellipsis /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8} onCloseAutoFocus={(event) => { if (dialog) event.preventDefault() }}>
        <DropdownMenuItem onSelect={() => void copyLink()}><Link aria-hidden="true" /> Copy link</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void onMarkUnread().catch(() => {})}><CircleDot aria-hidden="true" /> Mark as unread</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setDialog("triage")}><ListFilter aria-hidden="true" /> Triage</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setDialog("move")}><FolderInput aria-hidden="true" /> Move</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {dialog === "triage" && <TriageDialog item={item} folders={folders} onChange={onChange} onClose={close} onCloseAutoFocus={restoreFocus} />}
    {dialog === "move" && <MoveItemDialog item={item} inboxes={inboxes} onMove={onMove} onClose={close} onCloseAutoFocus={restoreFocus} />}
  </>
}

const playwrightExtensionId = "mmlmfjhmonkocbjadbfplnigmagldckm"
const playwrightManageAddress = `chrome-extension://${playwrightExtensionId}/manage.html`

function SourcesSettings({ inbox, coverage, browserAccess, chromePaired, onSave, onChromeConnection }) {
  const [draft, setDraft] = useState(coverage ?? {})
  const [chrome, setChrome] = useState(browserAccess ?? { profile: "", guidance: "" })
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [token, setToken] = useState("")
  const [pairing, setPairing] = useState(false)
  const [pairingIssue, setPairingIssue] = useState(null)
  const [addressCopy, setAddressCopy] = useState(null)
  const profileInput = useRef(null)
  const tokenInput = useRef(null)
  const tokenHelp = useId()
  const profile = chrome.profile.trim()
  const paired = chromePaired && profile === browserAccess?.profile
  const secure = window.isSecureContext
  const canPair = secure && !saving && !pairing
  function setSource(id, patch) {
    setSaved(false)
    setDraft((current) => ({ ...current, [id]: { enabled: false, advice: "", ...current[id], ...patch } }))
  }
  async function submit(event) {
    event.preventDefault()
    if (pairing) return
    setSaving(true)
    try { await onSave(inbox.id, draft, chrome); setSaved(true) } catch {} finally { setSaving(false) }
  }
  async function copyManageAddress() {
    try {
      await navigator.clipboard.writeText(playwrightManageAddress)
      setAddressCopy("copied")
    } catch {
      setAddressCopy("manual")
    }
  }
  async function pair(value) {
    if (!canPair) return
    if (value !== null && !value.trim()) {
      setPairingIssue({ field: "token", message: "Paste the value from the Token section in Playwright → Manage clients." })
      tokenInput.current?.focus()
      return
    }
    if (value !== null && !profile) {
      setPairingIssue({ field: "profile", message: "Enter the Chrome profile where you installed Playwright." })
      profileInput.current?.focus()
      return
    }
    setPairingIssue(null)
    setPairing(true)
    try {
      await onChromeConnection(inbox.id, profile, value)
      setToken("")
    } catch (error) {
      setPairingIssue({ message: error.message })
    } finally { setPairing(false) }
  }
  return <form className="field-form source-settings" onSubmit={submit}>
    <fieldset className="field-form">
      <legend className="font-medium">Chrome access</legend>
      <p className="agent-hint">Used by Chrome agents for reviews and investigations in {inbox.name}.</p>
      <div className="field-form border-y py-2">
        <div className="collection-row">
          <h3 className="font-medium">Playwright setup</h3>
          <Button asChild size="xs" variant="outline">
            <a href={`https://chromewebstore.google.com/detail/playwright-extension/${playwrightExtensionId}`} target="_blank" rel="noreferrer">
              Install extension <ArrowUpRight aria-hidden="true" />
            </a>
          </Button>
        </div>
        <label>Chrome profile<Input ref={profileInput} value={chrome.profile} maxLength={120} disabled={saving || pairing}
          aria-invalid={pairingIssue?.field === "profile"}
          onChange={(event) => { setSaved(false); setPairingIssue(null); setChrome({ ...chrome, profile: event.target.value }) }} /></label>
        {paired ? <div className="collection-row">
          <span>Chrome paired for assigned tasks</span>
          {secure && <Button type="button" size="sm" variant="outline" disabled={!canPair} onClick={() => void pair(null)}>Disconnect</Button>}
        </div> : <>
          <label>Playwright connection token<Input
            ref={tokenInput} type="password" autoComplete="off" value={token} maxLength={1000} aria-describedby={tokenHelp}
            disabled={!secure || pairing} aria-invalid={pairingIssue?.field === "token"}
            onChange={(event) => { setPairingIssue(null); setToken(event.target.value) }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return
              event.preventDefault()
              void pair(token)
            }} /></label>
          <p id={tokenHelp} className="agent-hint">{secure
            ? <>Open Playwright → Manage clients in that Chrome profile. Under Token, copy the value after <code className="break-all">PLAYWRIGHT_MCP_EXTENSION_TOKEN=</code>.</>
            : "Open local Coop or its HTTPS Tailnet address to enter the token."}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" disabled={!canPair} onClick={() => void pair(token)}>{pairing ? "Connecting…" : "Pair Chrome"}</Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => void copyManageAddress()}><Copy /> Copy Manage clients address</Button>
          </div>
          {addressCopy && <p className="agent-hint" role="status">
            {addressCopy === "copied" ? "Address copied. Paste it into Chrome’s address bar." : <>Paste this address into Chrome’s address bar. <code className="break-all select-all">{playwrightManageAddress}</code></>}
          </p>}
        </>}
        {pairingIssue && <p className="agent-error" role="alert">{pairingIssue.message}</p>}
      </div>
      <label>Chrome guidance<Textarea value={chrome.guidance} rows={2} maxLength={4000} disabled={saving}
        onChange={(event) => { setSaved(false); setChrome({ ...chrome, guidance: event.target.value }) }} /></label>
    </fieldset>
    <p className="agent-hint">Choose what to review for {inbox.name}. {coverage == null && "The current agent setup applies until you save."}</p>
    <ul aria-label="Sources" className="agent-providers">
      {Object.entries(favicons).map(([id]) => <li key={id} className="source-setting">
        <label className="source-choice"><SourceIcon source={id} /><span>{names[id]}</span>
          <input type="checkbox" checked={Boolean(draft[id]?.enabled)} disabled={saving}
            onChange={(event) => setSource(id, { enabled: event.target.checked })} />
        </label>
        {draft[id]?.enabled && <label>Advice for {names[id]}
          <Textarea value={draft[id]?.advice ?? ""} placeholder="Account, access, or review instructions" rows={2} maxLength={4000}
            disabled={saving} onChange={(event) => setSource(id, { advice: event.target.value })} />
        </label>}
      </li>)}
    </ul>
    {saved && <p className="agent-verified" role="status">Sources saved.</p>}
    <DialogFooter><Button type="submit" disabled={saving || pairing}>Save sources</Button></DialogFooter>
  </form>
}

function reviewTime(minute) {
  return String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(minute % 60).padStart(2, "0")
}

function reviewWindowRows(scheduleWindows) {
  const ranges = new Map()
  reviewDays.forEach((_, day) => {
    const { enabled, start, end } = scheduleWindows?.[day] ?? fullReviewDay
    if (!enabled) return
    const key = `${start}:${end}`
    if (!ranges.has(key)) ranges.set(key, { days: [], start, end })
    ranges.get(key).days.push(day)
  })
  return ranges.size ? [...ranges.values()] : [{ days: [], start: 0, end: minutesPerDay }]
}

function ReviewSettings({ settings, onSave }) {
  const scheduleId = useId()
  const scheduleDescriptionId = scheduleId + "-description"
  const [scheduled, setScheduled] = useState(settings.scheduleEnabled ?? settings.minutes > 0)
  const [minutes, setMinutes] = useState(settings.minutes || 30)
  const [windows, setWindows] = useState(() => reviewWindowRows(settings.scheduleWindows).map((window, id) => ({ ...window, id })))
  const nextWindowId = useRef(windows.length)
  const assignedDays = new Set(windows.flatMap(({ days }) => days))
  const unassignedDays = reviewDays.map((_, day) => day).filter((day) => !assignedDays.has(day))
  function updateWindow(id, changes) {
    setWindows((previous) => previous.map((window) => window.id === id ? { ...window, ...changes } : window))
  }
  function addWindow() {
    const id = nextWindowId.current++
    setWindows((previous) => [...previous, { id, days: unassignedDays, start: 0, end: minutesPerDay }])
  }
  async function submit(event) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const scheduleWindows = reviewDays.map((_, day) => {
      const window = windows.find(({ days }) => days.includes(day))
      if (window) return { enabled: true, start: window.start, end: window.end }
      return { ...(settings.scheduleWindows?.[day] ?? fullReviewDay), enabled: false }
    })
    try {
      await onSave({ days: Number(data.get("days")), minutes: scheduled ? Number(minutes) : settings.minutes, scheduleEnabled: scheduled, scheduleWindows })
    } catch {}
  }
  return <form className="field-form" onSubmit={submit}>
    <div className="review-schedule-setting">
      <input type="checkbox" id={scheduleId} aria-describedby={scheduleDescriptionId} checked={scheduled}
        onChange={(event) => setScheduled(event.target.checked)} />
      <label htmlFor={scheduleId}>Enable sync windows</label>
      <small id={scheduleDescriptionId}>Choose the days and times when Coop can start automatic reviews for this inbox.</small>
    </div>
    {scheduled && <fieldset className="review-windows" aria-label="Weekly sync windows">
      <small>Unchecked days have no scheduled hours. Times use this computer’s time zone.</small>
      <div className="review-window-list">
        {windows.map(({ id, days, start, end }, index) => <div key={id} className="review-window" role="group" aria-label={`Sync window ${index + 1}`}>
          <div className="review-window-days">
            {reviewDays.map((name, day) => <label className="review-schedule" title={name} key={name}>
              <span>{name.slice(0, 3)}</span>
              <input type="checkbox" aria-label={name} checked={days.includes(day)} disabled={assignedDays.has(day) && !days.includes(day)}
                onChange={(event) => updateWindow(id, { days: event.target.checked ? [...days, day] : days.filter((selected) => selected !== day) })} />
            </label>)}
          </div>
          <Slider.Root className="review-window-slider" min={0} max={minutesPerDay}
            step={reviewStepMinutes} minStepsBetweenThumbs={1} preserveThumbOrder value={[start, end]}
            onValueChange={([start, end]) => updateWindow(id, { start, end })}>
            <Slider.Track className="review-window-track"><Slider.Range className="review-window-range" /></Slider.Track>
            <Slider.Thumb className="review-window-thumb" aria-label="Start time" aria-valuetext={reviewTime(start)} />
            <Slider.Thumb className="review-window-thumb" aria-label="End time" aria-valuetext={reviewTime(end)} />
          </Slider.Root>
          <span className="review-time">{reviewTime(start)}–{reviewTime(end)}</span>
          {windows.length > 1 && <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove sync window ${index + 1}`}
            onClick={() => setWindows((previous) => previous.filter((window) => window.id !== id))}><X /></Button>}
        </div>)}
      </div>
      {unassignedDays.length > 0 && <Button className="review-add-window" type="button" variant="outline" size="sm" onClick={addWindow}>
        <Plus /> Create rule
      </Button>}
    </fieldset>}
    {scheduled && <label>Frequency in minutes<Input type="number" required min="1" max="1440" value={minutes}
      onChange={(event) => setMinutes(event.target.value)} /><small>How often Coop requests a review for this inbox.</small></label>}
    <label>Initial lookback in days<Input name="days" type="number" required min="1" max="365" defaultValue={settings.days} /></label>
    <DialogFooter><Button type="submit">Save settings</Button></DialogFooter>
  </form>
}

function CollectionEditor({ type, entry, defaultColor, parentOptions, onSave, onCancel }) {
  const originalColor = entry?.color ?? defaultColor
  const originalParent = entry?.parentId ?? rootFolder
  const [name, setName] = useState(entry?.name ?? "")
  const [color, setColor] = useState(originalColor)
  const [parentId, setParentId] = useState(originalParent)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const canSave = name.trim() && (name.trim() !== entry?.name || color !== originalColor || parentId !== originalParent)
  async function submit(event) {
    event.preventDefault()
    if (saving || !canSave) return
    setSaving(true)
    setError("")
    try {
      await onSave({ name: name.trim(), ...(color !== originalColor && { color }),
        ...(parentId !== originalParent && { parentId: parentId === rootFolder ? null : parentId }) })
    }
    catch (failure) { setError(failure.message) }
    finally { setSaving(false) }
  }
  return <form className="field-form collection-editor" aria-label={`${entry ? "Edit" : "New"} ${type}`} onSubmit={submit}>
    <div className="collection-fields">
      <label>{type === "inbox" ? "Inbox name" : "Folder name"}<Input value={name} required maxLength={60} autoFocus disabled={saving} onChange={(event) => setName(event.target.value)} /></label>
      <label>Colour<Input type="color" value={color} disabled={saving} onChange={(event) => setColor(event.target.value)} /></label>
    </div>
    {parentOptions && <label>Parent folder<Choice label="Parent folder" value={parentId} onChange={setParentId} options={parentOptions}
      compact={false} disabled={saving} /></label>}
    {error && <p className="agent-error" role="alert">{error}</p>}
    <div className="collection-actions">
      <Button size="sm" type="button" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
      <Button size="sm" type="submit" disabled={saving || !canSave}>{entry ? "Save" : "Create"}</Button>
    </div>
  </form>
}

function InboxSettings({ inboxes, deletedInboxes, onCreateInbox, onUpdateInbox, onSaveFolder, onDeleteInbox, onRestoreInbox }) {
  const [editing, setEditing] = useState(null)
  const [confirming, setConfirming] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const trigger = useRef(null)

  function start(event, value) {
    trigger.current = event.currentTarget
    setEditing(value)
  }

  function close() {
    const button = trigger.current
    setEditing(null)
    requestAnimationFrame(() => (button?.isConnected ? button : document.getElementById(button?.id))?.focus())
  }

  function editor(key, type, record, color, save, parentOptions) {
    return editing === key && <CollectionEditor key={key} type={type} entry={record} defaultColor={color} parentOptions={parentOptions} onCancel={close}
      onSave={async (input) => { await save(input); close() }} />
  }

  async function changeInbox(save) {
    setError("")
    setSaving(true)
    try { await save(); setConfirming(null) }
    catch (failure) { setError(failure.message) }
    finally { setSaving(false) }
  }

  function newFolder(inbox, parent) {
    const key = `${inbox.id}/${parent?.id ?? "root"}/new`
    return <>
      <Button type="button" size="xs" variant="ghost" aria-label={`New folder in ${parent?.name ?? inbox.name}`}
        onClick={(event) => start(event, key)}><Plus /> {parent ? "New subfolder" : "New folder"}</Button>
      {editor(key, "folder", null, parent?.color ?? inbox.color, (input) => onSaveFolder(inbox.id, null, { ...input, parentId: parent?.id }))}
    </>
  }

  function renderFolders(inbox, nodes, parent) {
    return <ul className="settings-folders" aria-label={`${parent?.name ?? inbox.name} folders`}>
      {nodes.map(({ children, ...folder }) => {
        const key = `${inbox.id}/folder/${folder.id}`
        let parents
        if (editing === key) {
          const subtree = folderSubtreeIds(inbox.folders, folder.id)
          parents = [[rootFolder, "Top level"], ...folderPaths(inbox.folders).filter(({ id }) => !subtree.has(id)).map(({ id, path }) => [id, path])]
        }
        return <li key={folder.id}>
          <div className="collection-row"><FolderName folder={folder} inbox={inbox} />
            <div className="collection-actions">
              <Button id={key} size="xs" variant="ghost" aria-label={`Edit ${folder.name} folder in ${inbox.name}`} onClick={(event) => start(event, key)}>Edit</Button>
            </div>
          </div>
          {editor(key, "folder", folder, inbox.color, (input) => onSaveFolder(inbox.id, folder.id, input), parents)}
          {children.length ? renderFolders(inbox, children, folder) : <div className="settings-folders">{newFolder(inbox, folder)}</div>}
        </li>
      })}
      <li>{newFolder(inbox, parent)}</li>
    </ul>
  }

  return <section className="field-form" aria-label="Manage inboxes and folders">
    <div className="collection-actions"><Button type="button" size="sm" variant="outline" onClick={(event) => start(event, ":new")}><Plus /> New inbox</Button></div>
    {editor(":new", "inbox", null, inboxColors[inboxes.length % inboxColors.length], (input) => onCreateInbox(input, false))}
    <ul className="settings-collections" aria-label="Inboxes">
      {inboxes.map((inbox) => <li key={inbox.id}>
        <div className="collection-row"><InboxName inbox={inbox} />
          <div className="collection-actions">
            <Button size="xs" variant="ghost" aria-label={`Edit ${inbox.name} inbox`} onClick={(event) => start(event, inbox.id)}>Edit</Button>
            {inbox.id !== "personal" && <Button size="xs" variant="ghost" aria-label={`Delete ${inbox.name} inbox`}
              onClick={() => { setError(""); setConfirming(inbox.id) }}>Delete</Button>}
          </div>
        </div>
        {confirming === inbox.id && <div className="field-form collection-editor" role="group" aria-label={`Confirm deleting ${inbox.name}`}>
          <p>Delete {inbox.name}? You can restore it from Deleted inboxes.</p>
          <div className="collection-actions">
            <Button autoFocus size="sm" variant="ghost" disabled={saving} onClick={() => setConfirming(null)}>Cancel</Button>
            <Button size="sm" variant="destructive" disabled={saving} onClick={() => void changeInbox(() => onDeleteInbox(inbox.id))}>Delete inbox</Button>
          </div>
        </div>}
        {editor(inbox.id, "inbox", inbox, inbox.color, (input) => onUpdateInbox(inbox.id, input))}
        {renderFolders(inbox, folderTree(inbox.folders))}
      </li>)}
    </ul>
    {deletedInboxes.length > 0 && <details className="more-messages"><summary>Deleted inboxes</summary>
      <ul>{deletedInboxes.map((inbox) => <li className="collection-row" key={inbox.id}><InboxName inbox={inbox} />
        <Button size="xs" variant="ghost" disabled={saving} aria-label={`Restore ${inbox.name} inbox`}
          onClick={() => void changeInbox(() => onRestoreInbox(inbox.id))}>Restore</Button></li>)}</ul>
    </details>}
    {error && <p className="agent-error" role="alert">{error}</p>}
  </section>
}

function NotificationSettings({ enabled, permission, saving, error, enable, disable }) {
  const unavailable = permission === "unavailable"
  const blocked = permission === "denied"
  return <section className="field-form" aria-label="Desktop notifications">
    <p className="minor">Get notified about new items while Coop is open.</p>
    {unavailable ? <p className="minor">Desktop notifications are unavailable in this browser.</p> : <div>
      {enabled ? <Button type="button" variant="outline" size="sm" onClick={disable}>Turn off notifications</Button>
        : <Button type="button" size="sm" disabled={blocked || saving} onClick={() => void enable()}>Enable notifications</Button>}
    </div>}
    {blocked && <p className="minor">Allow Coop notifications in macOS System Settings or Chrome’s site settings.</p>}
    {error && <p className="agent-error" role="alert">{error}</p>}
  </section>
}

function SettingsDialog({ inbox, inboxOptions, inboxes, deletedInboxes, states, tint, onTintChange, notifications, onSave, onSaveSources, onChromeConnection, onCreateInbox, onUpdateInbox, onSaveFolder, onDeleteInbox, onRestoreInbox, demo }) {
  const [open, setOpen] = useState(false)
  const [selectedInboxId, setSelectedInboxId] = useState(inbox.id)
  const [section, setSection] = useState("reviews")
  const [theme, setTheme] = useState(appearance)
  const customTint = !tintPresets.some(([, color]) => color === tint.color)
  const inboxId = inboxOptions.some(([id]) => id === selectedInboxId) ? selectedInboxId : inbox.id
  const state = states.get(inboxId)
  const scopedInbox = inboxes.find(({ id }) => id === inboxId) ?? inbox
  const inboxSection = !["inboxes", "appearance", "notifications"].includes(section)
  return <Dialog open={open} onOpenChange={(next) => {
    if (next) setSelectedInboxId(inbox.id)
    setOpen(next)
  }}>
    <DialogTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="Settings" title="Settings"><Cog /></Button></DialogTrigger>
    <DialogContent className="settings-dialog">
      <DialogHeader>
        <DialogTitle>Settings</DialogTitle>
        <DialogDescription className="sr-only">Manage inboxes, folders, reviews, agents, sources, appearance, and notifications.</DialogDescription>
        <div className="settings-scope">
          {inboxSection ? <><span>Inbox</span>{inboxOptions.length > 1
            ? <Choice label="Settings inbox" value={inboxId} onChange={setSelectedInboxId} options={inboxOptions} />
            : <strong><InboxName inbox={scopedInbox} /></strong>}</> : section === "inboxes" ? "All inboxes" : "This browser"}
        </div>
      </DialogHeader>
      <Tabs value={section} onValueChange={setSection}>
        <TabsList aria-label="Settings sections" className="settings-tabs"><TabsTrigger value="reviews">Reviews</TabsTrigger><TabsTrigger value="agents">Agents</TabsTrigger><TabsTrigger value="sources">Sources</TabsTrigger><TabsTrigger value="inboxes">Inboxes</TabsTrigger><TabsTrigger value="appearance">Appearance</TabsTrigger><TabsTrigger value="notifications">Notifications</TabsTrigger></TabsList>
        <TabsContent value="reviews">
          <ReviewSettings key={inboxId} settings={state.settings} onSave={async (data) => { await onSave(inboxId, data); setOpen(false) }} />
        </TabsContent>
        <TabsContent value="agents"><AgentSettings key={inboxId} inbox={scopedInbox} request={api} demo={demo} /></TabsContent>
        <TabsContent value="sources"><SourcesSettings key={inboxId} inbox={scopedInbox}
          coverage={state.sourceCoverage} browserAccess={state.browserAccess} chromePaired={state.chromePaired}
          onSave={onSaveSources} onChromeConnection={onChromeConnection} /></TabsContent>
        <TabsContent value="inboxes">
          <InboxSettings inboxes={inboxes} deletedInboxes={deletedInboxes} onCreateInbox={onCreateInbox} onUpdateInbox={onUpdateInbox}
            onSaveFolder={onSaveFolder} onDeleteInbox={onDeleteInbox} onRestoreInbox={onRestoreInbox} />
        </TabsContent>
        <TabsContent value="appearance">
          <div className="field-form">
            <label>Color scheme<Choice label="Color scheme" options={appearances} value={theme}
              onChange={(value) => { setTheme(value); setAppearance(value) }} compact={false} /></label>
            <fieldset className="tint-setting">
              <legend>Primary tint</legend>
              <div className="tint-controls">
                {tintPresets.map(([name, color]) => <button key={color} type="button" className="tint-swatch"
                  aria-label={name} title={name} aria-pressed={tint.color === color}
                  style={{ "--swatch-fill": color, "--swatch-ink": tintContrast(color).foreground }}
                  onClick={() => onTintChange({ ...tint, color })}>
                  {tint.color === color && <Check size={16} strokeWidth={2.5} aria-hidden />}
                </button>)}
                <label className="tint-swatch" title="Custom primary tint" data-selected={customTint}
                  style={customTint ? { "--swatch-fill": tint.color, "--swatch-ink": tintContrast(tint.color).foreground } : undefined}>
                  <Input type="color" aria-label="Custom primary tint" value={tint.color}
                    onChange={(event) => onTintChange({ ...tint, color: event.target.value })} />
                  {customTint ? <Check size={16} strokeWidth={2.5} aria-hidden /> : <Pipette size={15} aria-hidden />}
                </label>
              </div>
            </fieldset>
            <label className="tint-follow"><input type="checkbox" checked={tint.followInbox}
              onChange={(event) => onTintChange({ ...tint, followInbox: event.target.checked })} />Use the active inbox or folder colour</label>
          </div>
        </TabsContent>
        <TabsContent value="notifications"><NotificationSettings {...notifications} /></TabsContent>
      </Tabs>
    </DialogContent>
  </Dialog>
}

function AgentMessage({ actor = "coop", label, at, children }) {
  const showAuthor = actor !== "coop"
  const speaker = showAuthor ? actorNames[actor] : <span className="sr-only">{actorNames[actor]}</span>
  return <div className="proposal-message">
    {showAuthor && <span className="brand-mark proposal-avatar" data-actor={actor} aria-hidden="true"><ActorIcon actor={actor} size={actor === "codex" ? 26 : 15} /></span>}
    <div className="proposal-content">
      {(showAuthor || label || at) ? <h3 className="proposal-author">
        {speaker} {label && <span>{label}</span>} {at && <time dateTime={at}>{dateLabel(at)}</time>}
      </h3> : speaker}
      {children}
    </div>
  </div>
}

function HistoricDraft({ body }) {
  const id = useId()
  const text = useRef(null)
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const element = text.current
    const measure = () => setOverflows(element.getBoundingClientRect().height > parseFloat(getComputedStyle(element).lineHeight) * 3 + 0.5)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [body])
  return <div className="historic-draft">
    <div id={id} className={overflows && !expanded ? "historic-draft-preview" : undefined}>
      <div className="context-bubble" ref={text}>{body}</div>
    </div>
    {overflows && <Button type="button" variant="ghost" size="xs" className="historic-draft-toggle" aria-expanded={expanded}
      aria-controls={id} onClick={() => setExpanded(!expanded)}>
      <ChevronRight /> {expanded ? "Show less" : "Show full draft"}
    </Button>}
  </div>
}

function DisclosureTitle({ title, iconClass }) {
  const words = title.trim().split(/\s+/)
  const last = words.pop()
  return <>{words.length > 0 && words.join(" ") + " "}<span className="disclosure-tail">
    <span>{last}</span><ChevronRight className={iconClass} aria-hidden="true" />
  </span></>
}

function TaskActivityText({ value, activity }) {
  if (!activity) return <span>{activityLabel(value)}</span>
  return <span className="task-activity-copy">
    <strong>{activity.title}</strong>
    {activity.details.map((change, index) => <span key={index}>{activityLabel(change)}</span>)}
  </span>
}

const describeTaskChange = (entry) => entry.type === "activity" ? { ...entry, taskActivity: taskActivityParts(entry.value) } : entry

function TaskHistoryRow({ title, decision, at, status, children }) {
  const completed = status === "Completed"
  const StatusIcon = completed ? CheckCircle2 : CircleX
  const Row = children ? "summary" : "div"
  const label = <Row className="task-history-summary">
    {at && <time dateTime={at}>{dateLabel(at)}</time>}
    <span className="task-history-label">
      {status && <><StatusIcon className={completed ? "completed-task-icon" : "inactive-draft-icon"} aria-hidden="true" /><span className="sr-only">{status}</span></>}
      <span className="task-history-copy">
        <span>{children ? <DisclosureTitle title={title} iconClass="proposal-disclosure" /> : title}</span>
        {decision && <span className="task-history-decision">{decision}</span>}
      </span>
    </span>
  </Row>
  return children ? <details className="past-proposal">{label}{children}</details> : label
}

function TaskDates({ entry, updateItem }) {
  const [open, setOpen] = useState(false)
  const [start, setStart] = useState("")
  const [due, setDue] = useState("")
  const [saving, setSaving] = useState(false)
  function toggle(next) {
    if (next) {
      setStart(localDateInput(entry.availableAt).slice(0, 10))
      setDue(localDateInput(entry.dueAt).slice(0, 10))
    }
    setOpen(next)
  }
  async function save(event) {
    event.preventDefault()
    const dates = {
      ...(start !== localDateInput(entry.availableAt).slice(0, 10) && { availableAt: start ? new Date(start + "T00:00:00").toISOString() : null }),
      ...(due !== localDateInput(entry.dueAt).slice(0, 10) && { dueAt: due ? new Date(due + "T23:59:59.999").toISOString() : null }),
    }
    if (!Object.keys(dates).length) return setOpen(false)
    setSaving(true)
    try {
      await updateItem({ taskStart: { id: entry.id, basis: entry.basis, ...dates } })
      setOpen(false)
    } catch {} finally { setSaving(false) }
  }
  return <Dialog open={open} onOpenChange={toggle}>
    <DialogTrigger asChild><Button size="sm" variant="ghost"><CalendarClock /> Dates</Button></DialogTrigger>
    <DialogContent className="sm:max-w-sm">
      <DialogHeader><DialogTitle>Task dates</DialogTitle><DialogDescription>{entry.taskLabel || entry.title || "Agent task"}</DialogDescription></DialogHeader>
      <form onSubmit={save} className="task-date-form">
        <label>Available from <Input type="date" value={start} max={due || undefined} onChange={(event) => setStart(event.target.value)} /></label>
        <label>Due <Input type="date" value={due} min={start || undefined} onChange={(event) => setDue(event.target.value)} /></label>
        <DialogFooter><Button disabled={saving}>Save dates</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

function Recommendation({ itemId, entry, at, approve, completeManual, notify, editable, inactive, dismissal, originalBody, assignment, cancel, completeQueued, onDismissDraft, onDismissTask, updateItem, upcoming }) {
  const heading = useId()
  const [draft, setDraft] = useState(entry.body)
  const [submitting, setSubmitting] = useState(false)
  async function submit(manual = false) {
    setSubmitting(true)
    try {
      const complete = manual ? completeManual : approve
      await complete({ itemId, recommendationId: entry.id, basis: entry.basis, kind: entry.kind, body: draft, retryActionId: entry.retryActionId })
    } catch {} finally { setSubmitting(false) }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(draft); notify("Draft copied.") } catch { notify("Select and copy the draft text.") }
  }
  async function dismiss() {
    setSubmitting(true)
    try {
      const request = entry.kind === "reply" ? onDismissDraft : onDismissTask
      await request({ type: "proposal", id: entry.id, basis: entry.basis })
    } catch {} finally { setSubmitting(false) }
  }
  const reply = entry.kind === "reply"
  const approved = assignment?.action
  const human = requiresHuman(entry)
  const prior = approved ? entry.body : originalBody
  const amended = prior != null && prior !== (approved?.body ?? entry.body)
  const title = entry.taskLabel || approved?.title || entry.title || "Agent task"
  const inactiveLabel = !reply && dismissal ? "Dismissed task" : "Not done"
  const label = upcoming ? "Upcoming" : inactive ? inactiveLabel : human && editable ? "Needs human" : approved && reply ? "Draft reply" : !editable ? "Previous proposal" : entry.retryActionId ? reply ? "Review draft" : "Try again"
    : reply ? "Draft reply" : entry.schedule ? "Scheduled follow-up" : "Proposed action"
  const draftField = <Textarea aria-labelledby={heading} value={draft} maxLength={12_000} onChange={(event) => setDraft(event.target.value)} className="draft" />
  const card = <section className="action-card proposal-card" aria-labelledby={heading}>
    <div className="action-card-meta">
      {inactive ? <CircleX className="inactive-draft-icon" aria-hidden="true" /> : human ? <PersonStanding aria-hidden="true" /> : <ListTodo aria-hidden="true" />}
      <Status value={[label, editable && !upcoming ? "amber" : "muted"]} />
      {at && !amended && !upcoming && !inactive && <time dateTime={at}>{dateLabel(at)}</time>}
    </div>
    <div className="action-card-body">
      <h3 id={heading}>{title}</h3>
      {(upcoming || entry.dueAt) && <p className="schedule-line">
        <CalendarClock size={14} />
        {upcoming && <time dateTime={entry.availableAt}>Available {taskDate.format(new Date(entry.availableAt))}</time>}
        {upcoming && entry.dueAt && <span aria-hidden="true">·</span>}
        {entry.dueAt && <time dateTime={entry.dueAt}>Due {taskDeadline.format(new Date(entry.dueAt))}</time>}
      </p>}
      {reply && !upcoming && <p className="minor">To {approved?.recipient ?? entry.recipient}</p>}
      {reply && upcoming ? <details className="more-messages original-draft">
        <summary>View draft reply</summary>
        <p className="minor">To {entry.recipient}</p>
        <HistoricDraft body={draft} />
      </details> : reply && editable ? draftField
        : reply ? <HistoricDraft body={approved?.body ?? entry.body} /> : <MarkdownText>{entry.body}</MarkdownText>}
      {amended && <details className="more-messages original-draft">
        <summary>View original draft {at && <time dateTime={at}>{dateLabel(at)}</time>}</summary>
        <div className="context-bubble">{prior}</div>
      </details>}
      {entry.schedule && <p className="schedule-line"><CalendarClock size={14} />{scheduleLabel(entry.schedule)}</p>}
      {!reply && dismissal && <p className="minor">Dismissed by {actorName(dismissal.actor)}{dismissal.note ? ` · ${dismissal.note}` : ""}</p>}
    </div>
    {editable && <div className="section-actions">
      {reply && !upcoming && <Button size="sm" variant="outline" onClick={copy}><Copy /> Copy</Button>}
      {!upcoming && !human && <Button size="sm" disabled={submitting || (reply && !draft.trim())} onClick={() => void submit()}>
        {reply ? <><Send /> {entry.retryActionId ? "Queue send again" : "Queue send"}</>
          : entry.schedule ? <><CalendarClock /> Accept schedule</> : <><Bot /> Assign to Coop</>}
      </Button>}
      {!upcoming && <Button size="sm" variant="ghost" title={reply ? "Record that you sent this yourself" : undefined}
        disabled={submitting || (reply && !draft.trim())} onClick={() => void submit(true)}><UserRound /> {reply ? "Done" : "Mark done"}</Button>}
      {!entry.schedule && <TaskDates entry={entry} updateItem={updateItem} />}
      <Button size="sm" variant="ghost" disabled={submitting} onClick={() => void dismiss()}><X /> {reply ? "Dismiss draft" : "Dismiss task"}</Button>
    </div>}
    {assignment && <div className="assignment-rail">
      <ActionMetadata action={approved} at={assignment.at} />
      <ActionControls action={approved} cancel={cancel} completeQueued={completeQueued} onDismissTask={onDismissTask} />
    </div>}
  </section>
  if (!editable && (!approved || !isActiveAction(approved))) {
    return <TaskHistoryRow title={title} status={inactive ? inactiveLabel : undefined} at={inactive ? at : undefined}>{card}</TaskHistoryRow>
  }
  return card
}

function ActionMetadata({ action, at, manual }) {
  const human = requiresHuman(action)
  const identity = action.delegation ? runIdentity(action.delegation) : null
  const Icon = human ? PersonStanding : manual ? UserRound : ListTodo
  return <div className="action-card-meta assignment-meta">
    {identity && !manual && !human ? <ActorIcon actor={identity.actor} /> : <Icon aria-hidden="true" />}
    {!manual && !human && <span>{identity?.label ?? "Assigned to Coop"}</span>}
    {at && <time dateTime={at}>{dateLabel(at)}</time>}
    <Status value={manual || action.completedBy === "user" ? manualStatus : human && isActiveAction(action) ? ["Needs human", "amber"] : actionStatus(action)} />
  </div>
}

function ActionControls({ action, cancel, completeQueued, onAssignQueued, onDismissTask }) {
  const cancellable = ["approved", "ready", "scheduled"].includes(action.status)
  if (!cancellable && !(action.delegation && action.status === "needs-review")) return null
  return <div className="section-actions">
    {onAssignQueued && <Button size="sm" onClick={() => void onAssignQueued(action.id).catch(() => {})}><Bot /> Assign to Coop</Button>}
    {cancellable && <Button size="sm" variant="outline" onClick={() => void cancel(action.id).catch(() => {})}>{action.schedule ? "Cancel follow-up" : "Cancel action"}</Button>}
    <Button size="sm" variant="ghost" title={action.kind === "reply" ? "Record that you sent this yourself" : undefined}
      onClick={() => void completeQueued(action.id).catch(() => {})}><UserRound />{action.kind === "reply" ? "Done" : "Mark done"}</Button>
    {action.kind !== "reply" && <Button size="sm" variant="ghost" onClick={() => void onDismissTask({ type: "action", id: action.id }).catch(() => {})}><X /> Dismiss task</Button>}
  </div>
}

function elapsedLabel(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`
}

function WorkingTime({ since }) {
  const [clock, setClock] = useState(Date.now)
  useEffect(() => {
    const tick = setInterval(() => setClock(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [])
  return <span className="context-progress" role="status"><LoaderCircle size={14} aria-hidden="true" /> Working <span aria-hidden="true">· {elapsedLabel(clock - Date.parse(since))}</span></span>
}

function trackRunDialogPull(sheet, thread, dismiss) {
  let pull

  function reset() {
    pull = null
    delete sheet.dataset.pulling
    sheet.style.removeProperty("--run-pull")
  }

  function start(event) {
    if (!fullScreenRunViewport.matches || event.touches.length !== 1) return reset()
    const { identifier, clientX, clientY } = event.touches[0]
    pull = { identifier, x: clientX, y: clientY, lastY: clientY }
  }

  function move(event) {
    if (!pull) return
    if (event.touches.length !== 1 || !fullScreenRunViewport.matches) return reset()
    const { identifier, clientX, clientY } = event.touches[0]
    if (identifier !== pull.identifier) return

    if (!pull.vertical) {
      const across = Math.abs(clientX - pull.x)
      const vertical = Math.abs(clientY - pull.y)
      if (Math.max(across, vertical) < 6) return
      if (across >= vertical) return reset()
      pull.vertical = true
    }

    const previousY = pull.lastY
    pull.lastY = clientY
    if (pull.origin == null) {
      if (clientY <= previousY || thread.scrollTop > 1) return
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && sheet.contains(selection.anchorNode)) return reset()
      // Start stretching only after native scrolling has reached the top.
      pull.origin = previousY
      pull.height = sheet.offsetHeight
      pull.offset = Number.parseFloat(getComputedStyle(sheet).translate.split(" ")[1]) || 0
      sheet.dataset.pulling = ""
    }

    pull.travel = Math.max(0, clientY - pull.origin)
    if (event.cancelable) event.preventDefault()
    const stretch = pull.travel * 0.8
    const offset = pull.offset + stretch / (1 + stretch / pull.height)
    sheet.style.setProperty("--run-pull", `${offset}px`)
  }

  function end(event) {
    if (!pull || !Array.from(event.changedTouches).some(({ identifier }) => identifier === pull.identifier)) return
    if (event.type === "touchend" && pull.origin != null && event.cancelable) event.preventDefault()
    if (event.type === "touchend" && fullScreenRunViewport.matches && pull.travel >= runDismissDistance && thread.scrollTop <= 1) {
      pull = null
      dismiss()
    } else {
      reset()
    }
  }

  sheet.addEventListener("touchstart", start, { passive: true })
  sheet.addEventListener("touchmove", move, { passive: false })
  sheet.addEventListener("touchend", end)
  sheet.addEventListener("touchcancel", end)
  return () => {
    sheet.removeEventListener("touchstart", start)
    sheet.removeEventListener("touchmove", move)
    sheet.removeEventListener("touchend", end)
    sheet.removeEventListener("touchcancel", end)
  }
}

function RunDialog({ action, trigger, children }) {
  const [open, setOpen] = useState(false)
  const [sheet, setSheet] = useState(null)
  const thread = useRef(null)
  const messages = useRef(null)
  const pinned = useRef(true)
  const { actor, label } = runIdentity(action.delegation)
  const { startedAt } = action.delegation
  const assignedAt = action.delegation.assignedAt || action.date
  const working = action.status === "claimed" && !releaseStatus(action)

  useLayoutEffect(() => {
    if (!sheet) return
    const list = thread.current
    function followLatest() {
      if (pinned.current) list.scrollTop = list.scrollHeight
    }
    pinned.current = true
    followLatest()
    const observer = new ResizeObserver(followLatest)
    observer.observe(list)
    observer.observe(messages.current)
    const stopTracking = trackRunDialogPull(sheet, list, () => setOpen(false))
    return () => {
      observer.disconnect()
      stopTracking()
    }
  }, [sheet])

  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>{trigger}</DialogTrigger>
    <DialogContent ref={setSheet} className="run-dialog sm:max-w-2xl">
      <DialogHeader className="run-dialog-header">
        <DialogTitle>{action.title || "Agent task"}</DialogTitle>
        <DialogDescription className="run-dialog-actor"><ActorIcon actor={actor} />{label}</DialogDescription>
        <RunOutputFiles action={action} />
      </DialogHeader>
      <div ref={thread} className="run-chat" role="region" aria-label="Delegation chat" tabIndex={0} onScroll={({ currentTarget }) => {
        const { scrollTop, scrollHeight, clientHeight } = currentTarget
        pinned.current = scrollHeight - clientHeight - scrollTop <= 1
      }}>
        <div ref={messages} className="run-dialog-messages">
          <RunTaskDescription body={action.body} />
          <div className="timeline-activity"><span>Assigned to Coop</span><time dateTime={assignedAt}>{dateLabel(assignedAt)}</time></div>
          {children}
          {working && (startedAt ? <WorkingTime since={startedAt} /> : <span className="context-progress" role="status"><LoaderCircle size={14} aria-hidden="true" /> Starting…</span>)}
        </div>
      </div>
    </DialogContent>
  </Dialog>
}

function CodexThreadLink({ threadId }) {
  if (!threadId) return null
  return <a className="codex-thread-link" href={"codex://threads/" + encodeURIComponent(threadId)}>Open in Codex <ArrowUpRight size={13} /></a>
}

function ActionCard({ action, at, cancel, completeQueued, onAssignQueued, onDismissTask, manual = false }) {
  const heading = useId()
  const showBody = (!manual || action.assignedTo === "user") && !action.draftShown
  return <section className="action-card delegated-action" aria-labelledby={heading}>
    <ActionMetadata action={action} at={at} manual={manual} />
    <div className="action-card-body">
      <h3 id={heading}>{action.title || (action.kind === "reply" ? "Reply" : "Agent task")}</h3>
      {showBody && <>
        {action.recipient && <p className="minor">To {action.recipient}</p>}
        {action.kind === "reply" ? <div className="context-bubble">{action.body}</div> : <MarkdownText>{action.body}</MarkdownText>}
      </>}
      {!manual && action.schedule && <p className="schedule-line"><CalendarClock size={14} />{scheduleLabel(action.schedule)}</p>}
      {action.status === "scheduled" && <p className="schedule-line">Next check {dateLabel(action.nextRunAt)}</p>}
    </div>
    {!manual && <ActionControls action={action} cancel={cancel} completeQueued={completeQueued} onAssignQueued={onAssignQueued} onDismissTask={onDismissTask} />}
  </section>
}

function useComposerSpace(ready = true) {
  const paneRef = useRef(null)
  const composerRef = useRef(null)
  useLayoutEffect(() => {
    if (!ready) return
    const pane = paneRef.current
    const composer = composerRef.current
    if (!pane || !composer) return
    const update = () => pane.style.setProperty("--composer-height", `${composer.offsetHeight}px`)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(composer)
    return () => observer.disconnect()
  }, [ready])
  return { paneRef, composerRef }
}

function PromptComposer({ label = "Message Coop", placeholder = "Message thread", sending, onSubmit, inboxPicker, children }) {
  const [body, setBody] = useState("")
  const [files, setFiles] = useState([])
  const [reading, setReading] = useState(false)
  const [fileError, setFileError] = useState("")
  const input = useRef(null)
  const picker = useRef(null)
  const canSend = !sending && !reading && Boolean(body.trim() || files.length)
  async function addFiles(event) {
    const chosen = Array.from(event.target.files)
    event.target.value = ""
    if (!chosen.length) return
    const count = files.length + chosen.length
    const size = [...files, ...chosen].reduce((total, file) => total + file.size, 0)
    if (count > maxAttachments || size > maxMessageAttachmentBytes || chosen.some((file) => !file.size || file.size > maxAttachmentBytes)) {
      setFileError(attachmentLimits + " Files must be non-empty.")
      return
    }
    setReading(true)
    setFileError("")
    try {
      const loaded = await Promise.all(chosen.map((file) => new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve({ name: file.name, size: file.size, type: file.type, data: reader.result.split(",", 2)[1] })
        reader.onerror = reject
        reader.readAsDataURL(file)
      })))
      setFiles((current) => [...current, ...loaded])
    } catch { setFileError("An attachment couldn’t be read. Try selecting it again.") }
    finally { setReading(false) }
  }
  function submit(event) {
    event.preventDefault()
    if (!canSend) return
    void onSubmit(body.trim(), files)
    setBody("")
    setFiles([])
    setFileError("")
  }
  return <form aria-label={label} className="context-form" onSubmit={submit}>
    {children}
    <InputGroup className={inboxPicker ? "context-with-controls" : undefined} data-has-draft={Boolean(body || files.length)}>
      {files.length > 0 && <MessageAttachments files={files} onRemove={(index) => { setFiles((current) => current.filter((_, position) => position !== index)); setFileError("") }} />}
      {fileError && <p className="attachment-error" role="alert">{fileError}</p>}
      <input ref={picker} type="file" multiple hidden onChange={addFiles} />
      <div className="context-compose-row">
        <InputGroupButton type="button" variant="ghost" className="context-attach" aria-label="Attach files" title="Attach files" disabled={reading}
          onClick={() => picker.current?.click()}>{reading ? <LoaderCircle /> : <Plus />}</InputGroupButton>
        <div className="context-editor" data-has-draft={Boolean(body)}>
          <InputGroupTextarea ref={input} name="reply" aria-label={label} placeholder={placeholder} rows={1} maxLength={4000}
            value={body} onChange={(event) => setBody(event.target.value)} className="context-input"
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return
              event.preventDefault()
              if (canSend) event.currentTarget.form.requestSubmit()
            }} />
          {body && <span className="context-draft-preview text-base leading-6 md:text-sm" aria-hidden="true">{body}</span>}
        </div>
        {inboxPicker && <div className="context-controls">
          <Choice {...inboxPicker} borderless onCloseAutoFocus={(event) => {
            event.preventDefault()
            input.current?.focus({ preventScroll: true })
          }} />
        </div>}
        <InputGroupButton type="submit" aria-label="Send" disabled={!canSend}><ArrowUp /></InputGroupButton>
      </div>
    </InputGroup>
  </form>
}

function updateDetailBar(scroll, top) {
  const collapse = Math.min(1, Math.max(0, top / 40))
  const visible = reducedMotion.matches ? Number(collapse === 1) : collapse
  scroll.style.setProperty("--detail-collapse", visible)
  scroll.toggleAttribute("data-compact-header-visible", visible > 0)
}

function ConversationTimeline({ item, events, unreadEntries, header, pageScroll, onReply, outbox, sending, workingMessageId, guidance, approve, cancel, completeManual, completeQueued, onAssignQueued, updateItem, notify, onDismissDraft, onDismissTask, onDismissReplyReview, onReviewRun, onDeployment, onRunApproved, onOpenItem }) {
  const { paneRef, composerRef } = useComposerSpace()
  const layoutRef = useRef(null)
  const scrollRef = useRef(null)
  const [wide, setWide] = useState(false)
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: "coop-detail", panelIds: ["item-conversation", "item-tasks"], onlySaveAfterUserInteractions: true })
  useLayoutEffect(() => {
    const layout = layoutRef.current
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 880))
    observer.observe(layout)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!pageScroll) return
    const scroll = scrollRef.current
    const update = () => updateDetailBar(scroll, window.scrollY)
    window.scrollTo(0, 0)
    update()
    window.addEventListener("scroll", update, { passive: true })
    return () => window.removeEventListener("scroll", update)
  }, [pageScroll])
  const upcomingId = useId()
  const [upcomingExpanded, toggleUpcoming] = useUpcomingExpansion("thread")
  const endOfHistory = useRef(null)
  const pending = outbox.find((message) => !message.failed)
  const activeMessageId = workingMessageId ?? pending?.id
  const reviewReplyId = pendingContextReply(item)?.id
  const previousActive = useRef(false)
  useLayoutEffect(() => {
    if (activeMessageId || previousActive.current) endOfHistory.current?.scrollIntoView({ block: "nearest" })
    previousActive.current = Boolean(activeMessageId)
  }, [activeMessageId])
  const { chats: runChats, timeline } = groupRunEntries(events)
  function runDialog(action, trigger) {
    return <RunDialog action={action} trigger={trigger}>{(runChats.get(action.id) ?? []).map(renderEvent)}</RunDialog>
  }

  const isUpcoming = ({ type, value }) => (type === "proposal" || type === "retry") && value.editable && item.upcomingTasks.some((task) => task.id === value.entry.id)
  function renderEvent(entry) {
      const { type, id, at, value, showTime = true } = entry
      const labelAt = showTime ? at : undefined
      if (type === "proposal" || type === "retry") return <Recommendation key={id} itemId={item.id} at={labelAt}
        entry={value.entry} editable={value.editable} approve={approve} completeManual={completeManual} notify={notify}
        assignment={value.assignment} inactive={value.inactive} dismissal={value.dismissal} originalBody={value.originalBody} cancel={cancel} completeQueued={completeQueued}
        onDismissDraft={onDismissDraft} onDismissTask={onDismissTask} updateItem={updateItem} upcoming={isUpcoming(entry)} />
      if (type === "source") return <div className="message" key={id}>
        <div className="message-header"><SourceLink source={value.source} url={value.url} compact /><strong>{actorName(value.author)}</strong>{labelAt && <time dateTime={labelAt}>{dateLabel(labelAt)}</time>}</div>
        {value.body && <div className="source-quote"><MarkdownText>{value.body}</MarkdownText></div>}
      </div>
      if (type === "investigation") return <AgentMessage key={id} label="Investigation" at={labelAt}>
        <ul className="findings">{value.map((finding, index) => <li key={index}>
          <SourceLink source={finding.source} url={finding.url} compact /><MarkdownText>{finding.text}</MarkdownText>
        </li>)}</ul>
      </AgentMessage>
      if (type === "subtasks") return <div key={id}>
        <ul className="subtasks">{value.map((task) => <li key={task.id}>
          <label><input type="checkbox" checked={task.done} onChange={(event) => void updateItem({ subtask: { id: task.id, done: event.target.checked } }).catch(() => {})} /><span>{task.title}</span></label>
          {!task.done && !item.closedAt && <Button type="button" size="icon-xs" variant="ghost" title="Dismiss task" aria-label={`Dismiss task: ${task.title}`}
            onClick={() => void onDismissTask({ type: "subtask", id: task.id }).catch(() => {})}><X /></Button>}
        </li>)}</ul>
      </div>
      if (type === "resolution") return <AgentMessage key={id} label="Resolved at source" at={labelAt}>
        <div className="resolution"><CheckCircle2 size={15} /><MarkdownText>{value}</MarkdownText></div>
      </AgentMessage>
      if (type === "activity") return <div className="timeline-activity" key={id}>
        <TaskActivityText value={value} activity={entry.taskActivity} />{labelAt && <time dateTime={labelAt}>{dateLabel(labelAt)}</time>}
      </div>
      if (type === "task-dismissed") return <div className="timeline-activity" key={id}>
        <CircleX size={14} aria-hidden="true" /><span>{value.title} · dismissed by {actorName(value.actor)}</span>
        {labelAt && <time dateTime={labelAt}>{dateLabel(labelAt)}</time>}{value.note && <span>{value.note}</span>}
      </div>
      if (type === "delegation") {
        const title = value.title || "Agent task"
        const descriptionId = `run-status-${value.id}`
        return <div className="run-thread-entry" key={id}>
          {runDialog(value,
            <button type="button" className="run-history-row" aria-label={`View run chat for ${title}`} aria-describedby={descriptionId}>
              <RunStateIcon action={value} />
              <span className="run-history-copy"><strong><DisclosureTitle title={title} iconClass="run-disclosure" /></strong>
                <span id={descriptionId} className={runLabel(value) === "Working" ? "sr-only" : "run-outcome"}>
                  {runOutcome(value, item.chromePaired)}
                </span>
              </span>
            </button>)}
          <RunFollowUp action={value} closed={item.closedAt} onDeployment={onDeployment} onReviewRun={onReviewRun} />
        </div>
      }
      if (type === "delegate-activity") return <div className="timeline-activity" key={id}>
        <span>{value.text}</span>{labelAt && <time dateTime={labelAt}>{dateLabel(labelAt)}</time>}
        {value.type === "thread" && <CodexThreadLink threadId={value.action.delegation.threadId} />}
      </div>
      if (type === "delegate-message") return <AgentMessage key={id} at={labelAt} actor={runIdentity(value.action.delegation).actor} label={value.action.delegation.project}>
        <div className="source-quote"><MarkdownText>{value.text}</MarkdownText></div>
      </AgentMessage>
      if (type === "delegate-result") {
        const { action, startedAt, durationMs } = value
        const elapsed = durationMs ?? (startedAt ? Date.parse(at) - Date.parse(startedAt) : null)
        const hasReview = needsDelegationReview(action) || action.delegation.review
        return <AgentMessage key={id} actor="coop" label={runLabel(action)} at={labelAt}>
          <div className="source-quote">
            <MarkdownText>{hasReview ? delegationReviewReason(action) : action.result || "Marked done"}</MarkdownText>
            {elapsed != null && <div className="minor">Elapsed {elapsedLabel(elapsed)}</div>}
          </div>
        </AgentMessage>
      }
      if (type === "approval") return <ActionCard key={id} action={value} at={labelAt} cancel={cancel} completeQueued={completeQueued}
        onAssignQueued={canDelegateQueuedTask(item, value) ? onAssignQueued : undefined} onDismissTask={onDismissTask} />
      if (type === "task-completed") return <TaskHistoryRow key={id} title={value.title || "Task completed"} decision={value.outcomeLabel} at={labelAt} status="Completed">
        {value.body && <div className="task-history-details"><MarkdownText>{value.body}</MarkdownText></div>}
      </TaskHistoryRow>
      if (type === "outcome" && value.completedBy === "user") return <ActionCard key={id} action={value} at={labelAt} manual />
      if (type === "outcome") return <AgentMessage key={id} actor="task" label={actionStatuses[value.status]?.[0] || "Agent result"} at={labelAt}>
        <div className="source-quote">
          {value.title && <strong className="proposal-title">{value.title}</strong>}
          {value.result && <MarkdownText>{value.result}</MarkdownText>}
        </div>
      </AgentMessage>
      if (type === "agent-reply") return <div key={id}>
        <AgentMessage at={labelAt}>
          <div className="source-quote proposal-bubble context-bubble">
            <p>{value.agentReply}</p>
            {value.createdItem && <div className="section-actions"><Button type="button" variant="ghost" size="xs" onClick={() => onOpenItem(value.createdItem)}>View item <ArrowUpRight /></Button></div>}
          </div>
        </AgentMessage>
        {entry.effects?.length > 0 && <div className="reply-effects">
          {groupTaskChanges(entry.effects.map(describeTaskChange)).map((effect) => effect.type === "activity" ? <div key={effect.id} className="reply-receipt" title={dateLabel(effect.at)}>
            <CheckCircle2 aria-hidden="true" /><TaskActivityText value={effect.value.replace(/^(Marked done|Moved .+) by coop$/, "$1")} activity={effect.taskActivity} />
          </div> : renderEvent(effect))}
        </div>}
      </div>
      return <div key={id} className="context-message context-message-outgoing">
        <div className="message-header"><strong>You</strong>{labelAt && <time dateTime={labelAt}>{dateLabel(labelAt)}</time>}</div>
        <MessageAttachments files={value.attachments} />
        {value.body && <div className="source-quote context-bubble">{value.body}</div>}
        {value.unresolved && <div className="context-tags"><Status value={["Still unresolved", "muted"]} /></div>}
        {value.guidanceScope && <details className="more-messages context-tags">
          <summary>Saved guidance · {value.guidanceScope}</summary>
          <div className="source-quote context-bubble">{guidance?.find((note) => note.source === item.source && note.scope.toLowerCase() === value.guidanceScope.toLowerCase())?.body}</div>
        </details>}
        {value.failed && <div className="context-progress" role="status">Delivery unconfirmed <Button type="button" size="xs" variant="ghost" disabled={sending} onClick={() => void onReply(value.body, value.attachments, value)}>Retry</Button></div>}
        {reviewReplyId && type === "reply" && value.id === reviewReplyId && <div className="context-progress flex-wrap justify-end">
          <span>Reply awaiting review</span>
          <Button type="button" size="xs" variant="ghost" onClick={() => void onDismissReplyReview(value.id).catch(() => {})}><X /> Dismiss reply review</Button>
        </div>}
      </div>
  }
  const tasks = timeline.filter((entry) => entry.outstanding && !isUpcoming(entry))
  const upcoming = timeline.filter((entry) => entry.outstanding && isUpcoming(entry))
    .sort((a, b) => a.value.entry.availableAt.localeCompare(b.value.entry.availableAt))
  const receiptEvents = new Set(timeline.flatMap(({ type, value }) => {
    const receipt = type === "delegation" && runReceipt(value)
    return receipt ? [`${receipt.at}|${receipt.label}: ${value.title || "Agent task"}`] : []
  }))
  const history = groupReplyEffects(timeline.filter(({ outstanding, type, at, value }) =>
    !outstanding && (type !== "activity" || !receiptEvents.has(`${at}|${value}`))))
  for (const message of outbox) {
    const id = `reply:${message.id}`
    if (!history.some((entry) => entry.id === id)) history.push({ type: "reply", id, at: message.date, value: message })
  }
  const unviewed = new Set(unreadEntries)
  const visibleHistory = groupTaskChanges(history.map((entry) => ({
    ...describeTaskChange(entry), unread: unviewed.has(entry.id) || Boolean(entry.effects?.some(({ id }) => unviewed.has(id))),
  })))
  const firstUnread = visibleHistory.findIndex(({ unread }) => unread)
  const split = wide && Boolean(tasks.length || upcoming.length || onRunApproved)
  const taskSections = <>
    {tasks.length > 0 && <section className="detail-tasks" aria-label="Tasks"><h3>Tasks</h3>{tasks.map(renderEvent)}</section>}
    {upcoming.length > 0 && <section className="detail-tasks" aria-label="Upcoming tasks">
      <Button type="button" variant="ghost" size="sm" className="section-toggle detail-upcoming-toggle"
        aria-expanded={upcomingExpanded} aria-controls={upcomingId} onClick={toggleUpcoming}>
        <span>Upcoming</span><CountBadge count={upcoming.length} /><ChevronRight aria-hidden="true" />
      </Button>
      <div id={upcomingId} className="upcoming-task-cards" hidden={!upcomingExpanded}>{upcoming.map(renderEvent)}</div>
    </section>}
    {onRunApproved && <div><Button size="sm" variant="outline" onClick={() => void onRunApproved().catch(() => {})}><Play /> Run approved work</Button></div>}
  </>
  return <div ref={layoutRef} className="detail-layout">
    <ResizablePanelGroup id="coop-detail" orientation="horizontal" disabled={!split}
      defaultLayout={split ? defaultLayout : undefined} onLayoutChanged={split ? onLayoutChanged : undefined}>
      <ResizablePanel id="item-conversation">
        <section ref={paneRef} className="detail-conversation composer-pane" aria-label="Conversation with Coop">
          <div ref={scrollRef} className="detail-scroll" onScroll={({ currentTarget }) => {
            if (!pageScroll) updateDetailBar(currentTarget, currentTarget.scrollTop)
          }}>
            {header}
            <div className="detail-section context-thread">
              {groupTimelineTimes(visibleHistory).map((entry, index) => <React.Fragment key={entry.id}>
                {index === firstUnread && <UnreadDivider />}
                {renderEvent(entry)}
              </React.Fragment>)}
              {activeMessageId && <div className="context-progress" role="status"><LoaderCircle size={14} aria-hidden="true" />{workingMessageId || pending?.coordinator ? "Thinking…" : "Sending…"}</div>}
              <div ref={endOfHistory} className="thread-end" />
              {!split && taskSections}
            </div>
          </div>
          <div ref={composerRef} className="composer-dock">
            <PromptComposer sending={sending} onSubmit={onReply} />
          </div>
        </section>
      </ResizablePanel>
      {split && <ResizableHandle withHandle className="pane-splitter" aria-label="Resize conversation and tasks" />}
      {split && <ResizablePanel id="item-tasks" defaultSize={340} minSize={280} maxSize="48%" groupResizeBehavior="preserve-pixel-size">
        <aside className="detail-task-pane" aria-label="Item tasks">{taskSections}</aside>
      </ResizablePanel>}
    </ResizablePanelGroup>
  </div>
}

function Detail({ item, state, action, unreadEntries, inboxes, pageScroll, onBack, updateItem, onReviewSource, busy, onMove, onMarkUnread, approve, cancel, completeManual, completeQueued, onAssignQueued, notify, onReply, outbox, sending, onDismissDraft, onDismissTask, onDismissReplyReview, onReviewRun, onDeployment, onRunApproved, onOpenItem }) {
  const sourceReference = useSourceReference(item.sourceReference)
  const actions = state.queue.filter((entry) => entry.itemId === item.id)
  const recommendations = action || item.closedAt ? [] : item.pending
  const events = conversationEntries(item, actions, recommendations)
  const sourceReview = actions.find((entry) => entry.delegation?.threadReview && isActiveAction(entry))
  const hasSourceLink = sourceReference?.url || item.sourceUrl || item.messages.some(({ url }) => url)
  const awaitingReplyReview = Boolean(pendingContextReply(item))
  const { folder } = item
  const brief = capturedBrief(item)
  const person = item.person || item.recipient || item.messages.findLast(({ source, author }) =>
    source === item.source && !/^(you|coop)$/i.test(author))?.author
  const header = <>
    <div className="detail-bar">
      <Button variant="ghost" size="sm" className="detail-back" aria-label="Back" onClick={onBack}>
        <ArrowLeft /><span className="detail-back-label" aria-hidden="true">Back</span>
      </Button>
      <button type="button" className="detail-bar-content" aria-label="Back to top" title="Back to top" onClick={({ currentTarget }) => {
        const scroll = currentTarget.closest(".detail-scroll")
        scroll?.querySelector(".detail-heading h2")?.focus({ preventScroll: true })
        const viewport = pageScroll ? window : scroll
        viewport?.scrollTo({ top: 0, behavior: reducedMotion.matches ? "auto" : "smooth" })
      }}>
        <span className="detail-bar-title">{item.title}</span>
        <span className="detail-bar-meta">
          {folder ? <FolderName folder={folder} inbox={item.inbox} /> : <InboxName inbox={item.inbox} />}
          {person && <><span>·</span><span className="detail-bar-person">{person}</span></>}
        </span>
      </button>
      <ItemActionsMenu item={item} folders={state.folders ?? []} inboxes={inboxes} onChange={updateItem} onMove={onMove} onMarkUnread={onMarkUnread} notify={notify} />
    </div>
    <header className="detail-header">
      <div className="detail-heading">
        <h2 tabIndex={-1}>{item.title}</h2>
        <div className="detail-context">
          {folder ? <FolderName folder={folder} inbox={item.inbox} /> : <InboxName inbox={item.inbox} showIcon />}
          <SourceLink url={item.sourceUrl} source={item.source} reference={sourceReference} contact={item.recipient || (item.sourceUrl && person)} />
        </div>
        {item.themeLabels.length > 0 && <p className="detail-tags"><Tags size={14} aria-hidden="true" /><span>{item.themeLabels.join(", ")}</span></p>}
      </div>
      <div className="detail-meta">
        <Status value={priority(item) ?? (item.escalated ? ["Escalated", "red"] : null)}>
          {item.escalated && <Button type="button" variant="ghost" size="icon-xs" className="escalation-clear" title="Clear escalation" aria-label="Clear escalation"
            onClick={() => void updateItem({ clearEscalation: true }).catch(() => {})}><X /></Button>}
        </Status>
        <Status value={workLabel(item, state.queue)} />
        {item.responseDue && <span>Respond by <time dateTime={item.responseDue}>{dateLabel(item.responseDue)}</time>
          <Button type="button" variant="ghost" size="icon-xs" title="Clear response deadline" aria-label="Clear response deadline"
            onClick={() => void updateItem({ due: "" }).catch(() => {})}><X /></Button>
        </span>}
        {item.appointmentAt && <span><CalendarClock size={13} /> Appointment {dateLabel(item.appointmentAt)}</span>}
        <div className="detail-controls">
          {hasSourceLink && <Button type="button" variant="outline" size="sm"
            disabled={!item.coordinatorReady || busy || sending || Boolean(sourceReview) || awaitingReplyReview}
            title={!item.coordinatorReady ? "Connect the inbox orchestrator in Settings → Agents"
              : awaitingReplyReview ? "Finish reviewing the pending reply first" : undefined}
            onClick={() => void onReviewSource().catch(() => {})}>
            <RefreshCw /> {sourceReview?.status === "claimed" ? "Reviewing source…" : sourceReview ? "Review queued" : "Review source"}
          </Button>}
          {item.closedAt ? <Button variant="outline" size="sm" onClick={() => void updateItem({ done: false }).catch(() => {})}>
            <RotateCcw /> {item.closedBy === "dismissed" ? "Restore" : "Reopen"}
          </Button> : <>
            <Button variant="outline" size="sm" onClick={() => void updateItem({ dismiss: true }).catch(() => {})}><X /> Dismiss</Button>
            <Button type="button" variant="outline" size="sm" disabled={busy}
              onClick={() => void updateItem({ done: true }).catch(() => {})}><Check /> Mark done</Button>
          </>}
        </div>
      </div>
      {item.summary && (brief?.body === item.summary ? <section className="detail-reason" aria-label="Brief by Coop">
        <h3 className="detail-brief-label">Brief by Coop</h3>
        <MarkdownText>{item.summary}</MarkdownText>
      </section> : <p className="detail-reason">{item.summary}</p>)}
      {item.reason && <p className="detail-reason">{item.reason}</p>}
    </header>
  </>
  return <article className="detail">
    <ConversationTimeline item={item} events={events} unreadEntries={unreadEntries} header={header} pageScroll={pageScroll} onReply={onReply} outbox={outbox} sending={sending}
      workingMessageId={state.coordinatorWorkingOn === item.id ? state.coordinatorMessageId : null} guidance={state.guidance}
      approve={approve} cancel={cancel} completeManual={completeManual} completeQueued={completeQueued} updateItem={updateItem} notify={notify}
      onAssignQueued={item.coordinatorReady && !state.agentsPaused ? onAssignQueued : undefined}
      onDismissDraft={onDismissDraft} onDismissTask={onDismissTask} onDismissReplyReview={onDismissReplyReview} onReviewRun={onReviewRun} onDeployment={onDeployment} onOpenItem={onOpenItem}
      onRunApproved={item.coordinatorReady && actions.some((entry) => entry.status === "approved" && !requiresHuman(entry)) ? onRunApproved : undefined} />
  </article>
}

function App({ inbox, inboxes, deletedInboxes, selectedFolder, openedItem, context, lastInboxId, onRememberInbox, onOpenItem, onSelectInbox, onCreateInbox, onUpdateInbox, onFolderSaved, onDeleteInbox, onRestoreInbox }) {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: "coop-workspace", onlySaveAfterUserInteractions: true })
  const compact = useSyncExternalStore(subscribeViewport, () => compactViewport.matches)
  const combined = inbox.id === allInboxes.id
  const [states, setStates] = useState(null)
  const [unreadCount, setUnreadCount] = useState(null)
  const notifications = useItemNotifications(api)
  useEffect(() => {
    if (!Number.isInteger(unreadCount) || typeof navigator.setAppBadge !== "function") return
    const updateBadge = () => { void navigator.setAppBadge(unreadCount).catch(() => {}) }
    updateBadge()
    window.addEventListener("focus", updateBadge)
    return () => window.removeEventListener("focus", updateBadge)
  }, [unreadCount, notifications.permission])
  const [tint, setTint] = useState(readTint)
  const inboxFolders = states?.get(inbox.id)?.folders ?? inbox.folders
  const scopeColor = inboxFolders?.find(({ id }) => id === selectedFolder)?.color ?? inbox.color
  useLayoutEffect(() => applyTint(tint, scopeColor), [tint, scopeColor])
  function changeTint(next) {
    setTint(next)
    saveTint(next)
  }
  const { paneRef, composerRef } = useComposerSpace(Boolean(states))
  const viewInboxes = combined ? inboxes.filter(({ id }) => !states || states.has(id)) : [inbox]
  const pollVersion = useRef(0)
  const writes = useRef(0)
  const readVisit = useRef(null)
  const [unreadVisit, setUnreadVisit] = useState(null)
  const itemState = states?.get(openedItem?.inboxId)
  const routedItem = itemState?.items.find(({ id }) => id === openedItem.id)
  const page = context?.page ?? (routedItem?.closedAt ? "Completed" : "Inbox")
  const [archiveExpanded, setArchiveExpanded] = useState(false)
  const [upcomingExpanded, toggleUpcoming] = useUpcomingExpansion("inbox")
  const [previewSelection, setPreviewSelection] = useState(null)
  const routeItemKey = openedItem && itemKey(openedItem.inboxId, openedItem.id)
  const selection = routeItemKey ? context?.rowId ?? routeItemKey : previewSelection
  const mobileDetail = Boolean(openedItem)
  const [departures, setDepartures] = useState([])
  const [filters, setFilters] = useState({ source: "all", person: "all", theme: "all" })
  const [needsApproval, setNeedsApproval] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const [busy, setBusy] = useState(false)
  const [outbox, setOutbox] = useState([])
  const composeInbox = combined ? (inboxes.find(({ id }) => id === lastInboxId) ?? inboxes[0]).id : inbox.id
  const [chatDismissals, setChatDismissals] = useState(() => {
    try { return JSON.parse(localStorage.getItem("coop:chat-dismissals")) ?? {} } catch { return {} }
  })

  const moved = !routedItem && itemState?.movedItems?.find(({ id }) => id === openedItem.id)
  useEffect(() => {
    if (moved) onOpenItem(moved, { replace: true })
  }, [moved, onOpenItem])

  useEffect(() => {
    if (!openedItem || !itemState) {
      readVisit.current = null
      return
    }
    const { id, inboxId } = openedItem
    const version = itemState.unreadItems?.[id]
    if (readVisit.current?.item !== openedItem) {
      readVisit.current = { item: openedItem, version }
      setUnreadVisit({ item: openedItem, entries: itemState.unreadActivity?.[id] })
    }
    // An explicit unread mark takes effect for the next visit.
    if (typeof version !== "string" || (version.startsWith(manualUnreadPrefix) && readVisit.current.version !== version)) return
    let reading = false
    async function markRead() {
      if (reading || document.visibilityState !== "visible") return
      reading = true
      try {
        const { read, unreadCount } = await api(`items/${encodeURIComponent(id)}/read`, { method: "POST", inbox: inboxId, body: { version } })
        if (!read) return
        pollVersion.current++
        setUnreadCount(unreadCount)
        setStates((current) => {
          const state = current?.get(inboxId)
          if (state?.unreadItems?.[id] !== version) return current
          const unreadItems = { ...state.unreadItems }
          const unreadActivity = { ...state.unreadActivity }
          delete unreadItems[id]
          delete unreadActivity[id]
          return new Map(current).set(inboxId, { ...state, unreadItems, unreadActivity })
        })
      } catch {} finally { reading = false }
    }
    void markRead()
    document.addEventListener("visibilitychange", markRead)
    return () => document.removeEventListener("visibilitychange", markRead)
  }, [openedItem, itemState])

  useEffect(() => {
    let cancelled = false
    async function poll() {
      if (writes.current) return
      const version = ++pollVersion.current
      try {
        const entries = await Promise.all((combined ? inboxes : [inbox]).map(async ({ id }) => [id, await api("state", { inbox: id })]))
        if (!cancelled && version === pollVersion.current) {
          setStates(new Map(entries))
          setUnreadCount(entries[0]?.[1].unreadCount)
        }
      } catch (error) {
        if (!cancelled && version === pollVersion.current) setFeedback({ text: error.message, error: true })
      }
    }
    void poll()
    const timer = setInterval(poll, 5000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [combined, inbox, inboxes])
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(null), 6000)
    return () => clearTimeout(timer)
  }, [feedback])

  const notify = (text) => setFeedback({ text, error: false })
  async function mutateMany(requests, success, onSuccess) {
    writes.current++
    pollVersion.current++
    setBusy(true)
    try {
      const results = await Promise.allSettled(requests.map(({ path, inboxId, refreshInboxId, ...options }) => api(path, { ...options, inbox: inboxId })))
      const refreshIds = new Set(requests.flatMap(({ inboxId, refreshInboxId }) => refreshInboxId ? [inboxId, refreshInboxId] : [inboxId]))
      const snapshots = await Promise.allSettled(Array.from(refreshIds, async (id) => [id, await api("state", { inbox: id })]))
      const saved = results.flatMap((result, index) => result.status === "fulfilled" ? [{ inboxId: requests[index].inboxId, result: result.value }] : [])
      const updated = snapshots.flatMap((snapshot) => snapshot.status === "fulfilled" ? [snapshot.value] : [])
      const apply = () => {
        setStates((current) => new Map([...current, ...updated]))
        if (updated.length) setUnreadCount(updated[0][1].unreadCount)
        if (saved.length) onSuccess?.(saved)
      }
      if (onSuccess && saved.length) await animateView("detail", apply)
      else apply()
      const failure = [...results, ...snapshots].find((result) => result.status === "rejected")
      if (failure) throw failure.reason
      if (success) notify(success)
      return saved
    } catch (error) {
      setFeedback({ text: error.message, error: true })
      throw error
    } finally { setBusy(--writes.current > 0) }
  }
  async function mutateInbox(inboxId, path, options, success, onSuccess) {
    const [saved] = await mutateMany([{ inboxId, path, ...options }], success, onSuccess && (([entry]) => onSuccess(entry.result)))
    return saved.result
  }
  function go(next, approvalOnly = false) {
    if (page === next) return
    animateView("stage", () => {
      onSelectInbox(inbox.id, folder, { page: next, replace: !openedItem })
      setNeedsApproval(approvalOnly)
      setPreviewSelection(null)
      setDepartures([])
      setArchiveExpanded(false)
      setFilters({ source: "all", person: "all", theme: "all" })
    })
  }

  if (!states) return <main className="startup" role="status">{feedback?.text || "Loading Coop…"}</main>

  const items = viewInboxes.flatMap((owner) => {
    const state = states.get(owner.id)
    return state.items.map((item) => visibleItem(item, state, owner))
  })
  const itemsByKey = new Map(items.map((item) => [item.key, item]))
  const allQueueRows = viewInboxes.flatMap(({ id }) => states.get(id).queue.map((action) => ({
    id: `${id}/action/${action.id}`, item: itemsByKey.get(itemKey(id, action.itemId)), action,
  }))).filter((entry) => entry.item)
  const demo = states.get(viewInboxes[0].id).demo
  const inboxOptions = combined ? viewInboxes.map((entry) => [entry.id, <InboxName inbox={entry} />]) : []
  const sorted = [...items].sort((a, b) => filterRank(a) - filterRank(b) || (a.due || "9999").localeCompare(b.due || "9999") || (b.messages.at(-1)?.date || "").localeCompare(a.messages.at(-1)?.date || ""))
  const filterValues = (item, key) => key === "theme" ? item.themeLabels : key === "source" ? item.sourceIds.filter((source) => names[source]) : [item.person]
  const folders = combined ? [] : states.get(inbox.id).folders ?? []
  const inboxesWithFolders = inboxes.map((entry) => ({ ...entry, folders: states.get(entry.id)?.folders ?? entry.folders }))
  const folder = folders.some((entry) => entry.id === selectedFolder) ? selectedFolder : allFolders
  if (!openedItem && selectedFolder !== allFolders && folder === allFolders) return <main className="startup">
    <span>Folder unavailable. <a href={inboxPath(inbox.id)}>Open {inbox.name}</a></span>
  </main>
  const scopedFolderIds = folder === allFolders ? null : folderSubtreeIds(folders, folder)
  const inFolder = (item) => scopedFolderIds === null || scopedFolderIds.has(item.folderId)
  const match = (item) => inFolder(item) && Object.entries(filters).every(([key, value]) => value === "all" || filterValues(item, key).includes(value))
  const activeQueueRows = allQueueRows.filter(({ action }) => isActiveAction(action) &&
    (!action.delegation || action.delegation.route === "queue" || waitingForChrome(action)))
  const inboxItems = sorted.filter((item) => item.upcomingAt || !item.closedAt)
  const approvalItems = inboxItems.filter((item) => item.actionable.some((entry) => !requiresHuman(entry)))
  const approvalCount = approvalItems.reduce((count, item) => count + item.actionable.filter((entry) => !requiresHuman(entry)).length, 0)
  const inboxSections = new Map(["Working", "Waiting", "Escalated", "Action needed", "Upcoming", "Open items", ...processedDispositions].map((label) => [label, []]))
  for (const item of needsApproval ? approvalItems : inboxItems) {
    let section = item.disposition
    if (!item.closedAt && item.working) section = "Working"
    else if (!item.closedAt && item.waitingForWorker) section = "Waiting"
    else if (item.upcomingAt && !needsApproval) section = "Upcoming"
    else if (item.disposition === "Must act" && filterRank(item) === 0) section = "Escalated"
    else if (item.actionable.length || item.reviewCount || item.deploymentPending || workLabel(item, states.get(item.inbox.id).queue)?.[0] === "Needs review") section = "Action needed"
    else if (item.disposition === "Must act" || hasItemActions(item, states.get(item.inbox.id).queue)) section = "Open items"
    inboxSections.get(section).push(item)
  }
  inboxSections.get("Upcoming").sort((a, b) => a.upcomingAt.localeCompare(b.upcomingAt))
  const closed = items.filter((item) => item.closedAt).sort((a, b) => b.closedAt.localeCompare(a.closedAt))
  const completed = closed.filter((item) => item.closedBy !== "dismissed")
  const dismissed = closed.filter((item) => item.closedBy === "dismissed")
  const replyReviewRows = items.flatMap((item) => {
    const reviewReply = pendingContextReply(item)
    return reviewReply ? [{ id: item.key, item, reviewReply }] : []
  }).sort((a, b) => a.reviewReply.date.localeCompare(b.reviewReply.date))
  const approvedRows = activeQueueRows.filter(({ action }) => action.status === "approved" && !requiresHuman(action))
  const rows = (entries) => entries.filter(match).map((item) => ({ id: item.key, item }))
  const archiveDisclosure = { expanded: archiveExpanded, onToggle: () => setArchiveExpanded(!archiveExpanded) }
  const groups = page === "Inbox" ? Array.from(inboxSections, ([label, entries]) => ({
    label, entries: rows(entries), processed: processedDispositions.includes(label),
    ...(label === "Upcoming" && { collapseId: "upcoming-items", expanded: upcomingExpanded, onToggle: toggleUpcoming }),
  }))
  : page === "Completed" ? [
    ...completedByDay(rows(completed)),
    { label: "Dismissed", entries: rows(dismissed), collapseId: "dismissed-items", ...archiveDisclosure },
  ] : page === "Activity" ? [] : [
    { label: "Approved actions", entries: activeQueueRows.filter(({ action }) => !action.schedule) },
    { label: "Scheduled follow-ups", entries: activeQueueRows.filter(({ action }) => action.schedule) },
    { label: "Replies awaiting review", entries: replyReviewRows },
    { label: "History", entries: allQueueRows.filter(({ action }) => !isActiveAction(action)).reverse().sort((a, b) => b.action.date.localeCompare(a.action.date)), collapseId: "queue-history", ...archiveDisclosure },
  ]
  const visible = groups.flatMap(({ entries, expanded }) => expanded === false ? [] : entries)
  const visibleIds = new Set(visible.map((entry) => entry.id))
  const scope = JSON.stringify([page, needsApproval, filters, folder])
  const displayGroups = groups.map((group) => {
    if (group.expanded === false) return { ...group, shown: [] }
    const shown = [...group.entries]
    for (const row of departures) {
      if (row.scope === scope && row.group === group.label && !visibleIds.has(row.id)) shown.splice(row.index, 0, row)
    }
    return { ...group, shown }
  }).filter((group) => group.shown.length || (group.collapseId && (group.entries.length || page === "Queue")))
  const showEmpty = page === "Queue" ? !displayGroups.some((group) => !group.collapseId) : page !== "Activity" && !displayGroups.length
  const linkedItem = itemsByKey.get(routeItemKey)
  const selectedRow = displayGroups.flatMap((group) => group.shown).find((row) => row.id === selection && (!routeItemKey || row.item.key === routeItemKey)) ||
    (openedItem ? linkedItem && { id: routeItemKey, item: linkedItem } : visible[0])
  const selected = selectedRow?.departure ? {
    ...selectedRow,
    item: itemsByKey.get(selectedRow.item.key) || selectedRow.item,
    action: selectedRow.action && states.get(selectedRow.item.inbox.id).queue.find((action) => action.id === selectedRow.action.id),
  } : selectedRow
  const selectedState = selected && states.get(selected.item.inbox.id)
  const selectedVersion = selected && selectedState.unreadItems?.[selected.item.id]
  const unreadEntries = !selected || selectedVersion?.startsWith(manualUnreadPrefix) ? undefined
    : openedItem && unreadVisit?.item === openedItem ? unreadVisit.entries : selectedState.unreadActivity?.[selected.item.id]
  const mutateSelected = (...args) => mutateInbox(selected.item.inbox.id, ...args)
  const firstProcessedGroup = displayGroups.find((group) => group.processed)
  const stageCounts = { Inbox: inboxItems.filter(inFolder).length, Queue: activeQueueRows.length + replyReviewRows.length, Completed: completed.filter(inFolder).length }
  const selectFilter = (key, value) => { setDepartures([]); setFilters((current) => ({ ...current, [key]: value })) }
  function selectScope(id, folderId) {
    onSelectInbox(id, folderId)
    setPreviewSelection(null)
    setDepartures([])
    setArchiveExpanded(false)
    setNeedsApproval(false)
    setFilters({ source: "all", person: "all", theme: "all" })
  }
  function openInView(inboxId, id, rowId) {
    onOpenItem({ inboxId, id }, { scope: { inboxId: inbox.id, folderId: folder }, page, rowId })
  }
  function closeItem({ back = false } = {}) {
    if (!openedItem) return
    const current = readRoute(window.location)
    if (current?.inboxId !== openedItem.inboxId || current.itemId !== openedItem.id) return
    if (back && context?.fromList) window.history.back()
    else onSelectInbox(inbox.id, folder, { page, replace: true })
  }
  const clearApprovalFilter = () => animateView("list", () => { setDepartures([]); setNeedsApproval(false) })
  function recordDeparture(destination, ids = [selected?.id]) {
    const moved = new Set(ids)
    const receipts = displayGroups.flatMap(({ label, shown }) => shown.flatMap((row, index) =>
      moved.has(row.id) ? [{ ...row, scope, group: label, index, departure: destination }] : []))
    setDepartures((current) => [...current.filter((entry) => entry.scope !== scope || !moved.has(entry.id)), ...receipts])
    if (moved.has(selected?.id)) {
      setPreviewSelection(selected.id)
      closeItem()
    }
  }
  function dismissGroup(group) {
    const requests = viewInboxes.flatMap(({ id: inboxId }) => {
      const ids = group.entries.filter(({ item }) => item.inbox.id === inboxId).map(({ item }) => item.id)
      return ids.length ? [{ path: "items/dismiss", method: "POST", inboxId, body: { disposition: group.label, ids } }] : []
    })
    return mutateMany(requests, null, (saved) => recordDeparture("Dismissed", saved.flatMap(({ inboxId, result }) => result.ids.map((id) => itemKey(inboxId, id)))))
  }
  function updateSelected(body) {
    setPreviewSelection(selected.id)
    const inboxDestination = selected.item.disposition === "Must act" || hasItemActions(selected.item, selectedState.queue) ? "Inbox" : "Processed"
    const destination = body.dismiss ? "Dismissed" : body.done === true ? "Completed" : body.done === false ? inboxDestination : null
    return mutateSelected("items/" + encodeURIComponent(selected.item.id), { method: "PATCH", body }, null, destination ? () => recordDeparture(destination) : undefined)
  }
  function moveSelected(body, destination) {
    const sourceId = selected.item.inbox.id
    const crossInbox = body.inboxId !== sourceId
    const leavesView = crossInbox || (scopedFolderIds && !scopedFolderIds.has(body.folderId))
    const refreshInboxId = combined && crossInbox ? body.inboxId : undefined
    return mutateSelected(`items/${encodeURIComponent(selected.item.id)}/move`, { method: "POST", body, refreshInboxId }, `Moved to ${destination}.`,
      leavesView ? () => { setPreviewSelection(null); closeItem() } : undefined)
  }
  function approveSelected(body) {
    const scheduled = body.kind === "follow-up"
    const delegated = selected.item.coordinatorReady && body.kind === "task" && !demo
    return mutateSelected("queue", { method: "POST", body }, scheduled ? "Follow-up scheduled." : delegated ? "Assigned to Coop." : "Approved and queued.",
      !selected.item.coordinatorReady && selected.item.pending.length === 1 ? () => recordDeparture(scheduled ? "Scheduled" : "Queued") : undefined)
  }
  const inboxSending = (inboxId) => Boolean(states.get(inboxId)?.coordinatorBusy || outbox.some((entry) => !entry.failed && entry.inboxId === inboxId))
  async function sendMessage({ body, attachments, retry, key, inboxId, path, folderId }) {
    const message = retry ?? { id: crypto.randomUUID(), date: new Date().toISOString(), key, inboxId, body, attachments, folderId, coordinator: states.get(inboxId).coordinatorReady }
    setOutbox((current) => [...current.filter((entry) => entry.id !== message.id), { ...message, failed: false }])
    try {
      const result = await mutateInbox(inboxId, path, { method: "POST", body: { body, messageId: message.id, folderId: message.folderId,
        attachments: message.attachments?.map(({ name, data }) => ({ name, data })) } })
      setOutbox((current) => current.filter((entry) => entry.id !== message.id))
      if (path !== "inbox/replies" && !result.coordinator) notify(states.get(inboxId).agentsPaused ? "Message saved." : "Message saved. Agent review requested.")
    } catch {
      setOutbox((current) => current.map((entry) => entry.id === message.id ? { ...entry, failed: true } : entry))
    }
  }
  function replyToSelected(body, attachments, retry) {
    const { id, key, inbox: { id: inboxId } } = selected.item
    if (!openedItem) openInView(inboxId, id, selected.id)
    return sendMessage({ body, attachments, retry, key, inboxId, path: "items/" + encodeURIComponent(id) + "/replies?async=1" })
  }
  const composeState = states.get(composeInbox)
  const composeKey = `${composeInbox}/compose`
  const inboxMessage = outbox.findLast((entry) => entry.key === composeKey) ?? composeState?.inboxMessages?.at(-1)
  const inboxThinking = Boolean(inboxMessage && !inboxMessage.failed && !inboxMessage.answer &&
    (outbox.some((entry) => entry.id === inboxMessage.id) || composeState?.coordinatorMessageId === inboxMessage.id))
  const showInboxChat = inboxMessage && chatDismissals[composeInbox] !== inboxMessage.id
  function dismissInboxChat() {
    const updated = { ...chatDismissals, [composeInbox]: inboxMessage.id }
    setChatDismissals(updated)
    try { localStorage.setItem("coop:chat-dismissals", JSON.stringify(updated)) } catch {}
  }
  const sendInbox = (body, attachments, retry) => sendMessage({ body, attachments, retry, key: composeKey, inboxId: composeInbox, path: "inbox/replies", folderId: folder === allFolders ? null : folder })
  const filterOptions = (key, title) => [["all", title], ...[...new Set(items.flatMap((item) => filterValues(item, key)).filter(Boolean))].sort().map((value) => [value, key === "source" ? names[value] : value])]
  const reviewRequests = viewInboxes.filter(({ id }) => {
    const state = states.get(id)
    return !state.agentsPaused && (!state.scans.requestedAt || state.reviewWaitingForWindow)
  }).map(({ id: inboxId }) => ({ inboxId, path: "scan/request", method: "POST" }))
  const requestScan = () => void mutateMany(reviewRequests, demo ? "Demo review complete." : "Review requested. Agents can pick it up now.").catch(() => {})
  const runQueue = () => {
    const requests = [...new Set(approvedRows.map(({ item }) => item.inbox.id))].map((inboxId) => ({ inboxId, path: "queue/run", method: "POST" }))
    void mutateMany(requests, demo ? "Demo run recorded." : "Actions released to the local agent queue.").catch(() => {})
  }
  const empty = {
    Inbox: needsApproval ? ["Nothing needs approval.", "No proposals match this view."]
      : ["You’re caught up.", items.length ? "No open items match this view." : "Message Coop to add a task or request a review."],
    Queue: ["Queue is empty.", "Approve a proposal or message Coop to queue work."],
    Completed: ["Nothing completed yet.", "Resolved items appear here with their evidence and activity."],
    Activity: ["Select an activity to view its item.", ""],
  }[page]

  const pageScroll = hasMobileWebKit && compact && mobileDetail && Boolean(selected)
  return <div className={"workspace" + (mobileDetail && selected ? " mobile-detail-open" : "") + (pageScroll ? " edge-to-edge-detail" : "")}>
    {page === "Inbox" && <InboxCompletionReceipts scope={scope} groups={displayGroups} itemsByKey={itemsByKey} setDepartures={setDepartures} />}
    <ResizablePanelGroup orientation="horizontal" disabled={compact} defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged}>
      <ResizablePanel id="item-list" defaultSize={376} minSize={compact ? 0 : 288} maxSize={compact ? "100%" : "65%"} groupResizeBehavior="preserve-pixel-size">
        <Tabs value={page} onValueChange={go} className="items-panel" asChild>
          <section aria-label={page + " items"}>
            <div className="list-header">
              <div className="list-heading">
                <InboxSwitcher inbox={combined ? inbox : { ...inbox, folders }} inboxes={inboxesWithFolders}
                  folder={folder} onSelect={selectScope} onCreate={onCreateInbox} disabled={busy} />
                <div className="list-actions">
                  {demo && <Badge variant="outline" className="demo-label">Demo data</Badge>}
                  {page === "Inbox" && <Button variant="ghost" size="icon-sm" aria-label="Request review" title="Request review" onClick={requestScan} disabled={busy || !reviewRequests.length}><RefreshCw /></Button>}
                  {page === "Queue" && <Button size="sm" disabled={busy || states.get(viewInboxes[0].id).agentsPaused || !approvedRows.length} onClick={runQueue}><Play /> Run queue{approvedRows.length ? " · " + approvedRows.length : ""}</Button>}
                  <SettingsDialog inbox={viewInboxes.find(({ id }) => id === composeInbox) ?? viewInboxes[0]} inboxOptions={inboxOptions}
                    inboxes={inboxesWithFolders} deletedInboxes={deletedInboxes} states={states} tint={tint} onTintChange={changeTint} notifications={notifications} demo={demo}
                    onCreateInbox={onCreateInbox} onUpdateInbox={onUpdateInbox}
                    onDeleteInbox={onDeleteInbox} onRestoreInbox={onRestoreInbox}
                    onSaveFolder={async (inboxId, id, body) => {
                      const saved = await mutateInbox(inboxId, id ? `folders/${encodeURIComponent(id)}` : "folders", { method: id ? "PATCH" : "POST", body })
                      onFolderSaved(inboxId, saved)
                    }}
                    onSave={(inboxId, data) => mutateInbox(inboxId, "settings", { method: "PATCH", body: data }, "Settings saved.")}
                    onSaveSources={(inboxId, sourceCoverage, browserAccess) => mutateInbox(inboxId, "settings/sources", { method: "PATCH", body: { sourceCoverage, browserAccess } })}
                    onChromeConnection={(inboxId, profile, token) => mutateInbox(inboxId, "settings/chrome-connection",
                      token == null ? { method: "DELETE" } : { method: "POST", body: { profile, token } },
                      token == null ? "Chrome disconnected." : "Chrome paired.")} />
                </div>
              </div>
              <TabsList className="workflow-tabs" aria-label="Workflow" style={{ "--active-stage": stages.findIndex(([stage]) => stage === page), "--workflow-count": stages.length }}>
                {stages.map(([stage, Icon]) => <TabsTrigger key={stage} value={stage}>
                  <Icon /><span>{stage === "Completed" ? "Done" : stage}</span>{stage !== "Activity" && <CountBadge count={stageCounts[stage]} />}
                </TabsTrigger>)}
              </TabsList>
            </div>
            <TabsContent ref={paneRef} value={page} className="stage-content composer-pane">
              <h1 className="sr-only">{page}</h1>
              {page === "Queue" ? approvalCount > 0 && <div className="list-tools">
                <Button variant="outline" size="sm" className="queue-approval-shortcut" onClick={() => go("Inbox", true)}>
                  <ListFilter />{approvalCount === 1 ? "1 action needs approval" : `${approvalCount} actions need approval`}<ChevronRight />
                </Button>
              </div> : page !== "Activity" && <div className="list-tools">
                <div className="filters">
                  {[["source", "Source"], ["person", "Person"], ["theme", "Theme"]].map(([key, title]) => <Choice key={key} label={title} value={filters[key]} onChange={(value) => selectFilter(key, value)} options={filterOptions(key, title)} />)}
                  {page === "Inbox" && needsApproval && <Button variant="secondary" size="xs" className="approval-filter" aria-label="Clear Needs approval filter" onClick={clearApprovalFilter}>Needs approval <X /></Button>}
                </div>
              </div>}
              <div className="stage-scroll" key={page}>
                <div className="rows">
                  {page === "Activity" && <ActivityFeed states={states} inboxes={viewInboxes} combined={combined} selection={routeItemKey} onOpenItem={onOpenItem}
                    onSelect={(inboxId, id) => animateView("detail", () => openInView(inboxId, id))} />}
                  {showEmpty && <div className="list-empty"><strong>{empty[0]}</strong><p>{empty[1]}</p></div>}
                  {displayGroups.map((group) => <React.Fragment key={group.label}>
                    {group === firstProcessedGroup && <h2 className="processed-heading">Processed</h2>}
                    <section className="row-group" aria-label={group.label}>
                      {group.collapseId ? <Button variant="ghost" size="sm" className="section-toggle" aria-expanded={group.expanded} aria-controls={group.collapseId}
                        onClick={() => animateView("list", group.onToggle)}>
                        <span>{group.label}</span><CountBadge count={group.entries.length} /><ChevronRight aria-hidden="true" />
                      </Button> : <div className="group-label">{group.label}<CountBadge count={group.entries.length} urgent={group.label === "Escalated"} />
                        {group.processed && group.entries.length > 0 && <Button variant="ghost" size="sm" className="dismiss-group" disabled={busy}
                          aria-label={"Dismiss all in " + group.label} onClick={() => void dismissGroup(group).catch(() => {})}>Dismiss all</Button>}
                      </div>}
                      <div id={group.collapseId} hidden={group.expanded === false}>
                        {group.collapseId === "queue-history" && group.entries.length === 0 && <p className="list-empty">No action history yet.</p>}
                        {group.shown.map((entry) => <Row key={entry.id} item={entry.item} queue={states.get(entry.item.inbox.id).queue} currentFolder={folder}
                          queueAction={entry.action} reviewReply={entry.reviewReply}
                          departure={entry.departure || (page === "Inbox" && entry.item.closedAt ? "Completed" : undefined)} showInbox={combined} showColor={inboxes.length > 1}
                          showDone={group.showDone}
                          selected={selected?.id === entry.id} current={Boolean(openedItem && selected?.id === entry.id)}
                          onSelect={() => animateView("detail", () => openInView(entry.item.inbox.id, entry.item.id, entry.id))} />)}
                      </div>
                    </section>
                  </React.Fragment>)}
                </div>
              </div>
              <div ref={composerRef} className="composer-dock">
                {page === "Inbox" && <div className="inbox-composer">
                  {showInboxChat && <div className="inbox-prompt-preview">
                    <ChatDialog title="Inbox chat" description={composeState?.inbox.name} entries={inboxChat(composeState?.inboxMessages, inboxMessage)} thinking={inboxThinking}>
                      <button type="button" className="inbox-prompt-chat" aria-label="Open inbox chat" aria-live="polite">
                        <span className="inbox-prompt-text">{inboxMessage.answer || inboxMessage.body || inboxMessage.attachments?.map(({ name }) => name).join(", ")}</span>
                        {inboxThinking && <span className="context-progress"><LoaderCircle size={14} aria-hidden="true" />{composeState?.coordinatorReady ? "Thinking…" : "Sending…"}</span>}
                        {inboxMessage.failed && <span className="context-progress">Delivery unconfirmed</span>}
                      </button>
                    </ChatDialog>
                    {inboxMessage.failed && <Button size="xs" variant="ghost" type="button" disabled={inboxSending(composeInbox)}
                      onClick={() => void sendInbox(inboxMessage.body, inboxMessage.attachments, inboxMessage)}>Retry</Button>}
                    {inboxMessage.itemId && <Button variant="ghost" size="xs" onClick={() => {
                      if (inboxMessage.itemInboxId) onOpenItem({ id: inboxMessage.itemId, inboxId: inboxMessage.itemInboxId, folderId: inboxMessage.itemFolderId, closed: inboxMessage.itemClosed })
                      else openInView(composeInbox, inboxMessage.itemId)
                    }}>View item</Button>}
                    <Button type="button" size="icon-xs" variant="ghost" aria-label="Dismiss chat preview"
                      onClick={dismissInboxChat}><X /></Button>
                  </div>}
                  <PromptComposer label="Message Coop about this inbox" placeholder="Message inbox" sending={!composeState || inboxSending(composeInbox)} onSubmit={sendInbox}
                    inboxPicker={combined && {
                      label: "Message inbox", value: composeInbox, onChange: onRememberInbox,
                      options: inboxes.map((entry) => [entry.id, <span className="inbox-name"><InboxPickerMark inbox={entry} /><span>{entry.name}</span></span>]),
                    }} />
                </div>}
              </div>
            </TabsContent>
          </section>
        </Tabs>
      </ResizablePanel>
      <ResizableHandle withHandle className="pane-splitter" aria-label="Resize item list and details" />
      <ResizablePanel id="item-details" minSize={compact ? 0 : 340}>
        <main className="detail-panel" aria-label="Item details">
          {selected ? <Detail key={selected.item.key} item={selected.item} state={selectedState} action={selected.action} unreadEntries={unreadEntries} pageScroll={pageScroll}
            inboxes={inboxesWithFolders} notify={notify} onOpenItem={onOpenItem} onBack={() => animateView("detail", () => closeItem({ back: true }))}
            updateItem={updateSelected} onMove={moveSelected} busy={busy}
            onReviewSource={() => mutateSelected("items/" + encodeURIComponent(selected.item.id) + "/review-source",
              { method: "POST" }).then(({ reply }) => notify(reply))}
            onMarkUnread={() => mutateSelected("items/" + encodeURIComponent(selected.item.id) + "/unread", { method: "POST" }, "Marked unread.")}
            approve={approveSelected}
            completeManual={(body) => mutateSelected("queue/manual", { method: "POST", body }, "Action marked done.")}
            onAssignQueued={(id) => mutateSelected("queue/" + encodeURIComponent(id) + "/assign", { method: "POST" }, "Coop is choosing a worker.")}
            completeQueued={(id) => mutateSelected("queue/" + id + "/manual", { method: "POST" }, "Action marked done.", selected.action?.id === id
              ? () => recordDeparture("Completed") : undefined)}
            onReply={replyToSelected} outbox={outbox.filter((entry) => entry.key === selected.item.key)}
            sending={inboxSending(selected.item.inbox.id)}
            onDismissDraft={(body) => mutateSelected("items/" + encodeURIComponent(selected.item.id) + "/drafts/dismiss", { method: "POST", body }, "Draft dismissed.")}
            onDismissTask={(body) => mutateSelected("items/" + encodeURIComponent(selected.item.id) + "/tasks/dismiss", { method: "POST", body }, "Task dismissed.")}
            onDismissReplyReview={(replyId) => mutateSelected("items/" + encodeURIComponent(selected.item.id) + "/reply-review/dismiss",
              { method: "POST", body: { replyId } }, "Reply review dismissed.")}
            onReviewRun={(id, status) => mutateSelected("queue/" + encodeURIComponent(id) + "/review", { method: "POST", body: { status } },
              status === "reviewed" ? "Output marked reviewed." : "Output review dismissed.")}
            onDeployment={(id, status) => mutateSelected("queue/" + encodeURIComponent(id) + "/deploy",
              status === "deploy" ? { method: "POST" } : { method: "PATCH", body: { status } })}
            onRunApproved={() => mutateSelected("queue/run", { method: "POST", body: { itemId: selected.item.id } }, "Approved work released.")}
            cancel={(id) => mutateSelected("queue/" + id + "/cancel", { method: "POST" }, "Action cancelled.", selected.action?.id === id
              ? () => recordDeparture(selected.item.disposition === "Must act" ? "Inbox" : "Processed") : undefined)}
          /> : <div className="detail-empty"><Inbox size={22} />
            <p>{openedItem ? "Item unavailable." : empty[0]}</p>
            {openedItem && <Button variant="ghost" size="sm" onClick={() => closeItem({ back: true })}><ArrowLeft /> Back</Button>}
          </div>}
        </main>
      </ResizablePanel>
    </ResizablePanelGroup>
    {feedback && <div className={"feedback" + (feedback.error ? " feedback-error" : "")} role={feedback.error ? "alert" : "status"}>{feedback.text}</div>}
  </div>
}

const readNavigation = () => ({ route: readRoute(window.location), context: window.history.state?.coop })
const routeFolder = (folderId) => folderId === allFolders ? null : folderId

function InboxApp() {
  const [inboxes, setInboxes] = useState(null)
  const [error, setError] = useState("")
  const [{ route, context }, setNavigation] = useState(readNavigation)
  const [storedScope] = useState(() => {
    try { return { inboxId: localStorage.getItem("coop:inbox"), folderId: localStorage.getItem("coop:folder") } } catch { return {} }
  })
  const [lastInboxId, setLastInboxId] = useState(() => {
    try { return localStorage.getItem("coop:last-inbox") } catch { return null }
  })
  const [deletedInboxes, setDeletedInboxes] = useState([])
  const withColor = (entry, index) => ({ ...entry, color: entry.color ?? inboxColors[index % inboxColors.length] })
  const routeInbox = inboxes?.find(({ id }) => id === route?.inboxId)
  const invalid = route && (route.invalid || (!routeInbox && (route.inboxId !== allInboxes.id || route.itemId)))
  const scope = context?.scope ?? route ?? storedScope
  const scopedInbox = inboxes?.find(({ id }) => id === scope.inboxId)
  const inbox = scope.inboxId === allInboxes.id && inboxes?.length > 1 ? allInboxes : scopedInbox ?? routeInbox ?? inboxes?.[0]
  const folderId = inbox?.id === scope.inboxId ? routeFolder(scope.folderId) : null
  const openedItem = useMemo(() => route?.itemId && { id: route.itemId, inboxId: route.inboxId }, [route])

  useEffect(() => {
    api("inboxes").then(({ inboxes, deleted }) => { setInboxes(inboxes.map(withColor)); setDeletedInboxes(deleted ?? []) }).catch((error) => setError(error.message))
    const restoreNavigation = () => setNavigation(readNavigation())
    window.addEventListener("popstate", restoreNavigation)
    return () => window.removeEventListener("popstate", restoreNavigation)
  }, [])

  useEffect(() => {
    if (!inbox || invalid) return
    if (!route) {
      const folder = inbox.folders?.some(({ id }) => id === folderId) ? folderId : null
      navigate(inboxPath(inbox.id, folder), null, true)
    } else if (route.legacy) {
      const path = route.itemId ? itemPath(route.inboxId, route.itemId) : inboxPath(route.inboxId, routeFolder(route.folderId))
      navigate(path, route.itemId && folderId ? { scope: { inboxId: inbox.id, folderId } } : null, true)
    }
  }, [route, inbox, folderId, invalid])

  useEffect(() => {
    if (!inbox || invalid || !route) return
    if (inbox.id !== allInboxes.id) rememberInbox(inbox.id)
    try {
      localStorage.setItem("coop:inbox", inbox.id)
      localStorage.setItem("coop:folder", folderId ?? allFolders)
    } catch {}
  }, [inbox, folderId, invalid, route])

  function rememberInbox(id) {
    setLastInboxId(id)
    try { localStorage.setItem("coop:last-inbox", id) } catch {}
  }

  function navigate(path, context, replace) {
    const method = replace || window.location.pathname === path ? "replaceState" : "pushState"
    window.history[method](context ? { coop: context } : null, "", path)
    setNavigation(readNavigation())
  }

  function select(id, folderId, { page, replace } = {}) {
    navigate(inboxPath(id, routeFolder(folderId)), page ? { page } : null, replace)
  }

  function openItem(location, { scope, page, rowId, replace } = {}) {
    if (!inboxes.some(({ id }) => id === location.inboxId)) return
    const path = itemPath(location.inboxId, location.id)
    const listScope = scope ?? (location.folderId && { inboxId: location.inboxId, folderId: location.folderId })
    const fromList = scope && (!openedItem || (window.location.pathname === path && context?.fromList))
    navigate(path, listScope ? { scope: listScope, page, rowId, fromList } : null, replace)
  }

  async function deleteInbox(id) {
    const deleted = await api(`inboxes/${encodeURIComponent(id)}`, { method: "DELETE" })
    setInboxes((current) => current.filter((entry) => entry.id !== id))
    setDeletedInboxes((current) => [...current, deleted])
    if (id === inbox?.id || id === route?.inboxId) select("personal", null, { replace: true })
  }

  async function restoreInbox(id) {
    const restored = await api(`inboxes/${encodeURIComponent(id)}/restore`, { method: "POST" })
    setDeletedInboxes((current) => current.filter((entry) => entry.id !== id))
    setInboxes((current) => [...current, withColor(restored, current.length)])
  }

  async function create(body, selectNew = true) {
    const inbox = await api("inboxes", { method: "POST", body })
    setInboxes((current) => [...current, withColor(inbox, current.length)])
    if (selectNew) select(inbox.id)
  }

  async function update(id, body) {
    const updated = await api(`inboxes/${encodeURIComponent(id)}`, { method: "PATCH", body })
    setInboxes((current) => current.map((entry, index) => entry.id === id ? withColor({ ...entry, ...updated, color: updated.color }, index) : entry))
  }

  function folderSaved(inboxId, folder) {
    setInboxes((current) => current.map((entry) => {
      if (entry.id !== inboxId) return entry
      const folders = entry.folders ?? []
      return { ...entry, folders: folders.some(({ id }) => id === folder.id)
        ? folders.map((previous) => previous.id === folder.id ? folder : previous) : [...folders, folder] }
    }))
  }

  if (!inboxes) return <main className="startup" role={error ? "alert" : "status"}>{error || "Loading Coop…"}</main>
  if (invalid) return <main className="startup"><span>Inbox unavailable. <a href="/inboxes">Open inboxes</a></span></main>
  return <App key={inbox.id} inbox={inbox} inboxes={inboxes} deletedInboxes={deletedInboxes} openedItem={openedItem} context={context}
    lastInboxId={lastInboxId} onRememberInbox={rememberInbox}
    selectedFolder={folderId ?? allFolders} onOpenItem={openItem}
    onSelectInbox={select} onCreateInbox={create} onUpdateInbox={update} onFolderSaved={folderSaved} onDeleteInbox={deleteInbox} onRestoreInbox={restoreInbox} />
}

createRoot(document.getElementById("root")).render(<InboxApp />)
