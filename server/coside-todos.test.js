import assert from "node:assert/strict"
import { test } from "node:test"
import { cosideTodos, finishManually, makeAction, patchItem, updateCosideTodo } from "./digest.js"
import { pendingRecommendations } from "../shared/item-actions.js"
import { conversationEntries } from "../shared/conversation.js"

const chat = { key: "codex:fixture", title: "Fixture chat", href: "codex://threads/fixture" }
const first = "10000000-0000-4000-8000-000000000001"
const second = "10000000-0000-4000-8000-000000000002"
const third = "10000000-0000-4000-8000-000000000003"

test("Coside retries and multiple rows reuse one Coop item with independent agent tasks", () => {
  const initial = { items: [], queue: [], folders: [] }
  const input = { chat, id: first, text: "Review the draft" }
  let state = updateCosideTodo(initial, input)
  assert.equal(updateCosideTodo(state, input), state)
  state = updateCosideTodo(state, { chat, id: second, text: "Review the draft" })
  assert.equal(state.items.length, 1)
  assert.deepEqual(cosideTodos(state).map(({ id }) => id), [first, second])
  assert.equal(pendingRecommendations(state.items[0], state.queue).length, 2)

  state = updateCosideTodo(state, { chat, id: first, done: true })
  assert.equal(state.items[0].closedAt, null)
  assert.deepEqual(cosideTodos(state).map(({ done }) => done), [true, false])
  assert.equal(pendingRecommendations(state.items[0], state.queue).length, 1)
  state = updateCosideTodo(state, { chat, id: second, done: true })
  assert.ok(state.items[0].closedAt)
  state = updateCosideTodo(state, { chat, id: first, done: false })
  assert.equal(state.items[0].closedAt, null)
  assert.deepEqual(cosideTodos(state).map(({ done }) => done), [false, true])
  state = updateCosideTodo(state, { chat, id: first, deleted: true })
  assert.deepEqual(cosideTodos(state).map(({ id }) => id), [second])
  assert.ok(state.items[0].dismissedTasks.length)
})

test("Coop item completion reaches Coside and adding another todo preserves the previous resolution", () => {
  let state = updateCosideTodo({ items: [], queue: [], folders: [] }, { chat, id: first, text: "Review draft" })
  state.items = [patchItem(state.items[0], { done: true }, { queue: state.queue })]
  assert.equal(cosideTodos(state)[0].done, true)
  state = updateCosideTodo(state, { chat, id: third, text: "Check the final" })
  assert.equal(state.items.length, 1)
  assert.equal(state.items[0].closedAt, null)
  assert.deepEqual(cosideTodos(state).map(({ done }) => done), [true, false])
})

test("Coop and Coside task completions share the checked, expandable history row", () => {
  const initial = { items: [], queue: [], folders: [] }
  let state = updateCosideTodo(initial, { chat, id: first, text: "From Coop" })
  state = updateCosideTodo(state, { chat, id: second, text: "From Coside: check the result" })
  const task = state.items[0].recommendations[0]
  state.queue = [finishManually(makeAction(state.items[0], { recommendationId: task.id, basis: task.basis }))]
  state = updateCosideTodo(state, { chat, id: second, done: true })
  const item = state.items[0]
  const saved = item.activity.find(({ text }) => text.startsWith("Task marked done by Coside: "))
  const events = conversationEntries(item, state.queue, [])
  assert.deepEqual(events.filter(({ type }) => type === "task-completed").map(({ value }) => value.title).sort(),
    ["From Coop", "From Coside: check the result"])
  const receipt = events.find(({ id }) => id === `activity:${saved.id}`)
  assert.equal(receipt.type, "task-completed")
  assert.equal(receipt.value.body, "From Coside: check the result")
  assert.equal(receipt.at, saved.date)
  assert.equal(events.some(({ type }) => type === "proposal"), false)
})
