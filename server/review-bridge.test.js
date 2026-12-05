import assert from "node:assert/strict"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { callReviewBridge, pollReviewBridge } from "./review-bridge.js"
import { writeJson } from "./store.js"

test("a sandboxed review worker can exchange claims over a private directory without a network connection", async () => {
  const root = await mkdtemp(join(tmpdir(), "coop-review-bridge-"))
  const config = join(root, "worker.json")
  const directory = join(root, "transport")
  try {
    writeJson(config, { directory })
    const reply = callReviewBridge(directory, { command: "claim-scan" })
    pollReviewBridge(config, (input) => {
      assert.deepEqual(input, { command: "claim-scan" })
      return { claimId: "worker-claim", inbox: { id: "personal" }, source: "gmail" }
    })
    assert.deepEqual(await reply, { claimId: "worker-claim", inbox: { id: "personal" }, source: "gmail" })
    assert.deepEqual(await readdir(directory), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
