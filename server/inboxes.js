import { randomUUID } from "node:crypto"
import { folderSubtreeIds } from "../shared/folders.js"
import { collectionColor, event, folderIdFor, moveItem, now, requireValue, text } from "./digest.js"
import { emptyDigest } from "./store.js"

const personal = { id: "personal", name: "Personal" }
const info = ({ id, name, color }) => ({ id, name, ...(color && { color }) })

export function saveFolder(inbox, id, input) {
  const state = inbox.get()
  const folders = state.folders ?? []
  if (id) folderIdFor(state, id)
  const { parentId: previousParent, color: previousColor, ...previous } = folders.find((folder) => folder.id === id) ?? {}
  const name = text(input.name ?? previous.name, 60, "Folder name")
  const parentId = input.parentId === undefined ? previousParent ?? null : folderIdFor(state, input.parentId)
  requireValue(!id || parentId === null || !folderSubtreeIds(folders, id).has(parentId), "Choose a parent outside this folder and its subfolders.")
  requireValue(!folders.some((folder) => folder.id !== id && (folder.parentId ?? null) === parentId && folder.name.toLowerCase() === name.toLowerCase()), "A folder already has that name here.")
  const color = input.color === undefined ? previousColor : collectionColor(input.color)
  const folder = { ...previous, id: id ?? randomUUID(), name, ...(parentId && { parentId }), ...(color && { color }) }
  const next = id ? folders.map((entry) => entry.id === id ? folder : entry) : [...folders, folder]
  inbox.save({ ...state, folders: next }, id ? "Update folder" : "Create folder")
  return folder
}

export function openInboxes(store) {
  const additional = () => store.get().inboxes || []
  const deleted = () => store.get().deletedInboxes || []
  const primary = () => info({ ...personal, name: store.get().personalName || personal.name, color: store.get().personalColor })
  const list = () => [primary(), ...additional().map(info)]

  function unreadCount() {
    const state = store.get()
    const count = (inbox) => Object.keys(inbox.unreadItems ?? {}).length
    return (state.inboxes ?? []).reduce((total, inbox) => total + count(inbox.state), count(state))
  }

  function get(id = personal.id) {
    if (id === personal.id) return {
      info: primary(),
      get() {
        const { inboxes, deletedInboxes, connections, agentsPaused, automaticTailnetRelease, personalName, personalColor, ...state } = store.get()
        return state
      },
      save(state, message) {
        const { inboxes, deletedInboxes, connections, agentsPaused, automaticTailnetRelease, personalName, personalColor } = store.get()
        store.save({ ...state, ...(inboxes && { inboxes }), ...(deletedInboxes && { deletedInboxes }), ...(connections && { connections }),
          ...(agentsPaused != null && { agentsPaused }), ...(automaticTailnetRelease != null && { automaticTailnetRelease }),
          ...(personalName && { personalName }), ...(personalColor && { personalColor }) }, message)
        return state
      },
    }
    const entry = additional().find((inbox) => inbox.id === id)
    if (!entry) return null
    return {
      info: info(entry),
      createdAt: entry.createdAt,
      get: () => additional().find((inbox) => inbox.id === id).state,
      save(state, message) {
        const inboxes = additional().map((inbox) => inbox.id === id ? { ...inbox, state } : inbox)
        store.save({ ...store.get(), inboxes }, message)
        return state
      },
    }
  }

  function create(value, colorValue) {
    const name = text(value, 60, "Inbox name")
    const all = list()
    requireValue(!all.some((inbox) => inbox.name.toLowerCase() === name.toLowerCase()), "An inbox already has that name.")
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    const id = slug && ![...all, ...deleted()].some((inbox) => inbox.id === slug) ? slug : randomUUID()
    const inbox = info({ id, name, color: collectionColor(colorValue) })
    store.save({ ...store.get(), inboxes: [...additional(), { ...inbox, createdAt: now(), state: emptyDigest() }] }, "Create inbox")
    return inbox
  }

  function update(id, input) {
    const inbox = get(id)
    requireValue(inbox, "Unknown inbox.")
    const name = text(input.name ?? inbox.info.name, 60, "Inbox name")
    const color = input.color === undefined ? inbox.info.color : collectionColor(input.color)
    requireValue(!list().some((entry) => entry.id !== id && entry.name.toLowerCase() === name.toLowerCase()), "An inbox already has that name.")
    const changes = id === personal.id ? { personalName: name, personalColor: color }
      : { inboxes: additional().map((entry) => entry.id === id ? { ...entry, name, color } : entry) }
    store.save({ ...store.get(), ...changes }, "Update inbox")
    return info({ id, name, color })
  }

  function remove(id) {
    requireValue(id !== personal.id, "Keep the default inbox available.")
    const entry = additional().find((inbox) => inbox.id === id)
    requireValue(entry, "Unknown inbox.")
    requireValue(!entry.state.queue.some(({ status }) => status === "claimed"), "This inbox has work in progress.")
    store.save({ ...store.get(), inboxes: additional().filter((inbox) => inbox.id !== id),
      deletedInboxes: [...deleted(), entry] }, "Delete inbox")
    return info(entry)
  }

  function restore(id) {
    const entry = deleted().find((inbox) => inbox.id === id)
    requireValue(entry, "Unknown deleted inbox.")
    requireValue(!list().some((inbox) => inbox.name.toLowerCase() === entry.name.toLowerCase()), "An inbox already has that name.")
    store.save({ ...store.get(), inboxes: [...additional(), entry], deletedInboxes: deleted().filter((inbox) => inbox.id !== id) }, "Restore inbox")
    return info(entry)
  }

  function saveStates(updates, message) {
    const inboxes = additional().map((entry) => updates.has(entry.id) ? { ...entry, state: updates.get(entry.id) } : entry)
    store.save({ ...store.get(), ...updates.get(personal.id), inboxes }, message)
  }

  function transfer(sourceId, sourceState, itemId, destinationId, folderId, { actor = "coop", replyId } = {}) {
    requireValue(typeof destinationId === "string" && destinationId, "Choose another inbox.")
    const destination = get(destinationId)
    requireValue(destination && destinationId !== sourceId, "Choose another inbox.")
    const destinationState = destination.get()
    const item = sourceState.items.find((entry) => entry.id === itemId)
    requireValue(item, "That item is no longer in this inbox.")
    requireValue(!destinationState.items.some((entry) => entry.id === itemId), "The destination inbox already has this item.")
    const actions = sourceState.queue.filter((action) => action.itemId === itemId)
    requireValue(!actions.some(({ status }) => status === "claimed"), "This item has work in progress.")
    requireValue(!actions.some((action) => destinationState.queue.some(({ id }) => id === action.id)), "An action already exists in the destination inbox.")
    folderIdFor(destinationState, folderId)
    const location = { id: itemId, inboxId: destinationId, folderId, ...(item.closedAt && { closed: true }) }
    const moved = { ...item, folderId, folderOverride: true }
    const folder = destinationState.folders?.find(({ id }) => id === folderId)
    event(moved, `Moved from ${get(sourceId).info.name} to ${destination.info.name}${folder ? ` / ${folder.name}` : ""} by ${actor}`, replyId)
    const source = { ...sourceState, items: sourceState.items.filter((entry) => entry.id !== itemId),
      queue: sourceState.queue.filter((entry) => entry.itemId !== itemId), movedItems: [...(sourceState.movedItems ?? []), location],
      ...(sourceState.inboxMessages && { inboxMessages: sourceState.inboxMessages.map((entry) => entry.itemId === itemId
        ? { ...entry, itemInboxId: destinationId, itemFolderId: folderId, itemClosed: location.closed } : entry) }) }
    const target = { ...destinationState, items: [...destinationState.items, moved], queue: [...destinationState.queue, ...actions],
      movedItems: (destinationState.movedItems ?? []).filter(({ id }) => id !== itemId) }
    saveStates(new Map([[sourceId, source], [destinationId, target]]), "Move item between inboxes")
    return location
  }

  function move(source, itemId, destinationId, folderId) {
    const state = source.get()
    if (source.info.id !== destinationId) return transfer(source.info.id, state, itemId, destinationId, folderId, { actor: "you" })
    const current = state.items.find(({ id }) => id === itemId)
    requireValue(current, "That item is no longer in this inbox.")
    const item = moveItem(state, current, folderId)
    source.save({ ...state, items: state.items.map((entry) => entry.id === itemId ? item : entry) }, "Move item within inbox")
    return { id: itemId, inboxId: destinationId, folderId, ...(item.closedAt && { closed: true }) }
  }

  return { get, list, listDeleted: () => deleted().map(info), unreadCount, create, update, remove, restore, saveStates, transfer, move }
}
