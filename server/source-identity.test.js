import assert from "node:assert/strict"
import test from "node:test"
import { createSourceIdentityLookup, isPublicWebsiteAddress, publicWebsiteUrl, sourceIdentityFromHtml } from "./source-identity.js"

test("source identity reads the site's declared name and safe icon URLs", () => {
  const html = `<head>
    <meta content='Example &amp; Company' property="og:site_name">
    <meta name="application-name" content="Fallback">
    <link rel="shortcut icon" href=/favicon.ico>
    <link href="https://cdn.example.com/icon.png" rel="apple-touch-icon">
    <link rel="icon" href="https://secret.local/not-public">
    <link rel="icon" href="https://100.64.0.23/not-public">
  </head><body><link rel=icon href=/not-in-head.png></body>`
  assert.deepEqual(sourceIdentityFromHtml(html, "https://example.com/about"), {
    name: "Example & Company",
    icons: ["https://example.com/favicon.ico", "https://cdn.example.com/icon.png"],
  })
})

test("source discovery only requests the origin and caches the validated result", async () => {
  const requests = []
  const logo = Buffer.from("000001000100", "hex")
  const discover = createSourceIdentityLookup(async (url, kind) => {
    requests.push([url, kind])
    if (kind === "page") return { url, bytes: Buffer.from('<meta name="application-name" content="Example">') }
    return { bytes: logo, media: "image/vnd.microsoft.icon" }
  })
  const [first, second] = await Promise.all([
    discover("https://example.com/private-path?tracking=query"), discover("https://example.com/something-else"),
  ])
  assert.equal(first, second)
  assert.deepEqual(first, { name: "Example", image: "data:image/x-icon;base64," + logo.toString("base64") })
  assert.deepEqual(requests, [["https://example.com", "page"], ["https://example.com/favicon.ico", "icon"]])
  assert.equal(await discover("https://private.tailed.ts.net/path"), null)
  assert.equal(requests.length, 2)
})

test("source discovery rejects local and reserved destinations", () => {
  for (const url of ["http://example.com", "https://example.com:444", "https://user@example.com",
    "https://localhost", "https://192.168.0.1", "https://[::1]", "https://work.ts.net", "https://my-device.local"]) {
    assert.equal(publicWebsiteUrl(url), null, url)
  }
  for (const address of ["0.0.0.0", "10.2.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.0.1", "100.64.0.1"]) {
    assert.equal(isPublicWebsiteAddress(address, 4), false, address)
  }
  for (const address of ["::1", "::ffff:127.0.0.1", "fd00::1", "2001:db8::1"]) {
    assert.equal(isPublicWebsiteAddress(address, 6), false, address)
  }
  assert.equal(isPublicWebsiteAddress("1.1.1.1", 4), true)
  assert.equal(isPublicWebsiteAddress("2606:4700::1111", 6), true)
})
