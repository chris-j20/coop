import assert from "node:assert/strict"
import test from "node:test"
import { groupTaskChanges, taskActivityParts } from "./conversation.js"

test("consecutive task changes in one minute share a title without crossing an unread boundary or item", () => {
  const change = (at, text, extra = {}) => ({
    at: `2026-12-05T12:${at}Z`, itemId: "garage", taskActivity: taskActivityParts(text), ...extra,
  })
  const timing = "Task timing updated by coop: Choose a colour: Garage"
  const edited = "Task updated by you: Choose a colour: Garage"
  const groups = groupTaskChanges([
    change("01:10", timing), change("01:20", edited),
    change("01:40", timing, { unread: true }), change("01:41", edited, { unread: true, itemId: "house" }),
    change("02:00", timing, { unread: true, itemId: "house" }),
  ])
  assert.equal(groups.length, 4)
  assert.equal(groups[0].taskActivity.title, "Choose a colour: Garage")
  assert.deepEqual(groups[0].taskActivity.details, ["Task timing updated by coop", "Task updated by you"])
  assert.equal(taskActivityParts("Moved to House by coop"), null)
})
