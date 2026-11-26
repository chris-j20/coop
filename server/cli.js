import { readFileSync } from "node:fs"

const [command, id] = process.argv.slice(2)
const routes = {
  inboxes: ["GET", "/api/inboxes"], "create-inbox": ["POST", "/api/inboxes", true],
  work: ["GET", "/api/work"], state: ["GET", "/api/state"],
  ingest: ["POST", "/api/ingest", true], "finish-scan": ["POST", "/api/scan/finish", true],
  enrich: ["POST", "/api/items/" + encodeURIComponent(id || "") + "/enrich", true],
  claim: ["POST", "/api/queue/claim"],
  result: ["POST", "/api/queue/" + encodeURIComponent(id || "") + "/result", true],
}
const route = routes[command]
if (!route || ((command === "result" || command === "enrich") && !id)) {
  console.error("Usage: node server/cli.js inboxes|create-inbox|work|state|ingest|finish-scan|claim|result <action-id>|enrich <item-id>")
  process.exit(1)
}
const [method, path, stdin] = route
const endpoint = new URL(process.env.CODIGEST_URL || "http://127.0.0.1:4337")
if (!["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) throw new Error("The agent CLI expects a local Codigest instance.")
const response = await fetch(new URL(path, endpoint), {
  method, headers: { "Content-Type": "application/json", "X-Codigest-Client": "1", "X-Codigest-Inbox": process.env.CODIGEST_INBOX ?? "personal" },
  body: stdin ? readFileSync(0, "utf8") : undefined,
})
if (!response.ok) {
  console.error(await response.text())
  process.exitCode = 1
} else {
  console.log(JSON.stringify(await response.json(), null, 2))
}
