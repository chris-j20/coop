import assert from "node:assert/strict"
import test from "node:test"
import { allInboxesId, inboxPath, inboxRoute, itemPath, readRoute } from "./routes.js"

const routeAt = (url) => readRoute(new URL(url, "https://coop.example"))

test("inbox, folder, and item links round-trip their IDs on a direct load", () => {
  assert.equal(inboxPath(allInboxesId), "/inboxes")
  assert.deepEqual(routeAt("/inboxes"), { inboxId: allInboxesId, folderId: null, itemId: null })
  assert.deepEqual(routeAt(inboxPath("personal")), { inboxId: "personal", folderId: null, itemId: null })
  assert.deepEqual(routeAt(inboxPath("personal", "folder-id")), { inboxId: "personal", folderId: "folder-id", itemId: null })

  const id = "agent:projects/coop/123"
  const path = itemPath("development", id)
  assert.equal(path, "/inboxes/development/items/agent%3Aprojects%2Fcoop%2F123")
  assert.deepEqual(routeAt(path), { inboxId: "development", folderId: null, itemId: id })
  assert.ok(inboxRoute.test(path))
})

test("legacy queries resolve their item and path routes take precedence over queries", () => {
  assert.equal(routeAt("/"), null)
  assert.deepEqual(routeAt("/?inbox=personal&folder=folder-id&item=agent%3Aexample"),
    { inboxId: "personal", folderId: "folder-id", itemId: "agent:example", legacy: true })
  assert.equal(routeAt("/inboxes/personal/items/target?item=other").itemId, "target")
})

test("the app shell route leaves API requests, assets, and unrelated paths alone", () => {
  for (const path of ["/api/inboxes/personal", "/assets/index.js", "/inboxes/personal/unknown", "/inboxes/personal/items/a/b"]) {
    assert.equal(inboxRoute.test(path), false, path)
    assert.deepEqual(routeAt(path), { invalid: true })
  }
  assert.deepEqual(routeAt("/inboxes/personal/items/%C0"), { invalid: true })
})
