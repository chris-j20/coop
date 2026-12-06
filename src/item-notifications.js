import { useEffect, useState } from "react"
import { allInboxesId, inboxPath, itemPath } from "../shared/routes.js"

const cursorKey = "coop:notifications-since"
const supported = window.isSecureContext && typeof Notification === "function"
let fallbackCursor = null

function readCursor() {
  try { return localStorage.getItem(cursorKey) } catch { return fallbackCursor }
}

function writeCursor(value) {
  fallbackCursor = value
  try {
    if (value) localStorage.setItem(cursorKey, value)
    else localStorage.removeItem(cursorKey)
  } catch {}
}

function notifyNewItems({ count, item, cursor }) {
  const notification = new Notification(count === 1 ? "New item in Coop" : `${count} new items in Coop`, {
    icon: "/coop-192.png",
    tag: `coop:new-items:${cursor}`,
  })
  notification.onclick = () => {
    window.focus()
    window.location.assign(item ? itemPath(item.inboxId, item.id) : inboxPath(allInboxesId))
    notification.close()
  }
}

export function useItemNotifications(api) {
  const [enabled, setEnabled] = useState(() => Boolean(readCursor()))
  const [permission, setPermission] = useState(() => supported ? Notification.permission : "unavailable")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    if (!supported) return
    const updatePermission = () => setPermission(Notification.permission)
    function sync(event) {
      if (event.key === cursorKey || event.key === null) setEnabled(Boolean(readCursor()))
    }
    window.addEventListener("focus", updatePermission)
    window.addEventListener("storage", sync)
    return () => {
      window.removeEventListener("focus", updatePermission)
      window.removeEventListener("storage", sync)
    }
  }, [])

  useEffect(() => {
    if (!enabled || permission !== "granted") return
    let cancelled = false
    let checking = false
    async function poll() {
      const after = readCursor()
      if (!after || checking || Notification.permission !== "granted") return
      checking = true
      try {
        const snapshot = await api(`notifications?after=${encodeURIComponent(after)}`)
        if (cancelled || readCursor() !== after || Notification.permission !== "granted") return
        writeCursor(snapshot.cursor)
        if (snapshot.count > 0) notifyNewItems(snapshot)
      } catch {} finally { checking = false }
    }
    function tick() {
      if (navigator.locks) {
        void navigator.locks.request(cursorKey, { ifAvailable: true }, (lock) => lock && poll()).catch(() => {})
      } else void poll()
    }
    tick()
    const timer = setInterval(tick, 5000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [api, enabled, permission])

  async function enable() {
    setError("")
    setSaving(true)
    try {
      const result = await Notification.requestPermission()
      setPermission(result)
      if (result !== "granted") return
      const { cursor } = await api("notifications")
      writeCursor(cursor)
      setEnabled(true)
    } catch { setError("Couldn’t turn on notifications. Try again.") }
    finally { setSaving(false) }
  }

  function disable() {
    writeCursor(null)
    setEnabled(false)
    setError("")
  }

  return { enabled, permission, saving, error, enable, disable }
}
