import express from "express"
import { randomUUID, timingSafeEqual } from "node:crypto"
import { mkdtempSync, realpathSync } from "node:fs"
import { createServer } from "node:http"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { openStore } from "./store.js"
import { clearUnread, markItemUnread } from "./unread.js"
import { parseAttachments, saveAttachments, serveAttachment } from "./attachments.js"
import { createTailnetRelease } from "./tailnet-release.js"
import { openInboxes, saveFolder } from "./inboxes.js"
import { claimSource, expireSourceClaim, finishSource, retryFailedSources, sourceReviewActive, sourceStatus } from "./source-sync.js"
import { createSourceIdentityLookup } from "./source-identity.js"
import { pollReviewBridge } from "./review-bridge.js"
import { browserTaskActive, claimBrowserTask, expireBrowserTasks, finishBrowserTask, pendingBrowserTask } from "./browser-tasks.js"
import { chromePairing, openChromeConnections, runChromeInvestigation, verifyChromeConnection } from "./chrome-worker.js"
import { agentSessionId, hasAgentSession, runAgentTurn, verifyAgent } from "./agents.js"
import { chromeReviewItems, runChromeSourceReview } from "./chrome-source-review.js"
import { applyCoordinatorResult, claimQueuedTask, coordinatorPrompt, coordinatorSchema, coordinatorTasks, delegationSource, demoCoordinator, pastedThreadLink } from "./coordinator.js"
import { activateStagedRelease, delegateAction, loadProjects } from "./delegation.js"
import { applyInboxResult, inboxPrompt, inboxSchema } from "./inbox-coordinator.js"
import { actionIsReady, addActionNextSteps, addContextReply, addItemTask, addManual, addManualTask, addRunFindings, cancelAction, cosideTodos, dismissContextReview, dismissDraft, dismissProcessed, dismissTask, enrichManual, enrichmentWork, event, expireSchedules, finishAction, finishManually, folderIdFor, ingest, makeAction, moveItem, now, patchItem, recordReview, recoverOpeningRequests, requireValue, resolveDelegationReview, resolveDeployment, reviewSources, scheduleTask, text, updateCosideTodo } from "./digest.js"
import { demo } from "./demo.js"
import { agentProviders } from "../shared/agents.js"
import { actionRecommendationId, isActiveAction, isCurrentAction, isUpcomingTask, needsDeployment, pendingContextReply, pendingRecommendations, requiresHuman } from "../shared/item-actions.js"
import { folderPaths } from "../shared/folders.js"
import { cosideUrl, inboxRoute } from "../shared/routes.js"
import { reviewDays, reviewWaitingForWindow, scheduledReviewDue, validReviewWindow } from "../shared/review-schedule.js"

const args = new Set(process.argv.slice(2))
const demoMode = args.has("--demo")
const dev = args.has("--dev")
const port = Number(process.env.COOP_PORT || (demoMode ? 4358 : 4357))
const root = fileURLToPath(new URL("..", import.meta.url))
const directory = demoMode ? mkdtempSync(join(tmpdir(), "coop-demo-")) : process.env.COOP_DATA_DIR || join(homedir(), ".local", "share", "coop", "data")
const store = openStore(directory, demoMode ? demo() : {})
const inboxes = openInboxes(store)
const app = express()
const server = createServer(app)
const api = express.Router()
const coordinatorRuns = new Map()
const delegatedRuns = new Map()
const chromeConnections = openChromeConnections(store.folder + ".chrome-connections.json")
let chromeRun
const sourceIdentity = createSourceIdentityLookup()
const localProjects = () => demoMode ? new Map() : loadProjects(directory, root)
app.disable("x-powered-by")

const localHosts = new Set(["localhost:" + port, "127.0.0.1:" + port])
const tailnetHosts = new Set((process.env.COOP_ALLOWED_HOSTS || "").toLowerCase().split(",").map((host) => host.trim()).filter(Boolean))
const tailnetUser = process.env.COOP_TAILSCALE_USER?.trim().toLowerCase()
const cosideWebUrl = cosideUrl(process.env.COOP_COSIDE_WEB_URL)
const password = process.env.COOP_ACCESS_TOKEN || ""
const tailnetRelease = dev || demoMode ? null : createTailnetRelease({ checkout: realpathSync(root), port, allowedHosts: tailnetHosts, password })
const isMutation = (method) => !["GET", "HEAD", "OPTIONS"].includes(method)

app.use((req, res, next) => {
  const directHost = req.get("host")?.toLowerCase()
  const forwardedHost = req.get("x-forwarded-host")?.toLowerCase()
  const host = forwardedHost || directHost
  const local = !forwardedHost && localHosts.has(directHost)
  const tailnetHttps = Boolean(forwardedHost && req.get("x-forwarded-proto") === "https")
  res.locals.coopLocal = local
  res.locals.coopSecure = local || tailnetHttps
  if (!local) {
    if (!tailnetHosts.has(host)) return res.status(403).json({ error: "Host is not allowed." })
    // Serve replaces these headers, and the backend only listens on loopback.
    const signedIn = tailnetUser && tailnetHttps &&
      req.get("tailscale-user-login")?.toLowerCase() === tailnetUser
    if (!signedIn) {
      if (!password) return res.status(403).json({ error: "Open Coop using your authorized Tailscale account." })
      const expected = Buffer.from("Basic " + Buffer.from("coop:" + password).toString("base64"))
      const actual = Buffer.from(req.get("authorization") || "")
      if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) {
        res.set("WWW-Authenticate", 'Basic realm="coop", charset="UTF-8"')
        return res.status(401).send("Sign in to Coop.")
      }
    }
  }
  if (isMutation(req.method)) {
    const origin = req.get("origin")
    const expectedOrigin = (local ? "http://" : "https://") + host
    if ((origin && origin !== expectedOrigin) || req.get("sec-fetch-site") === "cross-site" || req.get("x-coop-client") !== "1") {
      return res.status(403).json({ error: "Use the same-origin Coop app or local CLI." })
    }
  }
  res.set({ "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" })
  if (!dev) res.set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
  next()
})
app.use("/api", (req, res, next) => { res.set("Cache-Control", "no-store"); next() })
const json = express.json({ limit: "8mb" })
const messageJson = express.json({ limit: "24mb" })
app.use("/api", (req, res, next) => (req.method === "POST" && /^\/(?:inbox|items\/[^/]+)\/replies\/?$/.test(req.path) ? messageJson : json)(req, res, next), api)

const inboxDirectory = () => inboxes.list().map((entry) => ({ ...entry, folders: inboxes.get(entry.id).get().folders ?? [] }))
const otherInboxes = (id) => inboxDirectory().filter((entry) => entry.id !== id)
  .map(({ id, name, folders }) => ({ id, name, folders: folderPaths(folders).map(({ id, path }) => ({ id, path })) }))

api.get("/inboxes", (_, res) => res.json({ inboxes: inboxDirectory(), deleted: inboxes.listDeleted() }))
api.post("/inboxes", (req, res) => res.status(201).json(inboxes.create(req.body?.name, req.body?.color)))
api.patch("/inboxes/:id", (req, res) => res.json(inboxes.update(req.params.id, req.body ?? {})))
api.delete("/inboxes/:id", (req, res) => {
  const state = inboxes.get(req.params.id)?.get()
  requireValue(!coordinatorRuns.has(req.params.id) && (!state || !sourceReviewActive(state)), "This inbox has work in progress.")
  res.json(inboxes.remove(req.params.id))
})
api.post("/inboxes/:id/restore", (req, res) => {
  const { id } = inboxes.restore(req.params.id)
  res.json(inboxDirectory().find((entry) => entry.id === id))
})
api.get("/attachments/:id", (req, res, next) => serveAttachment(store.folder, req, res, next))
api.get("/source-identity", async (req, res) => res.json(await sourceIdentity(req.query.origin)))
api.get("/notifications", (req, res) => {
  const cursor = now()
  const after = typeof req.query.after === "string" ? Date.parse(req.query.after) : NaN
  let count = 0
  let location = null
  if (Number.isFinite(after)) {
    const since = new Date(after).toISOString()
    for (const { id: inboxId } of inboxes.list()) {
      const state = inboxes.get(inboxId).get()
      for (const item of state.items) {
        if (item.closedAt || !Object.hasOwn(state.unreadItems ?? {}, item.id)) continue
        // The first event travels with the item, even when it moves between inboxes.
        const firstEvent = item.activity?.at(-1)
        if (firstEvent?.date >= since && firstEvent.date < cursor && /^(Reviewed by agent|Added by (?:coop|you))$/.test(firstEvent.text)) {
          count++
          if (count === 1) location = { id: item.id, inboxId }
        }
      }
    }
  }
  res.json({ cursor, count, item: count === 1 ? location : null })
})
api.use((req, res, next) => {
  const inbox = inboxes.get(req.get("X-Coop-Inbox"))
  if (!inbox) return res.status(404).json({ error: "Unknown inbox. Check its ID and try again." })
  req.inbox = inbox
  next()
})

function getItem(state, id) {
  const item = state.items.find((entry) => entry.id === id)
  requireValue(item, "Unknown item.")
  return item
}

function status(inbox) {
  const { sourceReview, ...state } = inbox.get()
  const items = recoverOpeningRequests(state.items, inboxes.list().map(({ id }) => id === inbox.info.id ? state : inboxes.get(id).get()))
  const turn = coordinatorRuns.get(inbox.info.id)
  return { ...state, items, cosideWebUrl, unreadCount: inboxes.unreadCount(), demo: demoMode, inbox: inbox.info, agentsPaused: agentsPaused(), coordinatorReady: Boolean(activeConnection(state.orchestrator)),
    chromePaired: Boolean(chromeConnections.get(inbox.info.id, state.browserAccess?.profile)),
    sourceSync: sourceStatus({ ...state, sourceReview }, agentsPaused()),
    reviewWaitingForWindow: reviewWaitingForWindow(state),
    coordinatorBusy: Boolean(turn), coordinatorWorkingOn: turn?.itemId ?? null, coordinatorMessageId: turn?.messageId ?? null }
}

function requestScan(inbox, state, type = "requested", source) {
  if (source && state.scans.requestedAt) return state
  const scans = recordReview(state.scans, type)
  if (scans === state.scans) return state
  return inbox.save({ ...state, scans: source ? { ...scans, requestedSource: source } : scans }, "Request digest review")
}

api.get("/state", (req, res) => res.json(status(req.inbox)))

api.get("/coside/todos", (req, res) => {
  if (!res.locals.coopLocal) return res.sendStatus(403)
  res.json({ todos: cosideTodos(req.inbox.get()) })
})

api.put("/coside/todos", (req, res) => {
  if (!res.locals.coopLocal) return res.sendStatus(403)
  const state = req.inbox.get()
  const next = updateCosideTodo(state, req.body)
  if (next !== state) req.inbox.save(next, "Update Coside todo")
  res.json({ todos: cosideTodos(next) })
})


api.post("/folders", (req, res) => res.status(201).json(saveFolder(req.inbox, null, req.body ?? {})))
api.patch("/folders/:id", (req, res) => res.json(saveFolder(req.inbox, req.params.id, req.body ?? {})))
api.get("/folders", (req, res) => res.json(req.inbox.get().folders ?? []))

function destinationLabel(id, folderId) {
  requireValue(typeof id === "string" && id, "Choose an available inbox.")
  const inbox = inboxes.get(id)
  requireValue(inbox, "Choose an available inbox.")
  const { folders } = inbox.get()
  const folder = folderPaths(folders).find((entry) => entry.id === folderId)
  requireValue(!folderId || folder, "Choose a folder in the destination inbox.")
  return folder ? `${inbox.info.name} / ${folder.path}` : inbox.info.name
}

function captureTask(inbox, state, response, defaultFolderId, request, record) {
  const destinationId = response.inboxId || inbox.info.id
  const sameInbox = destinationId === inbox.info.id
  const folderId = response.folderId === ":root" ? null : response.folderId || (sameInbox ? defaultFolderId ?? null : null)
  const label = destinationLabel(destinationId, folderId)
  const destination = sameInbox ? state : inboxes.get(destinationId).get()
  const brief = text(response.brief, 3000, "Item brief", true)
  const added = addManualTask(destination, { title: response.title, taskTitle: response.target, body: response.text, brief, folderId }, "coop", request)
  const location = { id: added.item.id, inboxId: destinationId, folderId }
  const next = record(sameInbox ? added.state : state, location, `Added “${added.item.title}” to ${label}.`)
  if (sameInbox) inbox.save(next, "Create task from coop")
  else inboxes.saveStates(new Map([[inbox.info.id, next], [destinationId, added.state]]), "Create task in another inbox")
}

function agentSettings(inbox) {
  return { paused: agentsPaused(), connections: store.get().connections ?? {}, orchestrator: inbox.get().orchestrator ?? null,
    automaticTailnetRelease: tailnetRelease ? store.get().automaticTailnetRelease === true : null,
    projects: [...localProjects().values()].map(({ id, name }) => ({ id, name })) }
}

const agentsPaused = () => store.get().agentsPaused === true

function saveConnection(provider, value, message) {
  const state = store.get()
  store.save({ ...state, connections: { ...state.connections, [provider]: value } }, message)
}

function activeConnection(orchestrator) {
  if (agentsPaused()) return null
  const connection = store.get().connections?.[orchestrator?.provider]
  return connection?.enabled && connection.checkedAt && !connection.error ? connection : null
}

function requireVerified(provider) {
  requireValue(activeConnection({ provider }), "Verify this agent before choosing it as an orchestrator.")
}

api.get("/agents", (req, res) => res.json(agentSettings(req.inbox)))

api.patch("/agents/pause", (req, res) => {
  const paused = req.body?.paused
  requireValue(typeof paused === "boolean", "Choose whether to pause agents.")
  store.save({ ...store.get(), agentsPaused: paused }, paused ? "Pause all agents" : "Resume all agents")
  if (paused) for (const controller of [...delegatedRuns.values(), ...Array.from(coordinatorRuns.values(), (turn) => turn.controller)]) controller.abort()
  if (paused) chromeRun?.abort()
  if (paused) for (const { id } of inboxes.list()) {
    const inbox = inboxes.get(id)
    const state = inbox.get()
    const next = expireBrowserTasks(expireSourceClaim(state, Date.now(), true), true)
    if (next !== state) inbox.save(next, "Pause browser work")
  }
  if (!paused) startPendingChromeTask()
  res.json(agentSettings(req.inbox))
})

api.patch("/agents/tailnet-preview", (req, res) => {
  const { enabled } = req.body ?? {}
  requireValue(tailnetRelease && typeof enabled === "boolean", "Configure a Coop Tailnet host to enable automatic testing.")
  store.save({ ...store.get(), automaticTailnetRelease: enabled }, "Update automatic Tailnet preview")
  res.json(agentSettings(req.inbox))
})

api.patch("/agents/:provider", (req, res) => {
  const { provider } = req.params
  const enabled = req.body?.enabled
  requireValue(Object.hasOwn(agentProviders, provider) && typeof enabled === "boolean", "Choose an agent and whether to enable it.")
  if (Boolean(store.get().connections?.[provider]?.enabled) !== enabled) {
    saveConnection(provider, { enabled }, `${enabled ? "Enable" : "Disable"} ${agentProviders[provider].name}`)
  }
  res.json(agentSettings(req.inbox))
})

api.post("/agents/:provider/verify", async (req, res) => {
  requireValue(!agentsPaused(), "Resume agents before verifying a connection.")
  const { provider } = req.params
  requireValue(Object.hasOwn(agentProviders, provider), "Unknown agent.")
  const connection = store.get().connections?.[provider]
  requireValue(connection?.enabled, "Enable this agent first.")
  const error = demoMode ? null : await verifyAgent(provider)
  requireValue(!agentsPaused(), "Agents were paused during verification.")
  requireValue(store.get().connections?.[provider] === connection, "The connection changed while you were verifying it. Try again.")
  saveConnection(provider, { enabled: true, checkedAt: now(), error }, `Check ${agentProviders[provider].name} connection`)
  if (provider === "chatgpt" && !error) startPendingChromeTask()
  res.json(agentSettings(req.inbox))
})

api.put("/orchestrator", async (req, res) => {
  const { provider, mode, sessionId: value } = req.body ?? {}
  const previous = req.inbox.get().orchestrator ?? null
  let orchestrator = null
  if (provider !== null) {
    requireValue(typeof provider === "string" && Object.hasOwn(agentProviders, provider) && ["new", "existing"].includes(mode), "Choose an orchestrator and session type.")
    requireVerified(provider)
    const sessionId = mode === "existing" ? agentSessionId(provider, value) : previous?.provider === provider && previous.mode === "new" ? previous.sessionId : null
    if (mode === "existing") {
      requireValue(sessionId, "Enter a valid local session ID.")
      const found = demoMode || await hasAgentSession(provider, sessionId).catch(() => false)
      requireValue(found, `This session was not found in the local ${agentProviders[provider].runtime} history.`)
      requireValue(!inboxes.list().some(({ id }) => {
        if (id === req.inbox.info.id) return false
        const other = inboxes.get(id).get().orchestrator
        return other?.provider === provider && other.sessionId === sessionId
      }), "This session is already assigned to another inbox.")
      requireVerified(provider)
    }
    orchestrator = { provider, mode, sessionId }
  }
  const state = req.inbox.get()
  requireValue((state.orchestrator ?? null) === previous, "The orchestrator changed while you were editing it. Try again.")
  req.inbox.save({ ...state, orchestrator }, orchestrator ? "Set inbox orchestrator" : "Clear inbox orchestrator")
  res.json(agentSettings(req.inbox))
})

api.get("/work", (req, res) => {
  const state = req.inbox.get()
  const paused = agentsPaused()
  res.json({
    inbox: req.inbox.info,
    agentsPaused: paused,
    scan: { ...state.scans, ...((paused || reviewWaitingForWindow(state)) && { requestedAt: null }), lookbackDays: state.settings.days, frequencyMinutes: state.settings.minutes,
      scheduleEnabled: state.settings.scheduleEnabled ?? state.settings.minutes > 0 },
    outstanding: paused ? [] : state.items.filter((item) => !item.closedAt && !pendingContextReply(item) && ["Must act", "Can contribute"].includes(item.overrides.disposition || item.disposition)),
    contextReviews: paused ? [] : state.items.filter(pendingContextReply),
    guidance: state.guidance || [],
    sourceCoverage: state.sourceCoverage ?? null,
    browserAccess: state.browserAccess ?? null,
    folders: state.folders ?? [],
    folderInstructions: "File reviewed items in a matching folder by including its folderId on ingest. Keep folderId unspecified if the fit is unclear. A user's manual move takes precedence.",
    itemTitleInstructions: "Title each item with its lasting subject, for example Lounge lighting replacement. Keep individual actions in recommendations, for example Follow up on compatible fittings. Keep the item title meaningful after any one action is dismissed, deferred, or done.",
    taskInstructions: "Set availableAt on a task or draft recommendation when it should surface for action, and dueAt for a known deadline. Use ISO timestamps with an explicit offset. For example, when booking opens in the future, use the day booking opens. Keep an email draft within its reply recommendation and use taskLabel for a concise action. User-set dates take precedence.",
    enrichment: paused ? [] : enrichmentWork(state),
    ready: paused ? 0 : state.queue.filter((action) => actionIsReady(action)).length,
  })
})

api.post("/ingest", (req, res) => {
  requireValue(!demoMode, "Use a regular instance to import agent findings.")
  const { updated, ...next } = ingest(req.inbox.get(), req.body?.items)
  if (updated) req.inbox.save(next, "Import agent review")
  res.json({ updated, total: next.items.length })
})

api.post("/items", (req, res) => {
  const { state, item } = addManual(req.inbox.get(), req.body || {})
  req.inbox.save(state, "Add manual item")
  res.status(201).json({ id: item.id })
})

api.post("/inbox/replies", async (req, res) => {
  const inbox = req.inbox
  const state = inbox.get()
  const { orchestrator } = state
  const connection = activeConnection(orchestrator)
  const files = parseAttachments(req.body?.attachments)
  const attachments = files.map(({ meta }) => meta)
  const body = text(req.body?.body, 4000, "Message", attachments.length > 0)
  const folderId = req.body?.folderId == null ? null : folderIdFor(state, req.body.folderId)
  const id = agentSessionId("claude", req.body?.messageId)
  requireValue(id, "Invalid message ID.")
  const existing = state.inboxMessages?.find((entry) => entry.id === id)
  if (existing) {
    requireValue(existing.body === body && JSON.stringify(existing.attachments ?? []) === JSON.stringify(attachments), "This message ID was already used.")
    return res.status(202).json({ id })
  }
  requireValue(!coordinatorRuns.has(inbox.info.id), "The coordinator is already working in this inbox.")
  saveAttachments(store.folder, files)
  const input = { id, date: now(), body, folderId, ...(attachments.length && { attachments }) }
  const recorded = { ...state, inboxMessages: [...(state.inboxMessages ?? []), input] }
  const fallback = { target: "", title: "", text: "", operation: "reply", reply: "Connect an orchestrator in Settings to act on this request." }
  if (!connection || demoMode) {
    const capture = body.match(/^(?:please\s+)?(?:add|create|capture)(?:\s+(?:an?\s+)?(?:task|item|note))?\s*[:–—]?\s+([\s\S]+)$/i)?.[1]?.trim()
    const response = capture ? { ...fallback, operation: "add_task", title: Array.from(capture.split("\n")[0]).slice(0, 120).join(""), text: capture.slice(0, 3000), reply: "Added the task to your inbox." }
      : fallback
    inbox.save(applyInboxResult(recorded, id, response, state, { composed: false }), "Record inbox message")
    return res.status(202).json({ id })
  }
  const controller = new AbortController()
  coordinatorRuns.set(inbox.info.id, { messageId: id, controller })
  try {
    inbox.save(recorded, "Record inbox message")
    res.status(202).json({ id })
    let next
    try {
      const turn = await runAgentTurn(orchestrator, inboxPrompt(recorded, body, folderId, otherInboxes(inbox.info.id), inbox.info.name), inboxSchema, controller.signal, files)
      const latest = inbox.get()
      const sessionId = agentSessionId(orchestrator.provider, turn.sessionId)
      requireValue(!controller.signal.aborted && latest.orchestrator === orchestrator && activeConnection(orchestrator) === connection &&
        sessionId && (!orchestrator.sessionId || orchestrator.sessionId === sessionId), "The coordinator changed while this ran. Try again.")
      if (turn.response.operation === "add_task") {
        captureTask(inbox, latest, turn.response, folderId, input, (state, location, reply) => ({
          ...state,
          ...(!orchestrator.sessionId && { orchestrator: { ...orchestrator, sessionId } }),
          inboxMessages: state.inboxMessages.map((entry) => entry.id === id ? { ...entry, answer: reply, answerAt: now(),
            itemId: location.id, itemInboxId: location.inboxId, itemFolderId: location.folderId } : entry),
        }))
        return
      }
      if (turn.response.operation === "move_item_to_inbox") {
        const { target: itemId, text: destinationId } = turn.response
        const folderId = turn.response.folderId || null
        const item = getItem(latest, itemId)
        requireValue(recorded.items.includes(item), "That item changed while I was working. Try again.")
        const reply = `Moved “${item.title}” to ${destinationLabel(destinationId, folderId)}.`
        const result = applyInboxResult(latest, id, { operation: "reply", reply }, recorded)
        if (!orchestrator.sessionId) result.orchestrator = { ...orchestrator, sessionId }
        result.inboxMessages = result.inboxMessages.map((entry) => entry.id === id ? { ...entry, itemId, itemInboxId: destinationId } : entry)
        inboxes.transfer(inbox.info.id, result, itemId, destinationId, folderId)
        return
      }
      next = applyInboxResult(latest, id, turn.response, recorded)
      if (!orchestrator.sessionId) next.orchestrator = { ...orchestrator, sessionId }
    } catch (error) {
      next = applyInboxResult(inbox.get(), id, { ...fallback, reply: controller.signal.aborted ? "Agent work was paused. Your message is saved."
        : error.status === 400 ? error.message : "I couldn’t finish this request. Check the coordinator in Settings and try again." }, recorded)
    }
    inbox.save(next, "Record inbox coordinator outcome")
    for (const action of next.queue.filter((entry) => entry.delegation?.replyId === id && entry.status === "claimed")) {
      startDelegation(inbox, action, orchestrator.provider)
    }
  } finally { coordinatorRuns.delete(inbox.info.id) }
})

api.post("/items/dismiss", (req, res) => {
  const current = req.inbox.get()
  const { state, ids } = dismissProcessed(current, req.body || {})
  if (state !== current) req.inbox.save(state, "Dismiss processed items")
  res.json({ ids })
})

api.post("/items/:id/enrich", (req, res) => {
  requireValue(!demoMode, "Use a regular instance to submit agent enrichment.")
  const current = req.inbox.get()
  const { state, item } = enrichManual(current, getItem(current, req.params.id), req.body)
  if (state !== current) req.inbox.save(state, "Enrich manual item")
  res.json(item)
})

function threadReviewChromeStatus(inboxId, state) {
  if (!chromeConnections.get(inboxId, state.browserAccess?.profile)) return "unpaired"
  if (!activeConnection({ provider: "chatgpt" })) return "unverified"
}

api.post("/items/:id/review-source", (req, res) => {
  const inbox = req.inbox
  const state = inbox.get()
  const item = getItem(state, req.params.id)
  requireValue(activeConnection(state.orchestrator), "Connect the inbox orchestrator in Settings → Agents before reviewing a source.")
  requireValue(!coordinatorRuns.has(inbox.info.id), "The coordinator is already working on a message in this inbox.")
  requireValue(!pendingContextReply(item), "Finish reviewing the item’s pending reply first.")
  requireValue(!state.queue.some((action) => action.itemId === item.id && action.delegation?.threadReview && isActiveAction(action)),
    "A source review is already queued or running for this item.")
  const recorded = addContextReply(state, item, {
    body: "Re-review the original source for updates and add new findings with source links.", messageId: randomUUID(),
  }, { coordinator: true })
  const sent = getItem(recorded, item.id)
  const reply = sent.replies.at(-1)
  const next = applyCoordinatorResult(recorded, sent, reply.id, [], { operation: "request_review", target: "" },
    { chromeStatus: threadReviewChromeStatus(inbox.info.id, state), keepApprovedActions: true })
  inbox.save(next, "Request item source review")
  startPendingChromeTask()
  res.status(202).json({ id: item.id, reply: getItem(next, item.id).replies.at(-1).agentReply })
})

api.post("/items/:id/replies", async (req, res) => {
  const state = req.inbox.get()
  const item = getItem(state, req.params.id)
  const orchestrator = state.orchestrator
  const connection = activeConnection(orchestrator)
  const files = parseAttachments(req.body?.attachments)
  const attachments = files.map(({ meta }) => meta)
  const recorded = addContextReply(state, item, { ...req.body, attachments }, { coordinator: Boolean(connection) })
  if (recorded === state) return res.status(201).json({ id: item.id, coordinator: Boolean(connection), closed: Boolean(item.closedAt) })
  if (connection) requireValue(!coordinatorRuns.has(req.inbox.info.id), "The coordinator is already working on a message in this inbox.")
  saveAttachments(store.folder, files)
  if (orchestrator && connection) {
    const inboxId = req.inbox.info.id
    const controller = new AbortController()
    const sent = getItem(recorded, item.id)
    const reply = sent.replies.at(-1)
    coordinatorRuns.set(inboxId, { itemId: item.id, messageId: reply.id, controller })
    try {
      req.inbox.save(recorded, "Record message to coordinator")
      if (req.query.async === "1") res.status(202).json({ id: item.id, coordinator: true })
      const tasks = coordinatorTasks(sent, recorded.queue)
      let latest
      let next
      try {
        const threadLinkReply = pastedThreadLink(sent)
        const turn = threadLinkReply ? { response: { operation: "request_review", target: "" } }
          : demoMode ? { response: demoCoordinator(reply.body) } : await runAgentTurn(orchestrator,
          coordinatorPrompt(sent, tasks, reply.body, recorded.sourceCoverage, folderPaths(recorded.folders), otherInboxes(inboxId), req.inbox.info.name), coordinatorSchema, controller.signal, files)
        latest = req.inbox.get()
        requireValue(!controller.signal.aborted && getItem(latest, item.id) === sent && latest.orchestrator === orchestrator && activeConnection(orchestrator) === connection,
          "The item or coordinator changed while this ran.")
        const sessionId = demoMode ? null : agentSessionId(orchestrator.provider, turn.sessionId)
        requireValue(demoMode || threadLinkReply || (sessionId && (!orchestrator.sessionId || orchestrator.sessionId === sessionId)), "The agent returned a different session.")
        if (turn.response.operation === "create_task") {
          captureTask(req.inbox, latest, turn.response, sent.folderId, reply, (state, location, replyText) => ({
            ...applyCoordinatorResult(state, sent, reply.id, tasks, { operation: "reply", reply: replyText }, { createdItem: location }),
            ...(sessionId && !orchestrator.sessionId && { orchestrator: { ...orchestrator, sessionId } }),
          }))
          if (!res.headersSent) res.status(201).json({ id: item.id, coordinator: true, closed: Boolean(item.closedAt) })
          return
        }
        if (turn.response.operation === "move_item_to_inbox") {
          const { target: destinationId, text } = turn.response
          const folderId = text || null
          const message = `Moved to ${destinationLabel(destinationId, folderId)}.`
          const result = applyCoordinatorResult(latest, sent, reply.id, tasks, { operation: "reply", reply: message })
          if (sessionId && !orchestrator.sessionId) result.orchestrator = { ...orchestrator, sessionId }
          const location = inboxes.transfer(inboxId, result, item.id, destinationId, folderId, { replyId: reply.id })
          if (!res.headersSent) return res.status(201).json({ id: item.id, coordinator: true, closed: Boolean(item.closedAt), location })
          return
        }
        const chromeStatus = turn.response.operation === "request_review" ? threadReviewChromeStatus(inboxId, latest) : undefined
        next = applyCoordinatorResult(latest, sent, reply.id, tasks, turn.response, { chromeStatus })
        if (sessionId && !orchestrator.sessionId) next.orchestrator = { ...orchestrator, sessionId }
      } catch (error) {
        latest = req.inbox.get()
        const current = getItem(latest, item.id)
        const message = controller.signal.aborted ? "Agent work was paused. Your message is saved."
          : error.status === 400 ? error.message + " Send another message to try again."
          : "I couldn’t finish this request. Check the coordinator in Settings and try again."
        next = applyCoordinatorResult(latest, current, reply.id, [], { operation: "reply", reply: message })
      }
      req.inbox.save(next, "Record coordinator outcome")
      if (next.queue.some((action) => action.delegation?.replyId === reply.id && action.delegation.threadReview)) startPendingChromeTask()
      for (const action of next.queue.filter((entry) => entry.delegation?.replyId === reply.id && entry.status === "claimed")) {
        startDelegation(req.inbox, action, orchestrator.provider)
      }
      if (!res.headersSent) return res.status(201).json({ id: item.id, coordinator: true, closed: Boolean(getItem(next, item.id).closedAt) })
      return
    } finally { coordinatorRuns.delete(inboxId) }
  }
  if (!demoMode && !agentsPaused()) recorded.scans = recordReview(state.scans, "requested")
  req.inbox.save(recorded, "Record private item reply")
  res.status(201).json({ id: req.params.id, closed: Boolean(getItem(recorded, item.id).closedAt) })
})

api.post("/items/:id/reply-review/dismiss", (req, res) => {
  const inbox = req.inbox
  const state = inbox.get()
  const item = getItem(state, req.params.id)
  const updated = dismissContextReview(item, req.body?.replyId)
  if (updated !== item) inbox.save({ ...state, items: state.items.map((entry) => entry === item ? updated : entry) }, "Dismiss reply review")
  res.json({ reviewedReplyId: updated.reviewedReplyId })
})

api.post("/items/:id/move", (req, res) => {
  requireValue(coordinatorRuns.get(req.inbox.info.id)?.itemId !== req.params.id, "This item has work in progress.")
  const { inboxId, folderId } = req.body ?? {}
  res.json(inboxes.move(req.inbox, req.params.id, inboxId, folderId))
})

api.post("/items/:id/read", (req, res) => {
  const state = req.inbox.get()
  const { id } = req.params
  const version = req.body?.version
  requireValue(typeof version === "string" && version, "Provide the item version you read.")
  if (state.unreadItems?.[id] !== version) return res.json({ read: false })
  req.inbox.save(clearUnread(state, id), "Mark item read")
  res.json({ read: true, unreadCount: inboxes.unreadCount() })
})

api.post("/items/:id/unread", (req, res) => {
  const state = req.inbox.get()
  const { id } = getItem(state, req.params.id)
  req.inbox.save(markItemUnread(state, id), "Mark item unread")
  res.json({ id })
})

api.patch("/items/:id", (req, res) => {
  const state = req.inbox.get()
  const current = getItem(state, req.params.id)
  const moved = req.body?.folderId === undefined ? current : moveItem(state, current, req.body.folderId)
  const patched = patchItem(moved, req.body || {}, { queue: state.queue })
  const item = req.body?.taskStart === undefined ? patched : scheduleTask(patched, state.queue, req.body.taskStart, "you")
  const reason = item.closedBy === "dismissed" ? "Item was dismissed." : "Item was marked done."
  const queue = state.queue.map((action) => action.itemId === item.id && item.closedAt && ["approved", "ready", "scheduled"].includes(action.status)
    ? cancelAction(action, reason) : action)
  req.inbox.save({ ...state, items: state.items.map((entry) => entry.id === item.id ? item : entry), queue }, "Update digest item")
  res.json(item)
})

api.post("/items/:id/drafts/dismiss", (req, res) => {
  const state = req.inbox.get()
  const item = dismissDraft(getItem(state, req.params.id), state.queue, req.body ?? {})
  req.inbox.save({ ...state, items: state.items.map((entry) => entry.id === item.id ? item : entry) }, "Dismiss proposed draft")
  res.json(item)
})

api.post("/items/:id/tasks/dismiss", (req, res) => {
  const state = req.inbox.get()
  const next = dismissTask(state, getItem(state, req.params.id), req.body ?? {}, { note: req.body?.note })
  req.inbox.save(next, "Dismiss item task")
  res.json({ id: req.params.id })
})

api.post("/items/:id/tasks", (req, res) => {
  const state = req.inbox.get()
  const current = getItem(state, req.params.id)
  const item = addItemTask(current, state.queue, req.body ?? {})
  if (item !== current) req.inbox.save({ ...state, items: state.items.map((entry) => entry === current ? item : entry) }, "Add item task")
  res.status(item === current ? 200 : 201).json(item)
})

api.post("/scan/request", (req, res) => {
  requireValue(!agentsPaused(), "Resume agents before requesting a review.")
  if (demoMode) {
    const state = req.inbox.get()
    req.inbox.save({ ...state, scans: recordReview(state.scans, "finished", "Fictional inbox reviewed. Demo data stayed local.") }, "Run demo review")
  } else requestScan(req.inbox, req.inbox.get())
  res.json(status(req.inbox))
})

function claimInboxSource(inbox, target) {
  const state = inbox.get()
  const current = expireSourceClaim(state)
  const claim = claimSource(current, Date.now(), target)
  if (claim || current !== state) inbox.save(claim?.state ?? current, claim ? "Start browser source review" : "Expire source review claim")
  return claim?.work ? { inbox: inbox.info, ...claim.work } : null
}

function finishInboxSource(inbox, report) {
  requireValue(!agentsPaused(), "Resume agents before reporting a source review.")
  const next = finishSource(inbox.get(), report)
  inbox.save(next, "Record browser source review")
  queueMicrotask(startPendingChromeTask)
  return next.scans
}

async function runPairedSourceSync(inbox, request, connection, signal, target) {
  while (!signal.aborted && activeConnection({ provider: "chatgpt" })) {
    const current = inbox.get()
    const paired = chromeConnections.get(inbox.info.id, current.browserAccess?.profile)
    if (current.scans.requestedAt !== request || paired?.token !== connection.token || paired?.directory !== connection.directory) break
    const work = claimInboxSource(inbox, target)
    if (!work) break
    try {
      const report = await runChromeSourceReview(work, connection, signal)
      if (signal.aborted) break
      const items = report.success ? chromeReviewItems(report.items, work, inbox.get().items) : []
      finishInboxSource(inbox, { ...report, claimId: work.claimId, items })
    } catch (error) {
      if (signal.aborted) break
      finishInboxSource(inbox, { claimId: work.claimId, success: false, summary: error.status === 400 ? error.message
        : "The paired Chrome worker did not complete this source review. Retry when Chrome and ChatGPT are available." })
    }
  }
}

api.post("/scan/run-chrome", (req, res) => {
  requireValue(res.locals.coopLocal && !demoMode, "Use the local Coop CLI to start a paired Chrome review.")
  const inbox = req.inbox
  const state = inbox.get()
  const { source, immediate } = req.body ?? {}
  requireValue(immediate === undefined || (immediate === true && source === undefined), "Choose a full review or a single source.")
  const scheduled = source === undefined && !immediate
  if (scheduled && (agentsPaused() || reviewWaitingForWindow(state) ||
    (!state.scans.requestedAt && !scheduledReviewDue(state, inbox.createdAt || startedAt)))) {
    return res.json({ requestedAt: null })
  }
  requireValue(activeConnection({ provider: "chatgpt" }), "Resume agents and verify ChatGPT before starting a paired Chrome review.")
  const connection = chromeConnections.get(inbox.info.id, state.browserAccess?.profile)
  requireValue(connection, "Pair the inbox’s Chrome profile in Settings → Sources before starting a review.")
  requireValue(Object.entries(state.sourceCoverage ?? {}).some(([source, entry]) => reviewSources.includes(source) && entry.enabled),
    "Enable at least one source in Settings before starting a review.")
  requireValue(!chromeRun && !inboxes.list().some(({ id }) => {
    const current = inboxes.get(id).get()
    return sourceReviewActive(current) || browserTaskActive(current)
  }), "The browser worker already has work in progress.")
  if (source !== undefined) {
    requireValue(reviewSources.includes(source) && state.sourceCoverage?.[source]?.enabled, "Choose an enabled source.")
    requireValue(!state.scans.requestedAt || !state.scans.requestedSource || state.scans.requestedSource === source,
      "The pending review is for a different source.")
    const receipt = state.sourceReview?.sources?.[source]
    requireValue(!state.scans.requestedAt || receipt?.request !== state.scans.requestedAt || receipt.error,
      "This source has already synced for the pending review.")
  }
  const cleaned = expireSourceClaim(state)
  const prepared = retryFailedSources(cleaned, source)
  if (prepared !== state) inbox.save(prepared, "Requeue failed Chrome source reviews")
  const requested = requestScan(inbox, prepared, scheduled ? "scheduled" : "requested", source)
  const controller = new AbortController()
  chromeRun = controller
  const request = requested.scans.requestedAt
  void runPairedSourceSync(inbox, request, connection, controller.signal, source)
    .catch(() => console.error("Could not record the paired Chrome source review."))
    .finally(() => { chromeRun = undefined; startPendingChromeTask() })
  res.status(202).json({ requestedAt: request })
})

function startPendingChromeTask() {
  if (demoMode || chromeRun || !activeConnection({ provider: "chatgpt" })) return
  try {
    const open = inboxes.list().map(({ id }) => {
      const inbox = inboxes.get(id)
      return { id, inbox, state: inbox.get() }
    })
    if (open.some(({ state }) => sourceReviewActive(state) || browserTaskActive(state))) return
    const pending = open.map((entry) => ({ ...entry, action: pendingBrowserTask(entry.state),
      connection: chromeConnections.get(entry.id, entry.state.browserAccess?.profile) }))
      .filter(({ action, connection }) => action && connection)
      .sort((a, b) => (a.action.delegation.assignedAt ?? a.action.date).localeCompare(b.action.delegation.assignedAt ?? b.action.date))[0]
    if (!pending) return
    const { inbox, state, action, connection } = pending
    const claim = claimBrowserTask(state, action)
    const item = getItem(state, action.itemId)
    const work = { ...claim.work, itemTitle: item.title,
      ...(claim.work.kind === "investigation" && { source: item.source, sourceUrl: item.url || item.messages?.findLast((entry) => entry.url)?.url }) }
    inbox.save(claim.state, "Start assigned Chrome investigation")
    const controller = new AbortController()
    chromeRun = controller
    const recordResult = ({ result, findings, retryable }) => {
      const current = inbox.get()
      if (!current.queue.some((entry) => entry.id === work.actionId && entry.claimId === work.claimId)) return
      const next = finishBrowserTask(current, { actionId: work.actionId, claimId: work.claimId, result, findings }, Date.now(), retryable)
      inbox.save(next, "Record assigned Chrome investigation")
    }
    void runChromeInvestigation(work, connection, controller.signal)
      .catch(() => ({ result: "Coop couldn’t verify this investigation in Chrome. Check the paired profile in Settings → Sources and try again.", retryable: true }))
      .then(recordResult)
      .catch(() => console.error("Could not record the assigned Chrome investigation."))
      .finally(() => { chromeRun = undefined; startPendingChromeTask() })
  } catch {
    console.error("Could not start the assigned Chrome investigation.")
  }
}

function handleReviewWorker(request) {
  const command = request?.command
  if (command === "claim-scan" || command === "claim-browser") {
    if (agentsPaused() || chromeRun) return null
    const all = inboxes.list().map(({ id }) => inboxes.get(id))
    if (all.some((inbox) => sourceReviewActive(inbox.get()) || browserTaskActive(inbox.get()))) return null
    const pending = all
      .filter((inbox) => inbox.get().scans.requestedAt)
      .sort((a, b) => a.get().scans.requestedAt.localeCompare(b.get().scans.requestedAt))
    for (const inbox of pending) {
      const claim = claimInboxSource(inbox)
      if (claim) return { ...claim, kind: "source" }
    }
    return null
  }
  requireValue((command === "finish-scan" || command === "finish-browser") && typeof request.inboxId === "string", "Choose an inbox for the browser report.")
  const inbox = inboxes.get(request.inboxId)
  requireValue(inbox, "Unknown inbox.")
  if (command === "finish-browser") {
    requireValue(!agentsPaused(), "Resume agents before reporting a Chrome investigation.")
    const next = finishBrowserTask(inbox.get(), request.report)
    inbox.save(next, "Record Chrome investigation result")
    queueMicrotask(startPendingChromeTask)
    return { recorded: true }
  }
  return finishInboxSource(inbox, request.report)
}

api.post("/scan/claim", (req, res) => {
  requireValue(res.locals.coopLocal && !demoMode, "Use the local Coop CLI to claim a source review.")
  const chromeBusy = chromeRun || inboxes.list().some(({ id }) => browserTaskActive(inboxes.get(id).get()))
  res.json(agentsPaused() || chromeBusy ? null : claimInboxSource(req.inbox))
})

api.post("/scan/finish", (req, res) => {
  requireValue(!demoMode, "Use a regular instance to report a scan.")
  const state = req.inbox.get()
  if (req.body?.claimId != null) {
    requireValue(res.locals.coopLocal && !agentsPaused(), "Use the local Coop CLI with agents running to report this source review.")
    return res.json(finishInboxSource(req.inbox, req.body))
  }
  requireValue(!sourceReviewActive(state), "Report the active browser source review with its claim ID.")
  const summary = text(req.body?.summary, 3000, "Scan summary")
  const success = req.body?.success !== false
  const scans = recordReview(state.scans, success ? "finished" : "failed", summary)
  req.inbox.save({ ...state, scans }, "Record scan outcome")
  res.json(scans)
})

api.patch("/settings", (req, res) => {
  const state = req.inbox.get()
  const { days, minutes, scheduleEnabled, scheduleWindows } = req.body || {}
  requireValue(Number.isInteger(days) && days >= 1 && days <= 365, "Lookback must be 1–365 days.")
  requireValue(Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440, "Schedule must be 0–1440 minutes.")
  requireValue(scheduleEnabled == null || (typeof scheduleEnabled === "boolean" && (!scheduleEnabled || minutes > 0)), "Choose a frequency for scheduled reviews.")
  const settings = { ...state.settings, days, minutes, scheduleEnabled: scheduleEnabled ?? minutes > 0 }
  if (scheduleWindows !== undefined) {
    requireValue(Array.isArray(scheduleWindows) && scheduleWindows.length === reviewDays.length && scheduleWindows.every(validReviewWindow),
      "Choose a start and end on the half-hour for each day.")
    settings.scheduleWindows = scheduleWindows.map(({ enabled, start, end }) => ({ enabled, start, end }))
  }
  req.inbox.save({ ...state, settings }, "Update review schedule")
  res.json(settings)
})

api.patch("/settings/sources", (req, res) => {
  const { sourceCoverage: input, browserAccess } = req.body ?? {}
  requireValue(input && typeof input === "object" && !Array.isArray(input), "Choose which sources to cover.")
  const sourceCoverage = Object.fromEntries(Object.entries(input).map(([source, entry]) => {
    requireValue(reviewSources.includes(source) && typeof entry?.enabled === "boolean", "Choose a supported source.")
    return [source, { enabled: entry.enabled, advice: text(entry.advice, 4000, "Source advice", true) }]
  }))
  const state = req.inbox.get()
  const browser = browserAccess === undefined ? state.browserAccess : {
    profile: text(browserAccess?.profile, 120, "Chrome profile", true),
    guidance: text(browserAccess?.guidance, 4000, "Chrome guidance", true),
  }
  req.inbox.save({ ...state, sourceCoverage, browserAccess: browser }, "Save source coverage")
  res.json(sourceCoverage)
})

api.post("/settings/chrome-connection", async (req, res) => {
  requireValue(res.locals.coopSecure && !demoMode, "Pair Chrome from local Coop or its HTTPS Tailnet address.")
  const savedProfile = req.inbox.get().browserAccess?.profile
  const profile = text(req.body?.profile, 120, "Chrome profile")
  requireValue(!chromeRun && !inboxes.list().some(({ id }) => {
    const state = inboxes.get(id).get()
    return sourceReviewActive(state) || browserTaskActive(state)
  }), "Wait for the current Chrome work to finish, then pair this profile.")
  const connection = chromePairing(profile, req.body.token)
  const controller = new AbortController()
  chromeRun = controller
  try {
    requireValue(await verifyChromeConnection(connection, controller.signal), "Coop couldn’t connect. Check that the token is from the selected Chrome profile and try again.")
    const state = req.inbox.get()
    requireValue(state.browserAccess?.profile === savedProfile, "The inbox’s Chrome profile changed. Pair the current profile.")
    if (profile !== savedProfile) {
      req.inbox.save({ ...state, browserAccess: { profile, guidance: state.browserAccess?.guidance ?? "" } }, "Set Chrome profile during Playwright pairing")
    }
    chromeConnections.pair(req.inbox.info.id, connection)
  } finally {
    chromeRun = undefined
    startPendingChromeTask()
  }
  res.json({ paired: true })
})

api.delete("/settings/chrome-connection", (req, res) => {
  requireValue(res.locals.coopSecure && !demoMode, "Disconnect Chrome from local Coop or its HTTPS Tailnet address.")
  chromeConnections.unpair(req.inbox.info.id)
  res.json({ paired: false })
})

function proposedAction(state, input) {
  const item = { ...getItem(state, input?.itemId) }
  const action = makeAction(item, input)
  const pending = pendingRecommendations(item, state.queue).find((entry) => entry.id === actionRecommendationId(action))
  requireValue(pending && pending.retryActionId === input.retryActionId, "Review the latest proposal or failed attempt before acting on it.")
  return { item, action, pending }
}

function runDelegatedWork(inbox, actionId, run) {
  if (delegatedRuns.has(actionId)) return
  const controller = new AbortController()
  delegatedRuns.set(actionId, controller)
  const update = (change, findings) => {
    const state = inbox.get()
    const current = state.queue.find((entry) => entry.id === actionId && entry.status === "claimed")
    if (!current) return
    const action = change(current)
    const queue = state.queue.map((entry) => entry === current ? action : entry)
    const items = findings?.length
      ? state.items.map((item) => item.id === action.itemId ? addRunFindings(item, findings, action.finishedAt) : item)
      : state.items
    inbox.save({ ...state, items, queue }, "Update coop delegation")
  }
  void run(controller.signal, update).catch((error) => console.error("Could not record coop delegation:", error.message))
    .finally(() => delegatedRuns.delete(actionId))
}

async function readDelegationSource(inbox, work, signal) {
  signal.throwIfAborted()
  const state = inbox.get()
  const blocked = (result) => ({ result, retryable: true })
  if (state.sourceCoverage && !state.sourceCoverage[work.source]?.enabled) return blocked("Enable the original source in this inbox’s Settings → Sources.")
  const connection = chromeConnections.get(inbox.info.id, state.browserAccess?.profile)
  if (!connection) return blocked("Pair this inbox’s Chrome profile in Settings → Sources, or add the relevant source text to the task.")
  if (chromeRun || inboxes.list().some(({ id }) => {
    const current = inboxes.get(id).get()
    return sourceReviewActive(current) || browserTaskActive(current)
  })) return blocked("The paired Chrome profile is busy with another review. Try again when it finishes.")
  const controller = new AbortController()
  chromeRun = controller
  try {
    return await runChromeInvestigation({ ...work, kind: "delegation-source", browserAccess: state.browserAccess,
      advice: state.sourceCoverage?.[work.source]?.advice }, connection, AbortSignal.any([controller.signal, signal]))
  } catch {
    return blocked("The paired Chrome profile couldn’t read the linked original record. Check the account or add the relevant source text to the task.")
  } finally {
    chromeRun = undefined
    startPendingChromeTask()
  }
}

function startDelegation(inbox, action, provider) {
  const snapshot = inbox.get()
  const item = snapshot.items.find(({ id }) => id === action.itemId)
  const folder = folderPaths(snapshot.folders).find(({ id }) => id === item?.folderId)
  const replyId = action.delegation.replyId
  const request = replyId && (item?.replies?.find(({ id }) => id === replyId) ?? snapshot.inboxMessages?.find(({ id }) => id === replyId))
  const context = { itemTitle: item?.title, folder: folder?.path, request: request?.body, approvedProposal: action.delegation.approvedProposal,
    browserAvailable: Boolean(snapshot.browserAccess?.profile) }
  runDelegatedWork(inbox, action.id, async (signal, update) => {
    await delegateAction({ action, context, source: delegationSource(item, request?.body, action.body, snapshot.sourceCoverage),
      readSource: (work, signal) => readDelegationSource(inbox, work, signal), provider, projects: localProjects(), tailnetRelease,
      attachmentDirectory: store.folder,
      automaticTailnetRelease: () => store.get().automaticTailnetRelease === true,
      codexReady: () => Boolean(activeConnection({ provider: "chatgpt" })), signal, update, demo: demoMode })
    if (pendingBrowserTask(inbox.get())) startPendingChromeTask()
  })
}

for (const { id } of inboxes.list()) {
  const inbox = inboxes.get(id)
  const state = inbox.get()
  if (state.queue.some((action) => action.delegation && action.delegation.route !== "browser" && action.status === "claimed")) {
    const queue = state.queue.map((action) => {
      if (!action.delegation || action.delegation.route === "browser" || action.status !== "claimed") return action
      const release = action.delegation.release
      if (release?.deploying) return { ...action, status: "needs-review", delegation: { ...action.delegation,
        release: { ...release, deploying: false, error: "Coop restarted before verifying this deployment. Deploy again to check the staged build." } } }
      return { ...action, status: "needs-review", result: release?.status === "awaiting-deploy"
        ? "Awaiting deploy. Coop restarted before verifying the release. Retry to check the staged build."
        : "Coop restarted before it could record the final result. Check the linked thread if one was opened.",
        finishedAt: now(), delegation: { ...action.delegation, retryable: !release && !action.delegation.threadId && !action.delegation.turnId } }
    })
    inbox.save({ ...state, queue }, "Recover interrupted delegations")
  }
}

api.post("/queue", (req, res) => {
  const state = req.inbox.get()
  const { item, action, pending } = proposedAction(state, req.body)
  requireValue(!requiresHuman(pending), "This task needs a human. Mark it done when it’s finished.")
  requireValue(!isUpcomingTask(pending), "This task is still upcoming. Change its start date first.")
  const shouldDelegate = !demoMode && action.kind === "task" && activeConnection(state.orchestrator)
  if (shouldDelegate) Object.assign(action, { status: "claimed", delegation: { events: [], approvedProposal: true } })
  const label = action.schedule ? "Follow-up scheduled" : action.kind === "reply" ? "Reply approved and queued" : "Agent task approved and queued"
  event(item, label + (action.title ? ": " + action.title : ""))
  req.inbox.save({ ...state, queue: [...state.queue, action], items: state.items.map((entry) => entry.id === item.id ? item : entry) }, action.schedule ? "Schedule follow-up" : "Approve action")
  if (shouldDelegate) startDelegation(req.inbox, action, state.orchestrator.provider)
  res.status(201).json(action)
})

function recordManualCompletion(inbox, state, item, action) {
  const finished = finishManually(action)
  const queue = action.assignedTo === "user" ? [...state.queue, finished] : state.queue.map((entry) => entry.id === action.id ? finished : entry)
  event(item, "Action done manually" + (action.title ? ": " + action.title : ""))
  inbox.save({ ...state, queue, items: state.items.map((entry) => entry.id === item.id ? item : entry) }, "Record manual completion")
  return finished
}

api.post("/queue/manual", (req, res) => {
  const state = req.inbox.get()
  const { item, action } = proposedAction(state, req.body)
  res.status(201).json(recordManualCompletion(req.inbox, state, item, { ...action, assignedTo: "user" }))
})

api.post("/queue/:id/assign", (req, res) => {
  requireValue(!agentsPaused(), "Resume agents before assigning work.")
  const state = req.inbox.get()
  requireValue(activeConnection(state.orchestrator), "Set up the coordinator in this inbox’s settings to assign work.")
  const waiting = state.queue.find((entry) => entry.id === req.params.id)
  requireValue(waiting, "Unknown action.")
  const action = claimQueuedTask(getItem(state, waiting.itemId), state.queue, waiting.id)
  const queue = state.queue.map((entry) => entry === waiting ? action : entry)
  req.inbox.save({ ...state, queue }, "Assign queued task to Coop")
  startDelegation(req.inbox, action, state.orchestrator.provider)
  res.json(action)
})

api.post("/queue/:id/manual", (req, res) => {
  const state = req.inbox.get()
  const action = state.queue.find((entry) => entry.id === req.params.id)
  requireValue(action, "Unknown action.")
  if (action.completedBy === "user") return res.json(action)
  const item = { ...getItem(state, action.itemId) }
  res.json(recordManualCompletion(req.inbox, state, item, action))
})

api.post("/queue/:id/review", (req, res) => {
  const state = req.inbox.get()
  const action = state.queue.find((entry) => entry.id === req.params.id)
  requireValue(action, "Unknown action.")
  const next = resolveDelegationReview(state, getItem(state, action.itemId), action.id, req.body?.status)
  if (next !== state) req.inbox.save(next, "Close delegated run review")
  res.json(next.queue.find((entry) => entry.id === action.id).delegation.review)
})

api.post("/queue/:id/deploy", (req, res) => {
  const inbox = req.inbox
  const state = inbox.get()
  const action = state.queue.find(({ id }) => id === req.params.id)
  const release = action?.delegation?.release
  requireValue(!agentsPaused(), "Resume agents before deploying.")
  requireValue(needsDeployment(action) && !release.deploying && !release.rebuildRequired && release.status === "awaiting-deploy" && tailnetRelease && release.url === tailnetRelease.tailnet &&
    !delegatedRuns.has(action.id) && !getItem(state, action.itemId).closedAt, "This deployment is not available.")
  const deploying = { ...action, status: "claimed", delegation: { ...action.delegation, release: { ...release, deploying: true, error: null } } }
  inbox.save({ ...state, queue: state.queue.map((entry) => entry === action ? deploying : entry) }, "Start Coop Tailnet deployment")
  runDelegatedWork(inbox, action.id, (signal, update) => activateStagedRelease({ actionId: action.id, release, tailnetRelease, signal, update, followUp: true }))
  res.status(202).json({ id: action.id })
})

api.patch("/queue/:id/deploy", (req, res) => {
  const state = req.inbox.get()
  const action = state.queue.find(({ id }) => id === req.params.id)
  requireValue(action, "Unknown action.")
  const next = resolveDeployment(state, getItem(state, action.itemId), action.id, req.body?.status)
  if (next !== state) req.inbox.save(next, "Close Coop deployment task")
  res.json(next.queue.find(({ id }) => id === action.id).delegation.release.resolution)
})

api.patch("/queue/:id/outcome", (req, res) => {
  const state = req.inbox.get()
  const action = state.queue.find((entry) => entry.id === req.params.id)
  requireValue(action?.kind === "task" && action.status === "done" && action.completedBy === "user", "Choose a completed task.")
  const outcomeLabel = text(req.body?.label, 120, "Outcome label")
  const updated = { ...action, outcomeLabel }
  if (action.outcomeLabel !== outcomeLabel) req.inbox.save({ ...state, queue: state.queue.map((entry) => entry === action ? updated : entry) }, "Update task outcome label")
  res.json(updated)
})

api.post("/queue/run", (req, res) => {
  requireValue(!agentsPaused(), "Resume agents before running the queue.")
  const state = req.inbox.get()
  const itemId = req.body?.itemId
  if (itemId != null) getItem(state, itemId)
  const items = state.items.map((item) => ({ ...item }))
  const queue = state.queue.map((action) => {
    if (action.status !== "approved" || requiresHuman(action) || (itemId != null && action.itemId !== itemId)) return action
    const item = items.find((entry) => entry.id === action.itemId)
    if (!demoMode) {
      event(item, "Approved action released to agents")
      return { ...action, status: "ready" }
    }
    const result = action.kind === "reply" ? "Demo reply recorded. No message was sent." : "Demo task completed. Check the original record to confirm the next step."
    item.result = result
    event(item, result + (action.title ? " " + action.title : ""))
    return { ...action, status: "done", finishedAt: now(), result }
  })
  req.inbox.save({ ...state, queue, items }, "Release approved queue")
  res.json(status(req.inbox))
})

function claimAction(req, res, kinds) {
  requireValue(!demoMode, "Use a regular instance to claim work.")
  if (agentsPaused()) return res.json(null)
  const state = req.inbox.get()
  const action = state.queue.find((entry) => entry.delegation?.route !== "browser" &&
    (!kinds || kinds.includes(entry.kind)) && !requiresHuman(entry) && actionIsReady(entry))
  if (!action) return res.json(null)
  const item = { ...getItem(state, action.itemId) }
  const claimed = { ...action, status: "claimed", claimedAt: now(), ...(action.schedule ? { claimId: randomUUID() } : {}) }
  event(item, (action.schedule ? "Scheduled check claimed by agent" : "Approved action claimed by agent") + (action.title ? ": " + action.title : ""))
  req.inbox.save({ ...state, queue: state.queue.map((entry) => entry.id === action.id ? claimed : entry), items: state.items.map((entry) => entry.id === item.id ? item : entry) }, "Claim queued action")
  res.json({ action: claimed, item, browserAccess: state.browserAccess ?? null })
}

api.post("/queue/claim", (req, res) => claimAction(req, res))
api.post("/queue/claim-check", (req, res) => claimAction(req, res, ["task", "follow-up"]))

api.post("/queue/:id/result", (req, res) => {
  const state = req.inbox.get()
  const action = state.queue.find((entry) => entry.id === req.params.id)
  requireValue(action?.status === "claimed" && (!action.delegation || action.delegation.route === "queue"), "Claim the action before recording a result.")
  requireValue(!action.schedule || req.body?.claimId === action.claimId, "Report the result for the current scheduled check.")
  const outcome = req.body?.status
  requireValue(["done", "needs-review", "skipped"].includes(outcome), "Unknown action outcome.")
  const result = text(req.body?.result, 12_000, "Action result")
  let item = { ...getItem(state, action.itemId), result }
  const finished = finishAction(action, item, outcome, result)
  item = addActionNextSteps(item, action, req.body?.nextSteps, finished.finishedAt)
  if (outcome === "done") item = addRunFindings(item, req.body?.findings, finished.finishedAt)
  const queue = state.queue.map((entry) => entry.id === action.id ? finished : entry)
  if (req.body?.closesItem === true && outcome === "done" && action.kind === "task" && !item.closedAt && isCurrentAction(item, action) &&
    !pendingRecommendations(item, queue).length && !queue.some((entry) => entry.itemId === item.id && isActiveAction(entry))) {
    item.closedAt = now()
    item.closedBy = "agent"
    item.closureSourceDate = item.messages.at(-1)?.date || item.closedAt
  }
  const label = outcome === "done" ? (action.schedule ? "Agent completed scheduled check" : "Agent completed approved action") : outcome === "skipped" ? "Agent skipped the action" : "Agent returned action for review"
  event(item, label + (action.title ? ": " + action.title : ""))
  req.inbox.save({ ...state, queue, items: state.items.map((entry) => entry.id === item.id ? item : entry) }, "Record approved action outcome")
  res.json(finished)
})

api.post("/queue/:id/cancel", (req, res) => {
  const state = req.inbox.get()
  const action = state.queue.find((entry) => entry.id === req.params.id)
  requireValue(action && ["approved", "ready", "scheduled"].includes(action.status), "Only unclaimed actions can be cancelled.")
  req.inbox.save({ ...state, queue: state.queue.map((entry) => entry.id === action.id ? cancelAction(action, "Cancelled by you.") : entry) }, "Cancel queued action")
  res.json(status(req.inbox))
})

app.use("/api", (_, res) => res.status(404).json({ error: "Unknown Coop endpoint." }))
if (dev) {
  const { createServer: createViteServer } = await import("vite")
  const vite = await createViteServer({ root, server: { middlewareMode: true, hmr: { server }, allowedHosts: [...tailnetHosts] } })
  app.use(vite.middlewares)
} else {
  const dist = join(root, "dist")
  app.use(express.static(dist, { dotfiles: "deny" }))
  app.get(["/", inboxRoute], (_, res) => res.sendFile("index.html", { root: dist }))
}

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error)
  if (!error.status) console.error(error.message)
  res.status(error.status || 500).json({ error: error.status ? error.message : "Coop could not save the update. Check the server log." })
})

const startedAt = now()
const browserWorkerFile = store.folder + ".review-worker.json"
function tick() {
  for (const { id } of inboxes.list()) {
    try {
      const inbox = inboxes.get(id)
      const previous = inbox.get()
      const escalations = expireSchedules(previous)
      const state = expireBrowserTasks(expireSourceClaim(escalations, Date.now(), agentsPaused()), agentsPaused())
      if (state !== previous) inbox.save(state, state !== escalations ? "Expire browser claims" : "Advance scheduled follow-ups")
      if (demoMode || agentsPaused()) continue
      if (scheduledReviewDue(state, inbox.createdAt || startedAt)) requestScan(inbox, state, "scheduled")
    } catch (error) {
      console.error(error.message)
    }
  }
  if (!demoMode) {
    startPendingChromeTask()
    try { pollReviewBridge(browserWorkerFile, handleReviewWorker) }
    catch (error) { console.error("Review worker: " + error.message) }
  }
}
tick()
const interval = setInterval(tick, 15_000)
server.listen(port, "127.0.0.1")
server.on("listening", () => console.log("coop at http://127.0.0.1:" + port + (demoMode ? " (demo)" : "")))
server.on("error", (error) => { console.error(error.message); process.exitCode = 1; clearInterval(interval); store.close() })
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  clearInterval(interval)
  chromeRun?.abort()
  store.close()
  process.exit(0)
})
