import assert from "node:assert/strict"
import test from "node:test"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromeAgentOptions, chromePairing, findChromeProfile, openChromeConnections } from "./chrome-worker.js"

test("an inbox without a saved profile or connection stays unpaired", () => {
  const connections = openChromeConnections(join(tmpdir(), randomUUID() + ".json"))
  assert.equal(connections.get("personal"), undefined)
})

test("Chrome pairing resolves only an explicitly selected profile", () => {
  const metadata = { profile: { info_cache: {
    Default: { name: "Personal" },
    "Profile 1": { name: "Work" },
    "Profile 2": { name: "Work" },
    "Profile 3": { name: "Studio" },
    "../outside": { name: "Other" },
  } } }
  assert.equal(findChromeProfile("Studio", metadata), "Profile 3")
  assert.equal(findChromeProfile("Profile 2", metadata), "Profile 2")
  assert.equal(findChromeProfile("Work", metadata), undefined)
  assert.equal(findChromeProfile("Other", metadata), undefined)
  assert.equal(findChromeProfile("", metadata), undefined)
})

test("an explicit Chrome profile directory does not need the profile registry", () => {
  assert.deepEqual(chromePairing("Profile 987654", "private-fixture-token"), {
    profile: "Profile 987654", directory: "Profile 987654", token: "private-fixture-token",
  })
})

test("Chrome worker keeps pairing credentials out of its arguments and exposes scoped tools", () => {
  const token = "private-fixture-token"
  const options = chromeAgentOptions({ directory: "Profile 9", token })
  assert.match(options.settings, /"--profile-dir-name","Profile 9"/)
  assert.match(options.settings, /"--background"/)
  assert.match(options.settings, /"browser_snapshot"/)
  assert.doesNotMatch(options.settings, /--no-tab-group|browser_run_code|browser_evaluate|browser_file_upload|private-fixture-token/)
  assert.equal(options.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN, token)
})
