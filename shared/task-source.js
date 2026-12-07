const sources = [
  ["firebase", "Firebase", ["firebase.google.com"]],
  ["gmail", "Gmail", ["mail.google.com"]],
  ["outlook", "Outlook", ["outlook.cloud.microsoft", "outlook.office.com", "outlook.office365.com", "outlook.live.com"]],
  ["slack", "Slack", ["slack.com"]],
  ["linear", "Linear", ["linear.app"]],
  ["figma", "Figma", ["figma.com"]],
  ["notion", "Notion", ["notion.so", "notion.site"]],
  ["calendar", "Calendar", ["calendar.google.com"]],
  ["x", "𝕏", ["x.com", "twitter.com"]],
]

const httpsLink = /https:\/\/(?:[^\s()[\]<>"'`]|\([^\s()<>]+\))+/gi

export function linksIn(body) {
  const links = new Map()
  for (const match of body?.match(httpsLink) ?? []) {
    try {
      const url = new URL(match.replace(/[.,;!?]+$/, ""))
      if (url.protocol === "https:" && !url.username && !url.password) links.set(url.href, url)
    } catch {}
  }
  return [...links.values()]
}

export function sourceForUrl(url) {
  const host = url.hostname
  const [source, name] = sources.find(([, , domains]) => domains.some((domain) => host === domain || host.endsWith("." + domain))) ??
    ["website", host.replace(/^www\./, "")]
  if (source === "outlook" && /^\/calendar(?:\/|$)/i.test(url.pathname)) return { source: "calendar", name: "Calendar", url: url.href }
  return { source, name, url: url.href }
}

export function taskSource(...contexts) {
  for (const body of contexts) {
    const [url, other] = linksIn(body)
    if (other) return null
    if (!url) continue
    return sourceForUrl(url)
  }
  return null
}
