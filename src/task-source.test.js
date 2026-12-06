import assert from "node:assert/strict"
import test from "node:test"
import { taskSource } from "../shared/task-source.js"

test("delegated tasks keep the exact Firebase issue link from the request", () => {
  const url = "https://console.firebase.google.com/project/example/crashlytics/issues/(sample)?range=7d#events"
  const reference = taskSource(`Check [this issue](${url}).`, "Check the recent failures.")
  assert.deepEqual(reference, { source: "firebase", name: "Firebase", url })
  assert.deepEqual(taskSource("Investigate", `Check ${url}.\nReference: ${url}`), reference)
})

test("source attribution handles other websites without guessing or trusting lookalike hosts", () => {
  assert.equal(taskSource("https://example.slack.com/archives/example").source, "slack")
  assert.deepEqual(taskSource("https://x.com/example/status/123?s=46"), {
    source: "x", name: "𝕏", url: "https://x.com/example/status/123?s=46",
  })
  assert.equal(taskSource("https://twitter.com/example/status/123").source, "x")
  assert.equal(taskSource("https://console.firebase.google.com.example.com/issue").name, "console.firebase.google.com.example.com")
  assert.equal(taskSource("https://console.firebase.google.com@site.example/issue"), null)
  assert.equal(taskSource("Compare https://site.example/one and https://site.example/two"), null)
  assert.equal(taskSource("Open http://site.example/"), null)
})
