import { lookup } from "node:dns"
import { get } from "node:https"
import { BlockList, isIP } from "node:net"

const privateHosts = /(?:^|\.)(?:localhost|local|internal|lan|localdomain|home\.arpa|test|invalid|onion|ts\.net)$/i
const privateAddresses = new BlockList()
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
]) privateAddresses.addSubnet(address, prefix)
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
  privateAddresses.addSubnet(address, prefix, "ipv6")
}
const globalIPv6 = new BlockList()
globalIPv6.addSubnet("2000::", 3, "ipv6")

export function publicWebsiteUrl(value, base) {
  try {
    const url = new URL(value, base)
    const host = url.hostname
    if (url.protocol === "https:" && !url.port && !url.username && !url.password && /^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/i.test(host) &&
      !isIP(host) && !privateHosts.test(host)) return url
  } catch {}
  return null
}

export function isPublicWebsiteAddress(address, family) {
  if (family === 4) return !privateAddresses.check(address)
  return family === 6 && globalIPv6.check(address, "ipv6") && !privateAddresses.check(address, "ipv6")
}

function publicLookup(host, options, callback) {
  lookup(host, { all: true }, (error, addresses) => {
    if (error) return callback(error)
    if (!addresses.length || addresses.some(({ address, family }) => !isPublicWebsiteAddress(address, family))) {
      return callback(new Error("This host does not resolve to a public website."))
    }
    if (options.all) return callback(null, addresses)
    const { address, family } = addresses[0]
    callback(null, address, family)
  })
}

async function fetchPublicWebsite(value, type, signal) {
  const limit = type === "icon" ? 64 * 1024 + 1 : 256 * 1024
  let url = publicWebsiteUrl(value)
  for (let redirects = 0; url && redirects <= 3; redirects++) {
    const response = await new Promise((resolve, reject) => {
      get(url, { lookup: publicLookup, agent: false, signal, headers: {
        "User-Agent": "Coop/0.1 source identity", Accept: type === "icon" ? "image/*" : "text/html",
      } }, resolve).on("error", reject)
    })
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      response.destroy()
      url = response.headers.location ? publicWebsiteUrl(response.headers.location, url) : null
      continue
    }
    const media = (response.headers["content-type"] || "").split(";")[0].trim().toLowerCase()
    if (response.statusCode !== 200 || (type === "page" && media !== "text/html")) {
      response.destroy()
      return null
    }
    const parts = []
    let total = 0
    for await (const chunk of response) {
      const part = chunk.subarray(0, limit - total)
      parts.push(part)
      total += part.length
      if (total >= limit || (type === "page" && /<\/head\s*>/i.test(chunk.toString()))) break
    }
    return { url, media, bytes: Buffer.concat(parts, total) }
  }
  return null
}

const entities = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " }
const decode = (value) => value.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, token) => {
  if (token[0] !== "#") {
    const name = token.toLowerCase()
    return Object.hasOwn(entities, name) ? entities[name] : whole
  }
  const point = token[1]?.toLowerCase() === "x" ? parseInt(token.slice(2), 16) : Number(token.slice(1))
  return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole
})

export function sourceIdentityFromHtml(html, url) {
  const head = html.split(/<\/head\s*>/i, 1)[0].replace(/<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>/gi, "")
  const names = new Map()
  const icons = []
  for (const [, tag, raw] of head.matchAll(/<(meta|link)\s+((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const attrs = Object.fromEntries([...raw.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)]
      .map(([, key, double, single, bare]) => [key.toLowerCase(), decode(double ?? single ?? bare)]))
    if (tag.toLowerCase() === "meta" && attrs.content) {
      const name = (attrs.property || attrs.name)?.trim().toLowerCase()
      if (name && !names.has(name)) names.set(name, attrs.content.replace(/\s+/g, " ").trim().slice(0, 90))
    }
    if (tag.toLowerCase() === "link" && attrs.href && /\b(?:icon|apple-touch-icon)\b/i.test(attrs.rel ?? "")) {
      const icon = publicWebsiteUrl(attrs.href, url)
      if (icon) icons.push(icon.href)
    }
  }
  return { name: names.get("og:site_name") || names.get("application-name"), icons: [...new Set(icons)].slice(0, 2) }
}

function faviconData({ media, bytes }) {
  if (!bytes.length || bytes.length > 64 * 1024) return null
  const signature = bytes.subarray(0, 12)
  const ico = signature.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0]))
  const type = ico ? "image/x-icon"
    : signature.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ? "image/png"
    : signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff ? "image/jpeg"
    : /^GIF8[79]a/.test(signature.toString()) ? "image/gif"
    : signature.toString("ascii", 0, 4) === "RIFF" && signature.toString("ascii", 8) === "WEBP" ? "image/webp"
    : media === "image/svg+xml" && /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(bytes.toString()) ? "image/svg+xml" : null
  return type ? `data:${type};base64,${bytes.toString("base64")}` : null
}

export function createSourceIdentityLookup(fetchWebsite = fetchPublicWebsite) {
  const cache = new Map()
  async function discover(url) {
    const signal = AbortSignal.timeout(6000)
    const page = await fetchWebsite(url, "page", signal).catch(() => null)
    const metadata = page ? sourceIdentityFromHtml(page.bytes.toString(), page.url) : { icons: [] }
    const icons = new Set([...metadata.icons, new URL("/favicon.ico", page?.url || url).href])
    for (const icon of icons) {
      const response = await fetchWebsite(icon, "icon", signal).catch(() => null)
      const image = response && faviconData(response)
      if (image) return { name: metadata.name, image }
    }
    return metadata.name ? { name: metadata.name } : null
  }
  return async (value) => {
    const url = publicWebsiteUrl(typeof value === "string" ? value : undefined)
    if (!url) return null
    const cached = cache.get(url.origin)
    if (cached && cached.expires > Date.now()) return cached.result
    if (cache.size >= 256 && !cached) cache.delete(cache.keys().next().value)
    const entry = { expires: Infinity, result: discover(url.origin).then((result) => {
      entry.expires = Date.now() + (result ? 24 * 60 * 60 * 1000 : 15 * 60 * 1000)
      return result
    }) }
    cache.set(url.origin, entry)
    return entry.result
  }
}
