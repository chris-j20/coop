import { readFileSync } from "node:fs"
import { callReviewBridge } from "./review-bridge.js"

const [command, id] = process.argv.slice(2)
const browserClaims = ["claim-scan", "claim-browser"]
const browserReports = ["finish-scan", "finish-browser"]
if (process.env.COOP_REVIEW_BRIDGE && (browserClaims.includes(command) || browserReports.includes(command))) {
  const result = await callReviewBridge(process.env.COOP_REVIEW_BRIDGE, browserClaims.includes(command) ? { command } : {
    command, inboxId: process.env.COOP_INBOX, report: JSON.parse(readFileSync(0, "utf8")),
  })
  console.log(JSON.stringify(result, null, 2))
  process.exit(0)
}
const routes = {
  inboxes: ["GET", "/api/inboxes"], "create-inbox": ["POST", "/api/inboxes", true],
  work: ["GET", "/api/work"], state: ["GET", "/api/state"],
  ingest: ["POST", "/api/ingest", true], "sync-sources": ["POST", "/api/scan/run-chrome"], "claim-scan": ["POST", "/api/scan/claim"], "finish-scan": ["POST", "/api/scan/finish", true],
  enrich: ["POST", "/api/items/" + encodeURIComponent(id || "") + "/enrich", true],
  claim: ["POST", "/api/queue/claim"],
  result: ["POST", "/api/queue/" + encodeURIComponent(id || "") + "/result", true],
}
const route = routes[command]
if (!route || ((command === "result" || command === "enrich") && !id)) {
  console.error("Usage: node server/cli.js inboxes|create-inbox|work|state|ingest|sync-sources [--now|source]|claim-scan|finish-scan|claim|result <action-id>|enrich <item-id>. With COOP_REVIEW_BRIDGE use claim-browser and finish-browser for Chrome investigations.")
  process.exit(1)
}
const [method, path, stdin] = route
const endpoint = new URL(process.env.COOP_URL || "http://127.0.0.1:4357")
if (!["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) throw new Error("The agent CLI expects a local coop instance.")
const body = command === "sync-sources" && id ? JSON.stringify(id === "--now" ? { immediate: true } : { source: id })
  : stdin ? readFileSync(0, "utf8") : undefined
const response = await fetch(new URL(path, endpoint), {
  method, headers: { "Content-Type": "application/json", "X-Coop-Client": "1", "X-Coop-Inbox": process.env.COOP_INBOX ?? "personal" },
  body,
})
if (!response.ok) {
  console.error(await response.text())
  process.exitCode = 1
} else {
  console.log(JSON.stringify(await response.json(), null, 2))
}
