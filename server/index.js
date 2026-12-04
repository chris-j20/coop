import express from "express"
import { randomUUID, timingSafeEqual } from "node:crypto"
import { mkdtempSync } from "node:fs"
import { createServer } from "node:http"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { openStore } from "./store.js"
import { openInboxes } from "./inboxes.js"
import { actionIsReady, addActionNextSteps, addContextReply, addManual, cancelAction, dismissProcessed, enrichManual, enrichmentWork, event, expireSchedules, finishAction, finishManually, ingest, makeAction, now, patchItem, requireValue, text } from "./digest.js"
import { demo } from "./demo.js"
import { actionRecommendationId, isActiveAction, isCurrentAction, pendingContextReply, pendingRecommendations } from "../shared/item-actions.js"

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
app.disable("x-powered-by")

const localHosts = new Set(["localhost:" + port, "127.0.0.1:" + port])
const tailnetHosts = new Set((process.env.COOP_ALLOWED_HOSTS || "").toLowerCase().split(",").map((host) => host.trim()).filter(Boolean))
const tailnetUser = process.env.COOP_TAILSCALE_USER?.trim().toLowerCase()
const password = process.env.COOP_ACCESS_TOKEN || ""
const isMutation = (method) => !["GET", "HEAD", "OPTIONS"].includes(method)

app.use((req, res, next) => {
  const directHost = req.get("host")?.toLowerCase()
  const forwardedHost = req.get("x-forwarded-host")?.toLowerCase()
  const host = forwardedHost || directHost
  const local = !forwardedHost && localHosts.has(directHost)
  if (!local) {
    if (!tailnetHosts.has(host)) return res.status(403).json({ error: "Host is not allowed." })
    // Serve replaces these headers, and the backend only listens on loopback.
    const signedIn = tailnetUser && forwardedHost && req.get("x-forwarded-proto") === "https" &&
      req.get("tailscale-user-login")?.toLowerCase() === tailnetUser
    if (!signedIn) {
      if (!password) return res.status(403).json({ error: "Open coop using your authorized Tailscale account." })
      const expected = Buffer.from("Basic " + Buffer.from("coop:" + password).toString("base64"))
      const actual = Buffer.from(req.get("authorization") || "")
      if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) {
        res.set("WWW-Authenticate", 'Basic realm="coop", charset="UTF-8"')
        return res.status(401).send("Sign in to coop.")
      }
    }
  }
  if (isMutation(req.method)) {
    const origin = req.get("origin")
    const expectedOrigin = (local ? "http://" : "https://") + host
    if ((origin && origin !== expectedOrigin) || req.get("sec-fetch-site") === "cross-site" || req.get("x-coop-client") !== "1") {
      return res.status(403).json({ error: "Use the same-origin coop app or local CLI." })
    }
  }
  res.set({ "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" })
  if (!dev) res.set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
  next()
})
app.use("/api", (req, res, next) => { res.set("Cache-Control", "no-store"); next() })
app.use("/api", express.json({ limit: "8mb" }), api)

api.get("/inboxes", (_, res) => res.json({ inboxes: inboxes.list() }))
api.post("/inboxes", (req, res) => res.status(201).json(inboxes.create(req.body?.name)))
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
  return { ...inbox.get(), demo: demoMode, inbox: inbox.info }
}

function requestScan(inbox, state) {
  const scans = { ...state.scans, requestedAt: state.scans.requestedAt || now() }
  return inbox.save({ ...state, scans }, "Request digest review")
}

api.get("/state", (req, res) => res.json(status(req.inbox)))
api.get("/work", (req, res) => {
  const state = req.inbox.get()
  res.json({
    inbox: req.inbox.info,
    scan: { ...state.scans, lookbackDays: state.settings.days },
    outstanding: state.items.filter((item) => !item.closedAt && !pendingContextReply(item) && ["Must act", "Can contribute"].includes(item.overrides.disposition || item.disposition)),
    contextReviews: state.items.filter(pendingContextReply),
    guidance: state.guidance || [],
    enrichment: enrichmentWork(state),
    ready: state.queue.filter((action) => actionIsReady(action)).length,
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

api.post("/items/:id/replies", (req, res) => {
  const state = req.inbox.get()
  const next = addContextReply(state, getItem(state, req.params.id), req.body || {})
  if (next !== state) {
    if (!demoMode) next.scans = { ...state.scans, requestedAt: state.scans.requestedAt || now() }
    req.inbox.save(next, "Record private item reply")
  }
  res.status(201).json({ id: req.params.id })
})

api.patch("/items/:id", (req, res) => {
  const state = req.inbox.get()
  const item = patchItem(getItem(state, req.params.id), req.body || {})
  const reason = item.closedBy === "dismissed" ? "Item was dismissed." : "Item was marked done."
  const queue = state.queue.map((action) => action.itemId === item.id && item.closedAt && ["approved", "ready", "scheduled"].includes(action.status)
    ? cancelAction(action, reason) : action)
  req.inbox.save({ ...state, items: state.items.map((entry) => entry.id === item.id ? item : entry), queue }, "Update digest item")
  res.json(item)
})

api.post("/scan/request", (req, res) => {
  if (demoMode) {
    const state = req.inbox.get()
    req.inbox.save({ ...state, scans: { ...state.scans, requestedAt: null, finishedAt: now(), summary: "Fictional inbox reviewed. Demo data stayed local." } }, "Run demo review")
  } else requestScan(req.inbox, req.inbox.get())
  res.json(status(req.inbox))
})

api.post("/scan/finish", (req, res) => {
  requireValue(!demoMode, "Use a regular instance to report a scan.")
  const state = req.inbox.get()
  const summary = text(req.body?.summary, 3000, "Scan summary")
  const success = req.body?.success !== false
  const scans = { ...state.scans, requestedAt: null, finishedAt: now(), summary, success }
  if (success) scans.lastSuccess = scans.finishedAt
  req.inbox.save({ ...state, scans }, "Record scan outcome")
  res.json(scans)
})

api.patch("/settings", (req, res) => {
  const state = req.inbox.get()
  const { days, minutes } = req.body || {}
  requireValue(Number.isInteger(days) && days >= 1 && days <= 365, "Lookback must be 1–365 days.")
  requireValue(Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440, "Schedule must be 0–1440 minutes.")
  req.inbox.save({ ...state, settings: { days, minutes } }, "Update review schedule")
  res.json({ days, minutes })
})

function proposedAction(state, input) {
  const item = { ...getItem(state, input?.itemId) }
  const action = makeAction(item, input)
  const pending = pendingRecommendations(item, state.queue).find((entry) => entry.id === actionRecommendationId(action))
  requireValue(pending && pending.retryActionId === input.retryActionId, "Review the latest proposal or failed attempt before acting on it.")
  return { item, action }
}

api.post("/queue", (req, res) => {
  const state = req.inbox.get()
  const { item, action } = proposedAction(state, req.body)
  const label = action.schedule ? "Follow-up scheduled" : action.kind === "reply" ? "Reply approved and queued" : "Agent task approved and queued"
  event(item, label + (action.title ? ": " + action.title : ""))
  req.inbox.save({ ...state, queue: [...state.queue, action], items: state.items.map((entry) => entry.id === item.id ? item : entry) }, action.schedule ? "Schedule follow-up" : "Approve action")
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

api.post("/queue/:id/manual", (req, res) => {
  const state = req.inbox.get()
  const action = state.queue.find((entry) => entry.id === req.params.id)
  requireValue(action, "Unknown action.")
  if (action.completedBy === "user") return res.json(action)
  const item = { ...getItem(state, action.itemId) }
  res.json(recordManualCompletion(req.inbox, state, item, action))
})

api.post("/queue/run", (req, res) => {
  const state = req.inbox.get()
  const items = state.items.map((item) => ({ ...item }))
  const queue = state.queue.map((action) => {
    if (action.status !== "approved") return action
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
  const state = req.inbox.get()
  const action = state.queue.find((entry) => (!kinds || kinds.includes(entry.kind)) && actionIsReady(entry))
  if (!action) return res.json(null)
  const item = { ...getItem(state, action.itemId) }
  const claimed = { ...action, status: "claimed", claimedAt: now(), ...(action.schedule ? { claimId: randomUUID() } : {}) }
  event(item, (action.schedule ? "Scheduled check claimed by agent" : "Approved action claimed by agent") + (action.title ? ": " + action.title : ""))
  req.inbox.save({ ...state, queue: state.queue.map((entry) => entry.id === action.id ? claimed : entry), items: state.items.map((entry) => entry.id === item.id ? item : entry) }, "Claim queued action")
  res.json({ action: claimed, item })
}

api.post("/queue/claim", (req, res) => claimAction(req, res))
api.post("/queue/claim-check", (req, res) => claimAction(req, res, ["task", "follow-up"]))

api.post("/queue/:id/result", (req, res) => {
  const state = req.inbox.get()
  const action = state.queue.find((entry) => entry.id === req.params.id)
  requireValue(action?.status === "claimed", "Claim the action before recording a result.")
  requireValue(!action.schedule || req.body?.claimId === action.claimId, "Report the result for the current scheduled check.")
  const outcome = req.body?.status
  requireValue(["done", "needs-review", "skipped"].includes(outcome), "Unknown action outcome.")
  const result = text(req.body?.result, 12_000, "Action result")
  let item = { ...getItem(state, action.itemId), result }
  const finished = finishAction(action, item, outcome, result)
  item = addActionNextSteps(item, action, req.body?.nextSteps, finished.finishedAt)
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

app.use("/api", (_, res) => res.status(404).json({ error: "Unknown coop endpoint." }))
if (dev) {
  const { createServer: createViteServer } = await import("vite")
  const vite = await createViteServer({ root, server: { middlewareMode: true, hmr: { server }, allowedHosts: [...tailnetHosts] } })
  app.use(vite.middlewares)
} else {
  app.use(express.static(join(root, "dist"), { dotfiles: "deny" }))
  app.get("/", (_, res) => res.sendFile(join(root, "dist", "index.html")))
}

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error)
  if (!error.status) console.error(error.message)
  res.status(error.status || 500).json({ error: error.status ? error.message : "coop could not save the update. Check the server log." })
})

const startedAt = now()
function tick() {
  for (const { id } of inboxes.list()) {
    try {
      const inbox = inboxes.get(id)
      const previous = inbox.get()
      const state = expireSchedules(previous)
      if (state !== previous) inbox.save(state, "Advance scheduled follow-ups")
      if (demoMode || !state.settings.minutes || state.scans.requestedAt) continue
      const last = Date.parse(state.scans.finishedAt || inbox.createdAt || startedAt)
      if (Date.now() - last >= state.settings.minutes * 60_000) requestScan(inbox, state)
    } catch (error) {
      console.error(error.message)
    }
  }
}
tick()
const interval = setInterval(tick, 15_000)
server.listen(port, "127.0.0.1")
server.on("listening", () => console.log("coop at http://127.0.0.1:" + port + (demoMode ? " (demo)" : "")))
server.on("error", (error) => { console.error(error.message); process.exitCode = 1; clearInterval(interval); store.close() })
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  clearInterval(interval)
  store.close()
  process.exit(0)
})
