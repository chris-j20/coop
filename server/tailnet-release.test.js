import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { coopSourceFingerprints, createTailnetRelease, explicitlyRequestsTailnetRelease } from "./tailnet-release.js"

const id = "d6fa2541-af4c-4c32-8e31-a2c5e47307e8"
const page = (name) => `<script type="module" src="/assets/${name}.js"></script>`

test("a deployment must be explicitly requested for Tailnet", () => {
  assert.ok(explicitlyRequestsTailnetRelease("Deploy the updated Coop app to its existing Tailnet service."))
  assert.ok(explicitlyRequestsTailnetRelease("Can you put Coop on Tailnet?"))
  assert.ok(explicitlyRequestsTailnetRelease("Make the Coop item header sticky and deploy the change to Tailnet."))
  for (const request of [
    "Do not deploy it to Tailnet.", "Explain how to deploy Coop to Tailnet.",
    "Build the deploy script for Tailnet.", "Deploy to Tailnet only if I confirm.", "Deploy to production.",
    "Review the note that says “deploy Coop to Tailnet.”",
    "How do I fix the header and deploy it to Tailnet?",
  ]) assert.equal(explicitlyRequestsTailnetRelease(request), false, request)
})

test("activate a tested bundle, roll back on mismatch, and retry the same handoff", async () => {
  const checkout = await realpath(await mkdtemp(join(tmpdir(), "coop-release-test-")))
  try {
    const dist = join(checkout, "dist")
    await mkdir(join(dist, "assets"), { recursive: true })
    await writeFile(join(dist, "index.html"), page("old"))
    await writeFile(join(dist, "assets/old.js"), "old client")
    let stale = true
    const reads = []
    const release = createTailnetRelease({ checkout, port: 4357, allowedHosts: new Set(["host.example.ts.net:8857"]),
      async fetchPage(value) {
        const { protocol, pathname } = new URL(value)
        const path = pathname === "/" ? "index.html" : pathname.slice(1)
        reads.push([protocol, path])
        const contents = stale && protocol === "https:" && path === "index.html" ? page("old") : await readFile(join(dist, path))
        return new Response(contents)
      } })
    const staging = await release.prepare(id)
    await mkdir(join(staging.build, "assets"), { recursive: true })
    await writeFile(join(staging.build, "index.html"), page("new"))
    await writeFile(join(staging.build, "assets/new.js"), "new client")
    await writeFile(staging.receipt, '{"scope":"frontend","tests":"failed"}')
    await assert.rejects(release.handoff(id), /tested frontend/)
    await writeFile(staging.receipt, '{"scope":"frontend","tests":"passed"}')
    const installedPage = page("new") + '<link rel="manifest" href="/manifest.webmanifest">'
    await writeFile(join(staging.build, "index.html"), installedPage)
    await assert.rejects(release.handoff(id), /missing Coop app install assets/)
    const installAssets = ["manifest.webmanifest", "coop-192.png", "coop-512.png"]
    for (const name of installAssets) await writeFile(join(staging.build, name), name)
    const handoff = { ...await release.handoff(id), url: release.tailnet }

    await assert.rejects(release.activate(id, handoff), /does not match/)
    assert.equal(await readFile(join(dist, "index.html"), "utf8"), page("old"))
    await assert.rejects(readFile(join(dist, "assets/new.js")), { code: "ENOENT" })
    await assert.rejects(readFile(join(dist, "manifest.webmanifest")), { code: "ENOENT" })
    stale = false
    const done = await release.activate(id, handoff)
    assert.equal(done.buildHash, handoff.buildHash)
    assert.ok(done.verifiedAt)
    assert.equal(await readFile(join(dist, "index.html"), "utf8"), installedPage)
    assert.equal(await readFile(join(dist, "assets/old.js"), "utf8"), "old client")
    assert.ok(reads.some(([origin, path]) => origin === "https:" && path === "assets/new.js"))
    for (const name of installAssets) {
      assert.equal(await readFile(join(dist, name), "utf8"), name)
      assert.ok(reads.some(([origin, path]) => origin === "https:" && path === name))
    }

    await writeFile(join(staging.build, "assets/new.js"), "edited after approval")
    await assert.rejects(release.activate(id, handoff), /changed after the handoff/)
    await symlink(join(dist, "assets/old.js"), join(staging.build, "assets/linked.js"))
    await assert.rejects(release.handoff(id), /unexpected file/)
  } finally { await rm(checkout, { recursive: true, force: true }) }
})

test("concurrent handoffs publish serially and reject a build from an older checkout", async () => {
  const checkout = await realpath(await mkdtemp(join(tmpdir(), "coop-release-concurrent-")))
  try {
    for (const directory of ["src", "public", "server", "shared", "dist"]) await mkdir(join(checkout, directory))
    for (const file of ["index.html", "vite.config.js", "package.json", "package-lock.json"]) await writeFile(join(checkout, file), "")
    const sourceFile = join(checkout, "src/main.jsx")
    await writeFile(sourceFile, "initial source")
    const dist = join(checkout, "dist")
    await writeFile(join(dist, "index.html"), page("old"))
    const firstRequest = Promise.withResolvers()
    const allowFirstRequest = Promise.withResolvers()
    let localChecks = 0
    const release = createTailnetRelease({ checkout, port: 4357, allowedHosts: new Set(["host.example.ts.net:8857"]),
      async fetchPage(value) {
        const { protocol, pathname } = new URL(value)
        if (protocol === "http:" && ++localChecks === 1) {
          firstRequest.resolve()
          await allowFirstRequest.promise
        }
        return new Response(await readFile(join(dist, pathname === "/" ? "index.html" : pathname.slice(1))))
      } })
    async function stage(actionId, name) {
      const staging = await release.prepare(actionId)
      await mkdir(join(staging.build, "assets"), { recursive: true })
      await writeFile(join(staging.build, "index.html"), page(name))
      await writeFile(join(staging.build, `assets/${name}.js`), name)
      await writeFile(staging.receipt, '{"scope":"frontend","tests":"passed"}')
      await assert.rejects(release.handoff(actionId, { requireSource: true }), /missing its checkout fingerprint/)
      await writeFile(join(staging.folder, "source.json"), JSON.stringify(await coopSourceFingerprints(checkout)))
      return { ...await release.handoff(actionId, { requireSource: true }), url: release.tailnet }
    }
    const secondId = "cdd1c5b4-ae1f-44dd-bc61-3ea3229f2014"
    const first = await stage(id, "first")
    const second = await stage(secondId, "second")
    const firstPublish = release.activate(id, first)
    await firstRequest.promise
    const secondPublish = release.activate(secondId, second)
    allowFirstRequest.resolve()
    await Promise.all([firstPublish, secondPublish])
    assert.equal(await readFile(join(dist, "index.html"), "utf8"), page("second"))

    await writeFile(sourceFile, "newer source")
    await assert.rejects(release.activate(id, first), /changed after this build/)
    assert.equal(await readFile(join(dist, "index.html"), "utf8"), page("second"))
  } finally { await rm(checkout, { recursive: true, force: true }) }
})
