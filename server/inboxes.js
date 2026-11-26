import { randomUUID } from "node:crypto"
import { now, requireValue, text } from "./digest.js"
import { emptyDigest } from "./store.js"

const personal = { id: "personal", name: "Personal" }

export function openInboxes(store) {
  const additional = () => store.get().inboxes || []
  const list = () => [personal, ...additional().map(({ id, name }) => ({ id, name }))]

  function get(id = personal.id) {
    if (id === personal.id) return {
      info: personal,
      get() {
        const { inboxes, ...state } = store.get()
        return state
      },
      save(state, message) {
        const { inboxes } = store.get()
        store.save(inboxes ? { ...state, inboxes } : state, message)
        return state
      },
    }
    const entry = additional().find((inbox) => inbox.id === id)
    if (!entry) return null
    return {
      info: { id, name: entry.name },
      createdAt: entry.createdAt,
      get: () => additional().find((inbox) => inbox.id === id).state,
      save(state, message) {
        const inboxes = additional().map((inbox) => inbox.id === id ? { ...inbox, state } : inbox)
        store.save({ ...store.get(), inboxes }, message)
        return state
      },
    }
  }

  function create(value) {
    const name = text(value, 60, "Inbox name")
    const all = list()
    requireValue(!all.some((inbox) => inbox.name.toLowerCase() === name.toLowerCase()), "An inbox already has that name.")
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    const id = slug && !all.some((inbox) => inbox.id === slug) ? slug : randomUUID()
    const inbox = { id, name }
    store.save({ ...store.get(), inboxes: [...additional(), { ...inbox, createdAt: now(), state: emptyDigest() }] }, "Create inbox")
    return inbox
  }

  return { get, list, create }
}
