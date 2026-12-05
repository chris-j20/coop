export const allInboxesId = ":all"
export const inboxRoute = /^\/inboxes(?:\/([^/]+)(?:\/(folders|items)\/([^/]+))?)?\/?$/

export function inboxPath(inboxId, folderId) {
  if (inboxId === allInboxesId) return "/inboxes"
  const path = `/inboxes/${encodeURIComponent(inboxId)}`
  return folderId ? `${path}/folders/${encodeURIComponent(folderId)}` : path
}

export function itemPath(inboxId, itemId) {
  return `${inboxPath(inboxId)}/items/${encodeURIComponent(itemId)}`
}

export function readRoute({ pathname, search }) {
  if (pathname === "/") {
    const query = new URLSearchParams(search)
    const inboxId = query.get("inbox")
    const folderId = query.get("folder")
    const itemId = query.get("item")
    if (!inboxId && !folderId && !itemId) return null
    return { inboxId: inboxId || "personal", folderId, itemId, legacy: true }
  }
  const match = inboxRoute.exec(pathname)
  if (!match) return { invalid: true }
  const [, inbox, kind, id] = match
  try {
    return { inboxId: inbox ? decodeURIComponent(inbox) : allInboxesId,
      folderId: kind === "folders" ? decodeURIComponent(id) : null,
      itemId: kind === "items" ? decodeURIComponent(id) : null }
  } catch {
    return { invalid: true }
  }
}
