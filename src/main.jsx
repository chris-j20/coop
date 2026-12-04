import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import Markdown from "react-markdown"
import { useDefaultLayout } from "react-resizable-panels"
import { ArrowLeft, ArrowUpRight, Bot, CalendarClock, Check, CheckCircle2, ChevronRight, Circle, Copy, Inbox, ListFilter, ListTodo, Play, Plus, RefreshCw, RotateCcw, Send, Settings2, Sparkles, SquareCheck, UserRound, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { hasItemActions, isActiveAction, pendingContextReply, pendingRecommendations } from "../shared/item-actions.js"
import { conversationEntries } from "../shared/conversation.js"
import "@fontsource-variable/geist"
import "./index.css"

const stages = [["Inbox", Inbox], ["Queue", Bot], ["Completed", SquareCheck]]
const names = { gmail: "Gmail", outlook: "Outlook", slack: "Slack", linear: "Linear", figma: "Figma", notion: "Notion", calendar: "Calendar", agent: "Agent", manual: "Manual" }
const favicons = { gmail: "gmail.ico", outlook: "outlook.ico", slack: "slack.png", linear: "linear.ico", figma: "figma.png", notion: "notion.ico", calendar: "calendar.ico" }
const priorityLabels = { urgent: "Escalated", today: "Due today", normal: "Normal", low: "Low" }
const actionStatuses = {
  approved: ["Approved", "indigo"], ready: ["Ready for agent", "indigo"], scheduled: ["Scheduled", "indigo"], claimed: ["In progress", "indigo"],
  done: ["Work done", "green"], expired: ["Ended", "muted"], "needs-review": ["Needs review", "amber"], skipped: ["Skipped", "muted"], cancelled: ["Cancelled", "muted"],
}
const manualStatus = ["Done manually", "green"]
const dispositions = ["Must act", "Can contribute", "FYI", "Ignored"]
const processedDispositions = dispositions.slice(1)
const allInboxes = { id: ":all", name: "All inboxes" }
const inboxColors = ["#e98b7c", "#7da9ed", "#79c79b", "#ad96e5", "#ddc153", "#e8a66c", "#df8cb8", "#72c4c6"]
const timeOnly = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
const dateTime = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
const compactViewport = window.matchMedia("(max-width: 720px)")
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")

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

function scheduleLabel(schedule) {
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" })
    .format(new Date("2000-01-01T" + schedule.time + ":00Z"))
  const end = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
    .format(new Date(schedule.through + "T00:00:00Z"))
  return "Daily at " + time + " through " + end + " · " + schedule.timeZone
}

function SourceIcon({ source }) {
  const favicon = favicons[source]
  const Symbol = source === "agent" ? Sparkles : Circle
  return <span className={"source-icon source-" + source} aria-hidden="true">
    {favicon ? <img src={"/source-icons/" + favicon} alt="" width={16} height={16} /> : <Symbol size={15} />}
  </span>
}

function SourceLink({ source, url, compact = false }) {
  const label = names[source] || "Source"
  if (!url) return <span className="source-unlinked" role="img" aria-label={label} title={label}><SourceIcon source={source} /></span>
  return <a className={compact ? "source-link compact" : "source-link"} href={url} target="_blank" rel="noreferrer" aria-label={"Open in " + label} title={"Open in " + label}>
    {compact ? <SourceIcon source={source} /> : <>Open in {label}<ArrowUpRight size={13} /></>}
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
    throw new Error(result.error || "coop could not finish the request.")
  }
  return response.json()
}

const itemKey = (inboxId, id) => `${inboxId}/item/${id}`

function visibleItem(item, queue, inbox) {
  const values = { ...item, ...item.overrides, inbox, key: itemKey(inbox.id, item.id) }
  values.person ||= item.recipient
  values.themeLabels = [...new Set([values.theme, ...(item.themes || [])].filter(Boolean))]
  values.sourceIds = [...new Set([item.source, ...item.messages.map((message) => message.source), ...item.findings.map((finding) => finding.source)])]
  values.sourceUrl = item.url || [...item.messages].reverse().find((message) => message.source === item.source && message.url)?.url
  values.overdue = Boolean(!item.closedAt && values.due && Date.parse(values.due) < Date.now())
  values.pending = item.closedAt ? [] : pendingRecommendations(item, queue)
  return values
}

function filterRank(item) {
  if (item.overdue || item.priority === "urgent") return 0
  if (item.priority === "today") return 1
  return item.priority === "normal" ? 2 : 3
}

function workLabel(item, actions) {
  const recent = [...actions].reverse().find((action) => action.itemId === item.id && action.status !== "cancelled")
  if (item.closedBy === "source") return ["Resolved at source", "green"]
  if (item.closedBy === "agent") return ["Work done", "green"]
  if (item.closedBy === "dismissed") return ["Dismissed", "muted"]
  if (item.closedAt) return ["Completed", "green"]
  if (pendingContextReply(item)) return ["Review requested", "indigo"]
  if (item.pending.length > 1) return [item.pending.length + " proposed", "indigo"]
  if (item.pending[0]?.retryActionId) return ["Needs review", "amber"]
  if (item.pending[0]?.kind === "reply") return ["Draft ready", "teal"]
  if (item.pending[0]?.schedule) return ["Follow-up proposed", "indigo"]
  if (item.pending.length) return ["Action proposed", "indigo"]
  if (recent?.status === "scheduled") return ["Scheduled", "indigo"]
  if (recent?.status === "claimed") return ["In progress", "indigo"]
  if (["approved", "ready"].includes(recent?.status)) return ["Queued", "indigo"]
  if (recent?.status === "needs-review" || recent?.status === "skipped") return ["Needs review", "amber"]
  if (item.enrichment && !item.enrichment.completedAt) return ["Needs enrichment", "muted"]
  if (recent?.status === "done" || recent?.status === "expired") return ["Awaiting follow-up", "muted"]
  if (item.disposition !== "Must act") return [item.disposition, "muted"]
  return null
}

function Status({ value }) {
  return value && <Badge variant="secondary" className={"state-badge tone-" + value[1]} title={value[2]}>{value[0]}</Badge>
}

function CountBadge({ count, urgent }) {
  return <span className={"stage-count" + (urgent && count > 0 ? " urgent-count" : "")} aria-live="polite"><span key={count}>{count}</span></span>
}

function priority(item) {
  if (item.closedAt) return null
  if (item.overdue) {
    const openedAt = item.messages[0]?.date || item.activity.at(-1)?.date || item.due
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(openedAt)) / 60_000))
    const hours = Math.floor(minutes / 60)
    const days = Math.floor(hours / 24)
    let age = "<1 min"
    if (days) age = days === 1 ? "1 day" : days + " days"
    else if (hours) age = hours + " hr"
    else if (minutes > 0) age = minutes + " min"
    return [age, "red", "Unanswered for " + (minutes > 0 ? age : "less than a minute")]
  }
  if (item.priority === "urgent") return ["Escalated", "red"]
  if (item.priority === "today") return ["Due today", "amber"]
  return null
}

function Choice({ label, value, onChange, options, compact = true }) {
  return <Select value={value} onValueChange={onChange}>
    <SelectTrigger aria-label={label} size="sm" className={compact ? "compact-select" : "w-full"}><SelectValue placeholder={label} /></SelectTrigger>
    <SelectContent position="popper">
      {options.map(([key, option]) => <SelectItem key={key} value={key}>{option}</SelectItem>)}
    </SelectContent>
  </Select>
}

function Row({ item, queue, selected, onSelect, queueAction, reviewReply, departure, showInbox, showColor }) {
  const label = reviewReply ? ["Awaiting review", "indigo"]
    : queueAction ? (queueAction.completedBy === "user" ? manualStatus : actionStatuses[queueAction.status]) : workLabel(item, queue)
  const title = queueAction?.title || item.title
  const context = queueAction ? [queueAction.title ? item.title : "", queueAction.recipient || (queueAction.nextRunAt ? "Next " + dateLabel(queueAction.nextRunAt) : "")].filter(Boolean)
    : reviewReply ? [reviewReply.body.slice(0, 160)] : [item.person || names[item.source], ...item.themeLabels]
  const text = <span className="row-text"><span className="row-title">{title}</span>
    <span className="row-context">{context.join(" · ")}</span>
  </span>
  return <div className={"item-row" + (showColor ? " inbox-row" : "") + (departure ? " departed-row" : "") + (selected ? " selected" : "")}
    style={showColor ? { "--inbox-color": item.inbox.color } : undefined} title={showInbox ? item.inbox.name : undefined}>
    <SourceLink source={item.source} url={item.sourceUrl} compact />
    <button type="button" className="row-select" onClick={onSelect} aria-pressed={selected}>
      {showInbox && <span className="sr-only">{item.inbox.name} inbox</span>}
      {text}
      <span className="row-badges">{departure
        ? <Badge variant="secondary" className={"state-badge departure-marker tone-" + ((departure === "Completed" || departure === "Done manually") ? "green" : departure === "Dismissed" ? "muted" : "indigo")}>{departure}</Badge>
        : <><Status value={priority(item)} /><Status value={label} /></>}</span>
    </button>
  </div>
}

function InboxName({ inbox }) {
  return <span className="inbox-name">{inbox.color && <span className="inbox-color" style={{ backgroundColor: inbox.color }} aria-hidden="true" />}
    <span>{inbox.name}</span>
  </span>
}

function InboxSwitcher({ inbox, inboxes, onSelect, onCreate, disabled }) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  async function submit(event) {
    event.preventDefault()
    const name = new FormData(event.currentTarget).get("name").trim()
    if (!name || saving) return
    setSaving(true)
    try { await onCreate(name); setOpen(false) }
    catch (error) { setError(error.message) }
    finally { setSaving(false) }
  }
  return <>
    <Select value={inbox.id} disabled={disabled} onValueChange={(id) => {
      if (id === ":new") { setError(""); setOpen(true) } else onSelect(id)
    }}>
      <SelectTrigger size="sm" className="inbox-switcher" aria-label="Switch inbox" title={inbox.name}><SelectValue /></SelectTrigger>
      <SelectContent position="popper" align="start">
        {inboxes.length > 1 && <SelectItem value={allInboxes.id}>{allInboxes.name}</SelectItem>}
        {inboxes.map((entry) => <SelectItem key={entry.id} value={entry.id} textValue={entry.name}><InboxName inbox={entry} /></SelectItem>)}
        <SelectItem value=":new"><Plus size={14} /> New inbox</SelectItem>
      </SelectContent>
    </Select>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader><DialogTitle>New inbox</DialogTitle><DialogDescription>Give this inbox a name.</DialogDescription></DialogHeader>
        <form className="field-form" onSubmit={submit}>
          <label>Inbox name<Input name="name" required maxLength={60} autoFocus /></label>
          {error && <p className="minor" role="alert">{error}</p>}
          <DialogFooter><Button type="submit" disabled={saving}>Create inbox</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>
}

function AddDialog({ inbox, inboxOptions, onAdd }) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [inboxId, setInboxId] = useState(inbox.id)
  async function submit(event) {
    event.preventDefault()
    const text = new FormData(event.currentTarget).get("text").trim()
    if (!text || saving) return
    setSaving(true)
    try {
      await onAdd(inboxId, { text })
      setOpen(false)
    } catch {} finally { setSaving(false) }
  }
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button size="icon-sm" variant="outline" aria-label="New item" title="New item"><Plus /></Button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>New item</DialogTitle><DialogDescription className="sr-only">Capture a note for your inbox.</DialogDescription></DialogHeader>
      <form className="field-form" onSubmit={submit}>
        {inboxOptions.length > 0 && <label>Inbox<Choice label="Inbox" value={inboxId} onChange={setInboxId} options={inboxOptions} compact={false} /></label>}
        <Textarea name="text" aria-label="What needs doing?" placeholder="What needs doing?" className="draft" required maxLength={3000} autoFocus />
        <DialogFooter><Button disabled={saving} type="submit">Add item</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

function TriageDialog({ item, onChange }) {
  const [open, setOpen] = useState(false)
  const [disposition, setDisposition] = useState(item.disposition)
  const [level, setLevel] = useState(item.priority)
  const due = item.due ? new Date(Date.parse(item.due) - new Date(item.due).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : ""
  async function submit(event) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const target = data.get("due")
    try {
      await onChange({ disposition, priority: level, theme: data.get("theme"), due: target ? new Date(target).toISOString() : "" })
      setOpen(false)
    } catch {}
  }
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button size="sm" variant="ghost"><ListFilter /> Triage</Button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Private triage</DialogTitle><DialogDescription>Set how this item appears in your digest.</DialogDescription></DialogHeader>
      <form className="field-form" onSubmit={submit}>
        <label>Participation<Choice label="Participation" value={disposition} onChange={setDisposition} options={dispositions.map((value) => [value, value])} compact={false} /></label>
        <label>Priority<Choice label="Priority" value={level} onChange={setLevel} options={Object.entries(priorityLabels)} compact={false} /></label>
        <label>Response target<Input name="due" type="datetime-local" defaultValue={due} /></label>
        <label>Theme<Input name="theme" maxLength={100} defaultValue={item.theme} /></label>
        <DialogFooter><Button type="submit">Save triage</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

function SettingsDialog({ inbox, inboxOptions, states, onSave, demo }) {
  const [open, setOpen] = useState(false)
  const [inboxId, setInboxId] = useState(inbox.id)
  const { settings } = states.get(inboxId)
  async function submit(event) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    try {
      await onSave(inboxId, { days: Number(data.get("days")), minutes: Number(data.get("minutes")) })
      setOpen(false)
    } catch {}
  }
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="Settings" title="Settings"><Settings2 /></Button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Review settings</DialogTitle><DialogDescription>{demo ? "These settings are stored in this demo session." : "Agents use these settings when they check for review requests."}</DialogDescription></DialogHeader>
      <form className="field-form" key={inboxId} onSubmit={submit}>
        {inboxOptions.length > 0 && <label>Inbox<Choice label="Inbox" value={inboxId} onChange={setInboxId} options={inboxOptions} compact={false} /></label>}
        <label>Initial lookback in days<Input name="days" type="number" required min="1" max="365" defaultValue={settings.days} /></label>
        <label>Request a review every N minutes<Input name="minutes" type="number" required min="0" max="1440" defaultValue={settings.minutes} /><small>Use 0 to request reviews manually.</small></label>
        <DialogFooter><Button type="submit">Save settings</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

function CoopMessage({ label, at, children }) {
  return <div className="proposal-message">
    <span className="brand-mark proposal-avatar" aria-hidden="true"><Inbox size={14} strokeWidth={2} /></span>
    <div className="proposal-content">
      <h3 className="proposal-author">coop {label && <span>{label}</span>} {at && <time dateTime={at}>{dateLabel(at)}</time>}</h3>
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

function Recommendation({ itemId, entry, at, approve, completeManual, notify, editable, assignment, cancel, completeQueued }) {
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
  const reply = entry.kind === "reply"
  const approved = assignment?.action
  const amended = approved && approved.body !== entry.body
  const title = approved?.title || entry.title || "Agent task"
  const label = approved ? "Draft reply" : !editable ? "Previous proposal" : entry.retryActionId ? "Review draft"
    : reply ? "Draft reply" : entry.schedule ? "Scheduled follow-up" : "Proposed action"
  return <section className="action-card proposal-card" aria-labelledby={heading}>
    <div className="action-card-meta">
      <ListTodo aria-hidden="true" />
      <Status value={[label, editable ? "amber" : "muted"]} />
      {at && !amended && <time dateTime={at}>{dateLabel(at)}</time>}
    </div>
    <div className="action-card-body">
      <h3 id={heading}>{title}</h3>
      {reply && <p className="minor">To {approved?.recipient ?? entry.recipient}</p>}
      {reply && editable ? <Textarea aria-labelledby={heading} value={draft} maxLength={12_000} onChange={(event) => setDraft(event.target.value)} className="draft" />
        : reply ? <HistoricDraft body={approved?.body ?? entry.body} /> : <MarkdownText>{entry.body}</MarkdownText>}
      {amended && <details className="more-messages original-draft">
        <summary>View original draft {at && <time dateTime={at}>{dateLabel(at)}</time>}</summary>
        <div className="context-bubble">{entry.body}</div>
      </details>}
      {entry.schedule && <p className="schedule-line"><CalendarClock size={14} />{scheduleLabel(entry.schedule)}</p>}
    </div>
    {editable && <div className="section-actions">
      {reply && <Button size="sm" variant="outline" onClick={copy}><Copy /> Copy</Button>}
      <Button size="sm" disabled={submitting || (reply && !draft.trim())} onClick={() => void submit()}>
        {reply ? <><Send /> {entry.retryActionId ? "Queue send again" : "Queue send"}</>
          : entry.schedule ? <><CalendarClock /> Accept schedule</> : <><Bot /> Assign to coop</>}
      </Button>
      <Button size="sm" variant="ghost" title={reply ? "Record that you sent this yourself" : undefined}
        disabled={submitting || (reply && !draft.trim())} onClick={() => void submit(true)}><UserRound /> {reply ? "Done" : "Mark done manually"}</Button>
    </div>}
    {assignment && <div className="assignment-rail">
      <ActionMetadata action={approved} at={assignment.at} />
      <ActionControls action={approved} cancel={cancel} completeQueued={completeQueued} />
    </div>}
  </section>
}

function ActionMetadata({ action, at, manual }) {
  const Icon = manual ? UserRound : Bot
  return <div className="action-card-meta assignment-meta">
    <Icon aria-hidden="true" />
    {!manual && <span>Assigned to coop</span>}
    {at && <time dateTime={at}>{dateLabel(at)}</time>}
    <Status value={manual ? manualStatus : isActiveAction(action) ? actionStatuses[action.status] : actionStatuses.approved} />
  </div>
}

function ActionControls({ action, cancel, completeQueued }) {
  if (!["approved", "ready", "scheduled"].includes(action.status)) return null
  return <div className="section-actions">
    <Button size="sm" variant="outline" onClick={() => void cancel(action.id).catch(() => {})}>{action.schedule ? "Cancel follow-up" : "Cancel action"}</Button>
    <Button size="sm" variant="ghost" title={action.kind === "reply" ? "Record that you sent this yourself" : undefined}
      onClick={() => void completeQueued(action.id).catch(() => {})}><UserRound />{action.kind === "reply" ? "Done" : action.schedule ? "Finish follow-up manually" : "Mark done manually"}</Button>
  </div>
}

function ActionCard({ action, at, cancel, completeQueued, manual = false }) {
  const heading = useId()
  const showBody = !manual || action.assignedTo === "user"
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
    {!manual && <ActionControls action={action} cancel={cancel} completeQueued={completeQueued} />}
  </section>
}

function ConversationTimeline({ item, events, onReply, awaitingReview, guidance, approve, cancel, completeManual, completeQueued, updateItem, notify }) {
  const [body, setBody] = useState("")
  const [remember, setRemember] = useState(false)
  const [saving, setSaving] = useState(false)
  async function submit(event) {
    event.preventDefault()
    if (saving || !body.trim()) return
    const form = event.currentTarget
    const data = new FormData(form)
    const guidance = remember ? { scope: data.get("scope"), body: data.get("guidance") } : undefined
    setSaving(true)
    try {
      await onReply({ body, unresolved: data.has("unresolved"), guidance })
      form.reset()
      setBody("")
      setRemember(false)
    } catch {} finally { setSaving(false) }
  }
  return <section className="detail-section context-thread" aria-label="Conversation with coop">
    {events.map(({ type, id, at, value }) => {
      if (type === "proposal" || type === "retry") return <Recommendation key={id} itemId={item.id} at={at}
        entry={value.entry} editable={value.editable} approve={approve} completeManual={completeManual} notify={notify}
        assignment={value.assignment} cancel={cancel} completeQueued={completeQueued} />
      if (type === "source") return <div className="message" key={id}>
        <div className="message-header"><SourceLink source={value.source} url={value.url} compact /><strong>{value.author}</strong><time dateTime={at}>{dateLabel(at)}</time></div>
        {value.body && <div className="source-quote"><MarkdownText>{value.body}</MarkdownText></div>}
      </div>
      if (type === "investigation") return <CoopMessage key={id} label="Investigation" at={at}>
        <ul className="findings">{value.map((finding, index) => <li key={index}>
          <SourceLink source={finding.source} url={finding.url} compact /><MarkdownText>{finding.text}</MarkdownText>
        </li>)}</ul>
      </CoopMessage>
      if (type === "subtasks") return <CoopMessage key={id} label="Subtasks" at={at}>
        <ul className="subtasks">{value.map((task) => <li key={task.id}>
          <label><input type="checkbox" checked={task.done} onChange={(event) => void updateItem({ subtask: { id: task.id, done: event.target.checked } }).catch(() => {})} /><span>{task.title}</span></label>
        </li>)}</ul>
      </CoopMessage>
      if (type === "resolution") return <CoopMessage key={id} label="Resolved at source" at={at}>
        <div className="resolution"><CheckCircle2 size={15} /><MarkdownText>{value}</MarkdownText></div>
      </CoopMessage>
      if (type === "activity") return <div className="timeline-activity" key={id}>
        <span>{value}</span>{at && <time dateTime={at}>{dateLabel(at)}</time>}
      </div>
      if (type === "approval") return <ActionCard key={id} action={value} at={at} cancel={cancel} completeQueued={completeQueued} />
      if (type === "outcome" && value.completedBy === "user") return <ActionCard key={id} action={value} at={at} manual />
      if (type === "outcome") return <CoopMessage key={id} label={actionStatuses[value.status]?.[0] || "Agent result"} at={at}>
        <div className="source-quote">
          {value.title && <strong className="proposal-title">{value.title}</strong>}
          {value.result && <MarkdownText>{value.result}</MarkdownText>}
        </div>
      </CoopMessage>
      if (type === "agent-reply") return <CoopMessage key={id} at={at}><div className="source-quote proposal-bubble context-bubble">{value}</div></CoopMessage>
      return <div key={id} className="context-message context-message-outgoing">
        <div className="message-header"><strong>You</strong><time dateTime={at}>{dateLabel(at)}</time></div>
        <div className="source-quote context-bubble">{value.body}</div>
        {value.unresolved && <div className="context-tags"><Status value={["Still unresolved", "muted"]} /></div>}
        {value.guidanceScope && <details className="more-messages context-tags">
          <summary>Saved guidance · {value.guidanceScope}</summary>
          <div className="source-quote context-bubble">{guidance?.find((note) => note.source === item.source && note.scope.toLowerCase() === value.guidanceScope.toLowerCase())?.body}</div>
        </details>}
      </div>
    })}
    <form className="context-form" onSubmit={submit}>
      <Textarea name="reply" aria-label="Reply to coop" placeholder="Reply to coop…" required maxLength={4000}
        value={body} onChange={(event) => setBody(event.target.value)} className="context-input" />
      {remember && <div className="field-form guidance-fields">
        <label>Message type<Input name="scope" placeholder="e.g. Zoho invoices" maxLength={120} required /></label>
        <label>Guidance<Textarea name="guidance" placeholder="What should coop know next time?" maxLength={2000} required /></label>
      </div>}
      <div className="context-actions">
        <label><input type="checkbox" name="unresolved" /> Still unresolved</label>
        <label><input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} /> Remember for similar messages</label>
        <Button type="submit" size="sm" disabled={saving || !body.trim()}><Send /> Reply to coop</Button>
      </div>
    </form>
    {awaitingReview && <p role="status" className="minor context-status">Awaiting agent review</p>}
  </section>
}

function Detail({ item, state, action, onBack, updateItem, approve, cancel, completeManual, completeQueued, notify, onReply, showInbox }) {
  const actions = state.queue.filter((entry) => entry.itemId === item.id)
  const awaitingReview = Boolean(pendingContextReply(item))
  const recommendations = action || item.closedAt ? [] : item.pending
  const events = conversationEntries(item, actions, recommendations)
  const hasActions = hasItemActions(item, actions)
  return <article className="detail">
    <header className="detail-header">
      <Button variant="ghost" size="sm" className="detail-back" onClick={onBack}><ArrowLeft /> Back</Button>
      <div className="detail-heading">
        <div><div className="eyeline">
          {showInbox && <><InboxName inbox={item.inbox} /><span className="bullet">·</span></>}
          <SourceIcon source={item.source} /> {names[item.source]}{item.themeLabels.length > 0 && <><span className="bullet">·</span><span>{item.themeLabels.join(" · ")}</span></>}
        </div>
          <h2>{item.title}</h2>
        </div>
        <SourceLink url={item.sourceUrl} source={item.source} />
      </div>
      <div className="detail-meta">
        <Status value={priority(item)} /><Status value={workLabel(item, state.queue)} />
        {item.due && <span>Respond by {dateLabel(item.due)}</span>}
        <div className="detail-controls">
          <TriageDialog item={item} onChange={updateItem} />
          {item.closedAt ? <Button variant="outline" size="sm" onClick={() => void updateItem({ done: false }).catch(() => {})}>
            <RotateCcw /> {item.closedBy === "dismissed" ? "Restore" : "Reopen"}
          </Button> : <>
            <Button variant="outline" size="sm" onClick={() => void updateItem({ dismiss: true }).catch(() => {})}><X /> Dismiss</Button>
            {hasActions && <Button variant="outline" size="sm" onClick={() => void updateItem({ done: true }).catch(() => {})}><Check /> Mark done</Button>}
          </>}
        </div>
      </div>
      {item.summary && <p className="detail-reason">{item.summary}</p>}
      {item.reason && <p className="detail-reason">{item.reason}</p>}
      {item.recipient && !recommendations.some((entry) => entry.kind === "reply") && !actions.some((entry) => entry.recipient) && <p className="detail-reason">To {item.recipient}</p>}
    </header>

    <ConversationTimeline item={item} events={events} onReply={onReply} awaitingReview={awaitingReview} guidance={state.guidance}
      approve={approve} cancel={cancel} completeManual={completeManual} completeQueued={completeQueued} updateItem={updateItem} notify={notify} />
  </article>
}

function App({ inbox, inboxes, onSelectInbox, onCreateInbox }) {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: "coop-workspace", onlySaveAfterUserInteractions: true })
  const compact = useSyncExternalStore(subscribeViewport, () => compactViewport.matches)
  const combined = inbox.id === allInboxes.id
  const viewInboxes = combined ? inboxes : [inbox]
  const [states, setStates] = useState(null)
  const pollVersion = useRef(0)
  const writes = useRef(0)
  const [page, setPage] = useState("Inbox")
  const [archiveExpanded, setArchiveExpanded] = useState(false)
  const [selection, setSelection] = useState(null)
  const [mobileDetail, setMobileDetail] = useState(false)
  const [departures, setDepartures] = useState([])
  const [filters, setFilters] = useState({ source: "all", person: "all", theme: "all" })
  const [needsApproval, setNeedsApproval] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    async function poll() {
      if (writes.current) return
      const version = ++pollVersion.current
      try {
        const entries = await Promise.all((combined ? inboxes : [inbox]).map(async ({ id }) => [id, await api("state", { inbox: id })]))
        if (!cancelled && version === pollVersion.current) setStates(new Map(entries))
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
      const results = await Promise.allSettled(requests.map(({ path, inboxId, ...options }) => api(path, { ...options, inbox: inboxId })))
      const snapshots = await Promise.allSettled(requests.map(({ inboxId }) => api("state", { inbox: inboxId })))
      const saved = results.flatMap((result, index) => result.status === "fulfilled" ? [{ inboxId: requests[index].inboxId, result: result.value }] : [])
      const updated = snapshots.flatMap((snapshot, index) => snapshot.status === "fulfilled" ? [[requests[index].inboxId, snapshot.value]] : [])
      const apply = () => {
        setStates((current) => new Map([...current, ...updated]))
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
      setPage(next)
      setNeedsApproval(approvalOnly)
      setSelection(null)
      setMobileDetail(false)
      setDepartures([])
      setArchiveExpanded(false)
      setFilters({ source: "all", person: "all", theme: "all" })
    })
  }

  if (!states) return <main className="startup" role="status">{feedback?.text || "Loading coop…"}</main>

  const items = viewInboxes.flatMap((owner) => {
    const state = states.get(owner.id)
    return state.items.map((item) => visibleItem(item, state.queue, owner))
  })
  const itemsByKey = new Map(items.map((item) => [item.key, item]))
  const queueRows = viewInboxes.flatMap(({ id }) => states.get(id).queue.map((action) => ({
    id: `${id}/action/${action.id}`, item: itemsByKey.get(itemKey(id, action.itemId)), action,
  }))).filter((entry) => entry.item)
  const demo = states.get(viewInboxes[0].id).demo
  const inboxOptions = combined ? inboxes.map(({ id, name }) => [id, name]) : []
  const sorted = [...items].sort((a, b) => filterRank(a) - filterRank(b) || (a.due || "9999").localeCompare(b.due || "9999") || (b.messages.at(-1)?.date || "").localeCompare(a.messages.at(-1)?.date || ""))
  const filterValues = (item, key) => key === "theme" ? item.themeLabels : key === "source" ? item.sourceIds : [item.person]
  const match = (item) => Object.entries(filters).every(([key, value]) => value === "all" || filterValues(item, key).includes(value))
  const activeQueueRows = queueRows.filter(({ action }) => isActiveAction(action))
  const queuedIds = new Set(activeQueueRows.map(({ item }) => item.key))
  const inboxItems = sorted.filter((item) => !item.closedAt && (!queuedIds.has(item.key) || item.pending.length > 0))
  const approvalItems = inboxItems.filter((item) => item.pending.length > 0)
  const approvalCount = approvalItems.reduce((count, item) => count + item.pending.length, 0)
  const inboxSections = new Map(["Escalated", "Proposed actions", "Open items", ...processedDispositions].map((label) => [label, []]))
  for (const item of needsApproval ? approvalItems : inboxItems) {
    let section = item.disposition
    if (item.disposition === "Must act" && filterRank(item) === 0) section = "Escalated"
    else if (item.pending.length) section = "Proposed actions"
    else if (item.disposition === "Must act" || hasItemActions(item, states.get(item.inbox.id).queue)) section = "Open items"
    inboxSections.get(section).push(item)
  }
  const closed = items.filter((item) => item.closedAt).sort((a, b) => b.closedAt.localeCompare(a.closedAt))
  const completed = closed.filter((item) => item.closedBy !== "dismissed")
  const dismissed = closed.filter((item) => item.closedBy === "dismissed")
  const replyReviewRows = items.flatMap((item) => {
    const reviewReply = pendingContextReply(item)
    return reviewReply ? [{ id: item.key, item, reviewReply }] : []
  }).sort((a, b) => a.reviewReply.date.localeCompare(b.reviewReply.date))
  const approvedRows = activeQueueRows.filter(({ action }) => action.status === "approved")
  const rows = (entries) => entries.filter(match).map((item) => ({ id: item.key, item }))
  const groups = page === "Inbox" ? Array.from(inboxSections, ([label, entries]) => ({ label, entries: rows(entries), processed: processedDispositions.includes(label) }))
  : page === "Completed" ? [
    { label: "Resolved at source", entries: rows(completed.filter((item) => item.closedBy === "source")) },
    { label: "Work done", entries: rows(completed.filter((item) => item.closedBy !== "source")) },
    { label: "Dismissed", entries: rows(dismissed), collapseId: "dismissed-items" },
  ] : [
    { label: "Approved actions", entries: activeQueueRows.filter(({ action }) => !action.schedule) },
    { label: "Scheduled follow-ups", entries: activeQueueRows.filter(({ action }) => action.schedule) },
    { label: "Replies awaiting review", entries: replyReviewRows },
    { label: "History", entries: queueRows.filter(({ action }) => !isActiveAction(action)).reverse().sort((a, b) => b.action.date.localeCompare(a.action.date)), collapseId: "queue-history" },
  ]
  const visible = groups.flatMap(({ entries, collapseId }) => collapseId && !archiveExpanded ? [] : entries)
  const visibleIds = new Set(visible.map((entry) => entry.id))
  const scope = JSON.stringify([page, needsApproval, filters])
  const displayGroups = groups.map((group) => {
    if (group.collapseId && !archiveExpanded) return { ...group, shown: [] }
    const shown = [...group.entries]
    for (const row of departures) {
      if (row.scope === scope && row.group === group.label && !visibleIds.has(row.id)) shown.splice(row.index, 0, row)
    }
    return { ...group, shown }
  }).filter((group) => group.shown.length || (group.collapseId && (group.entries.length || page === "Queue")))
  const showEmpty = page === "Queue" ? !displayGroups.some((group) => !group.collapseId) : !displayGroups.length
  const selectedRow = displayGroups.flatMap((group) => group.shown).find((row) => row.id === selection) || visible[0]
  const selected = selectedRow?.departure ? {
    ...selectedRow,
    item: itemsByKey.get(selectedRow.item.key) || selectedRow.item,
    action: selectedRow.action && states.get(selectedRow.item.inbox.id).queue.find((action) => action.id === selectedRow.action.id),
  } : selectedRow
  const selectedState = selected && states.get(selected.item.inbox.id)
  const mutateSelected = (...args) => mutateInbox(selected.item.inbox.id, ...args)
  const firstProcessedGroup = displayGroups.find((group) => group.processed)
  const stageCounts = { Inbox: inboxItems.length, Queue: activeQueueRows.length + replyReviewRows.length, Completed: completed.length }
  const scans = viewInboxes.map(({ id }) => states.get(id).scans)
  const scannedAt = scans.map((scan) => scan.lastSuccess || (scan.success === false ? "" : scan.finishedAt)).filter(Boolean).sort().at(-1)
  const anyRequested = scans.some((scan) => scan.requestedAt)
  const anyFailed = scans.some((scan) => scan.success === false)
  const scanSummary = combined ? viewInboxes.map(({ id, name }) => {
    const { summary, requestedAt } = states.get(id).scans
    return `${name} · ${requestedAt ? "Review requested" : summary || "Awaiting first review"}`
  }).join("\n") : scans[0].summary
  const selectFilter = (key, value) => { setDepartures([]); setFilters((current) => ({ ...current, [key]: value })) }
  const clearApprovalFilter = () => animateView("list", () => { setDepartures([]); setNeedsApproval(false) })
  function recordDeparture(destination, ids = [selected?.id]) {
    const moved = new Set(ids)
    const receipts = displayGroups.flatMap(({ label, shown }) => shown.flatMap((row, index) =>
      moved.has(row.id) ? [{ ...row, scope, group: label, index, departure: destination }] : []))
    setDepartures((current) => [...current.filter((entry) => entry.scope !== scope || !moved.has(entry.id)), ...receipts])
    setMobileDetail(false)
  }
  function dismissGroup(group) {
    const requests = viewInboxes.flatMap(({ id: inboxId }) => {
      const ids = group.entries.filter(({ item }) => item.inbox.id === inboxId).map(({ item }) => item.id)
      return ids.length ? [{ path: "items/dismiss", method: "POST", inboxId, body: { disposition: group.label, ids } }] : []
    })
    return mutateMany(requests, null, (saved) => recordDeparture("Dismissed", saved.flatMap(({ inboxId, result }) => result.ids.map((id) => itemKey(inboxId, id)))))
  }
  function updateSelected(body) {
    const inboxDestination = selected.item.disposition === "Must act" || hasItemActions(selected.item, selectedState.queue) ? "Inbox" : "Processed"
    const destination = body.dismiss ? "Dismissed" : body.done === true ? "Completed" : body.done === false ? inboxDestination : null
    return mutateSelected("items/" + encodeURIComponent(selected.item.id), { method: "PATCH", body }, null, destination ? () => recordDeparture(destination) : undefined)
  }
  function approveSelected(body) {
    const scheduled = body.kind === "follow-up"
    return mutateSelected("queue", { method: "POST", body }, scheduled ? "Follow-up scheduled." : "Approved and queued.",
      selected.item.pending.length === 1 ? () => recordDeparture(scheduled ? "Scheduled" : "Queued") : undefined)
  }
  function replyToSelected(body) {
    const reopensItem = body.unresolved && selected.item.closedAt
    const leavesQueue = ["approved", "ready", "scheduled"].includes(selected.action?.status)
    return mutateSelected("items/" + encodeURIComponent(selected.item.id) + "/replies", { method: "POST", body }, "Reply saved. Agent review requested.",
      reopensItem || leavesQueue ? () => recordDeparture("Inbox") : undefined)
  }
  const filterOptions = (key, title) => [["all", title], ...[...new Set(items.flatMap((item) => filterValues(item, key)).filter(Boolean))].sort().map((value) => [value, key === "source" ? names[value] : value])]
  const reviewRequests = viewInboxes.filter(({ id }) => !states.get(id).scans.requestedAt).map(({ id: inboxId }) => ({ inboxId, path: "scan/request", method: "POST" }))
  const requestScan = () => void mutateMany(reviewRequests, demo ? "Demo review complete." : "Review requested. Agents can pick it up now.").catch(() => {})
  const runQueue = () => {
    const requests = [...new Set(approvedRows.map(({ item }) => item.inbox.id))].map((inboxId) => ({ inboxId, path: "queue/run", method: "POST" }))
    void mutateMany(requests, demo ? "Demo run recorded." : "Actions released to the local agent queue.").catch(() => {})
  }
  const empty = {
    Inbox: needsApproval ? ["Nothing needs approval.", "No proposals match this view."]
      : ["You’re caught up.", items.length ? "No open items match this view." : "Request a review for your agent, or add a manual item."],
    Queue: ["Queue is empty.", "Approve a proposal or reply to coop to queue work."],
    Completed: ["Nothing completed yet.", "Resolved items appear here with their evidence and activity."],
  }[page]

  return <div className={"workspace" + (mobileDetail && selected ? " mobile-detail-open" : "")}>
    <ResizablePanelGroup orientation="horizontal" disabled={compact} defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged}>
      <ResizablePanel id="item-list" defaultSize={376} minSize={compact ? 0 : 288} maxSize={compact ? "100%" : "65%"} groupResizeBehavior="preserve-pixel-size">
        <Tabs value={page} onValueChange={go} className="items-panel" asChild>
          <section aria-label={page + " items"}>
            <div className="list-header">
              <div className="list-heading">
                <div className="wordmark">
                  <span className="brand-mark" aria-hidden="true"><Inbox size={14} strokeWidth={2.5} /></span>
                  <strong className="brand-name">coop</strong>
                  <InboxSwitcher inbox={inbox} inboxes={inboxes} onSelect={onSelectInbox} onCreate={onCreateInbox} disabled={busy} />
                </div>
                <div className="list-actions">
                  {page === "Inbox" && <><Button variant="ghost" size="icon-sm" aria-label="Request review" title="Request review" onClick={requestScan} disabled={busy || !reviewRequests.length}><RefreshCw /></Button>
                    <AddDialog inbox={viewInboxes[0]} inboxOptions={inboxOptions} onAdd={async (inboxId, data) => {
                      const result = await mutateInbox(inboxId, "items", { method: "POST", body: data }, "Item added.")
                      setFilters({ source: "all", person: "all", theme: "all" }); setNeedsApproval(false); setSelection(itemKey(inboxId, result.id)); setMobileDetail(true)
                    }} /></>}
                  {page === "Queue" && <Button size="sm" disabled={busy || !approvedRows.length} onClick={runQueue}><Play /> Run queue{approvedRows.length ? " · " + approvedRows.length : ""}</Button>}
                  <SettingsDialog inbox={viewInboxes[0]} inboxOptions={inboxOptions} states={states} demo={demo}
                    onSave={(inboxId, data) => mutateInbox(inboxId, "settings", { method: "PATCH", body: data }, "Settings saved.")} />
                </div>
              </div>
              <TabsList className="workflow-tabs" aria-label="Workflow" style={{ "--active-stage": stages.findIndex(([stage]) => stage === page) }}>
                {stages.map(([stage, Icon]) => <TabsTrigger key={stage} value={stage}>
                  <Icon /><span>{stage}</span><CountBadge count={stageCounts[stage]} />
                </TabsTrigger>)}
              </TabsList>
            </div>
            <TabsContent value={page} className="stage-content">
              <h1 className="sr-only">{page}</h1>
              {page === "Queue" ? approvalCount > 0 && <div className="list-tools">
                <Button variant="outline" size="sm" className="queue-approval-shortcut" onClick={() => go("Inbox", true)}>
                  <ListFilter />{approvalCount === 1 ? "1 action needs approval" : `${approvalCount} actions need approval`}<ChevronRight />
                </Button>
              </div> : <div className="list-tools">
                <div className="filters">
                  {[["source", "Source"], ["person", "Person"], ["theme", "Theme"]].map(([key, title]) => <Choice key={key} label={title} value={filters[key]} onChange={(value) => selectFilter(key, value)} options={filterOptions(key, title)} />)}
                  {page === "Inbox" && needsApproval && <Button variant="secondary" size="xs" className="approval-filter" aria-label="Clear Needs approval filter" onClick={clearApprovalFilter}>Needs approval <X /></Button>}
                </div>
              </div>}
              <div className="rows" key={page}>
                {showEmpty && <div className="list-empty"><strong>{empty[0]}</strong><p>{empty[1]}</p></div>}
                {displayGroups.map((group) => <React.Fragment key={group.label}>
                  {group === firstProcessedGroup && <h2 className="processed-heading">Processed</h2>}
                  <section className="row-group" aria-label={group.label}>
                    {group.collapseId ? <Button variant="ghost" size="sm" className="section-toggle" aria-expanded={archiveExpanded} aria-controls={group.collapseId}
                      onClick={() => animateView("list", () => setArchiveExpanded(!archiveExpanded))}>
                      <ChevronRight /> {group.label} <CountBadge count={group.entries.length} />
                    </Button> : <div className="group-label">{group.label}<CountBadge count={group.entries.length} urgent={group.label === "Escalated"} />
                      {group.processed && group.entries.length > 0 && <Button variant="ghost" size="sm" className="dismiss-group" disabled={busy}
                        aria-label={"Dismiss all in " + group.label} onClick={() => void dismissGroup(group).catch(() => {})}>Dismiss all</Button>}
                    </div>}
                    <div id={group.collapseId} hidden={group.collapseId && !archiveExpanded}>
                      {group.collapseId === "queue-history" && group.entries.length === 0 && <p className="list-empty">No action history yet.</p>}
                      {group.shown.map((entry) => <Row key={entry.id} item={entry.item} queue={states.get(entry.item.inbox.id).queue}
                        queueAction={entry.action} reviewReply={entry.reviewReply} departure={entry.departure} showInbox={combined} showColor={inboxes.length > 1}
                        selected={selected?.id === entry.id} onSelect={() => {
                          if (!compact && selected?.id === entry.id) return
                          animateView("detail", () => { setSelection(entry.id); setMobileDetail(true) })
                        }} />)}
                    </div>
                  </section>
                </React.Fragment>)}
              </div>
            </TabsContent>
            <footer className="list-footer">
              <div className="scan-status" title={scanSummary || undefined}>
                <span className={"scan-dot" + (anyFailed ? " scan-error" : "")} />
                {anyRequested ? "Review requested" : anyFailed ? "Review needs attention" : scannedAt ? (combined ? "Latest review " : "Last review ") + timeOnly.format(new Date(scannedAt)) : "Awaiting first review"}
              </div>
              {demo && <Badge variant="outline" className="demo-label">Demo data</Badge>}
            </footer>
          </section>
        </Tabs>
      </ResizablePanel>
      <ResizableHandle withHandle className="pane-splitter" aria-label="Resize item list and details" />
      <ResizablePanel id="item-details" minSize={compact ? 0 : 340}>
        <main className="detail-panel" aria-label="Item details">
          {selected ? <Detail key={selected.id + selected.item.closedAt} item={selected.item} state={selectedState} action={selected.action} showInbox={combined}
            notify={notify} onBack={() => animateView("detail", () => setMobileDetail(false))}
            updateItem={updateSelected}
            approve={approveSelected}
            completeManual={(body) => mutateSelected("queue/manual", { method: "POST", body }, "Action marked done manually.")}
            completeQueued={(id) => mutateSelected("queue/" + id + "/manual", { method: "POST" }, "Action marked done manually.", selected.action?.id === id
              ? () => recordDeparture("Done manually") : undefined)}
            onReply={replyToSelected}
            cancel={(id) => mutateSelected("queue/" + id + "/cancel", { method: "POST" }, "Action cancelled.", selected.action?.id === id
              ? () => recordDeparture(selected.item.disposition === "Must act" ? "Inbox" : "Processed") : undefined)}
          /> : <div className="detail-empty"><Inbox size={22} /><p>{empty[0]}</p></div>}
        </main>
      </ResizablePanel>
    </ResizablePanelGroup>
    {feedback && <div className={"feedback" + (feedback.error ? " feedback-error" : "")} role={feedback.error ? "alert" : "status"}>{feedback.text}</div>}
  </div>
}

function InboxApp() {
  const [inboxes, setInboxes] = useState(null)
  const [error, setError] = useState("")
  const [selectedId, setSelectedId] = useState(() => {
    try { return localStorage.getItem("coop:inbox") } catch { return null }
  })
  const withColor = (entry, index) => ({ ...entry, color: inboxColors[index] ?? `hsl(${(index * 137.508) % 360} 68% 70%)` })

  useEffect(() => {
    api("inboxes").then(({ inboxes }) => setInboxes(inboxes.map(withColor))).catch((error) => setError(error.message))
  }, [])

  function select(id) {
    setSelectedId(id)
    try { localStorage.setItem("coop:inbox", id) } catch {}
  }

  async function create(name) {
    const inbox = await api("inboxes", { method: "POST", body: { name } })
    setInboxes((current) => [...current, withColor(inbox, current.length)])
    select(inbox.id)
  }

  if (!inboxes) return <main className="startup" role={error ? "alert" : "status"}>{error || "Loading coop…"}</main>
  const inbox = selectedId === allInboxes.id && inboxes.length > 1 ? allInboxes : inboxes.find(({ id }) => id === selectedId) || inboxes[0]
  return <App key={inbox.id} inbox={inbox} inboxes={inboxes} onSelectInbox={select} onCreateInbox={create} />
}

createRoot(document.getElementById("root")).render(<InboxApp />)
