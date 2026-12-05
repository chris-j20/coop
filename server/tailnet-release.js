import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, mkdir, open, readdir, realpath, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
const assetName = /^(?:assets|source-icons)\/[\w.-]+\.(?:js|css|woff2?|png|ico|svg|jpe?g|webp|gif)$/i
const appManifest = "manifest.webmanifest"
const installAssets = [appManifest, "coop-192.png", "coop-512.png"]
const staticPath = (path) => path === "index.html" || path === "coop.svg" || installAssets.includes(path) || assetName.test(path)

export function explicitlyRequestsTailnetRelease(request) {
  const words = typeof request === "string" ? request.trim() : ""
  return /(?:^|\band\s+|[.!\n]\s*)(?:(?:okay|yes)[,.]?\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:deploy|publish|release|ship|put)\b[^\n]*\b(?:to|on|onto)\s+(?:(?:the|its|our|my|existing|coop|private)\s+)*tailnet\b/i.test(words)
    && !/\b(?:do not|don['’]t|never|without deploying|unless|only if|then ask|explain how|how (?:do|can|could|would|should|to))\b/i.test(words)
}

async function readRegular(file, maxBytes = 12 * 1024 * 1024) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("The staged release contains an unsupported file.")
    const bytes = await handle.readFile()
    if (bytes.length > maxBytes) throw new Error("The staged release contains an oversized file.")
    return bytes
  } finally { await handle.close() }
}

async function atomicWrite(file, bytes) {
  const temporary = join(dirname(file), ".coop-release-" + randomUUID())
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o644 })
    await rename(temporary, file)
  } finally { await rm(temporary, { force: true }) }
}

async function ensureDirectory(path) {
  await mkdir(path, { recursive: true })
  if (await realpath(path) !== path) throw new Error("The release directory must be a local directory without redirects.")
}

async function existingFile(file) {
  try { return await readRegular(file) }
  catch (error) { if (error.code === "ENOENT") return null; throw error }
}

async function stagedFiles(build) {
  if (await realpath(build) !== build) throw new Error("The staged build moved.")
  const files = new Map()
  let size = 0
  async function readFolder(folder, prefix = "") {
    if (await realpath(folder) !== folder) throw new Error("A staged asset directory moved.")
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = prefix + entry.name
      if (entry.isDirectory() && (path === "assets" || path === "source-icons")) {
        await readFolder(join(folder, entry.name), path + "/")
        continue
      }
      if (!entry.isFile() || !staticPath(path)) throw new Error("The staged build contains an unexpected file or folder.")
      const bytes = await readRegular(join(folder, entry.name))
      size += bytes.length
      if (files.size >= 200 || size > 30 * 1024 * 1024) throw new Error("The staged build is too large.")
      files.set(path, bytes)
    }
  }
  await readFolder(build)
  return files
}

export async function coopSourceFingerprints(checkout) {
  async function fingerprint(paths) {
    const hashes = []
    async function visit(path) {
      const file = join(checkout, path)
      const stat = await lstat(file)
      if (stat.isDirectory()) {
        for (const entry of (await readdir(file)).sort()) {
          if (!entry.startsWith(".") && !entry.endsWith(".test.js")) await visit(path + "/" + entry)
        }
      } else if (stat.isFile()) hashes.push([path, hash(await readRegular(file))])
    }
    for (const path of paths) await visit(path)
    return hash(JSON.stringify(hashes))
  }
  const [frontend, backend] = await Promise.all([
    fingerprint(["src", "public", "index.html", "vite.config.js"]),
    fingerprint(["server", "shared", "package.json", "package-lock.json"]),
  ])
  return { frontend, backend }
}

function manifest(files) {
  const index = files.get("index.html")?.toString("utf8") ?? ""
  const assets = [...new Set(Array.from(index.matchAll(/(?:src|href)=["']\/(assets\/[^"']+)["']/g), (match) => match[1]))].sort()
  if (!assets.some((asset) => asset.endsWith(".js")) || assets.some((asset) => !files.has(asset))) {
    throw new Error("The staged Coop page points to missing frontend assets.")
  }
  if (files.has(appManifest) || index.includes("/" + appManifest)) {
    if (installAssets.some((asset) => !files.has(asset))) throw new Error("The staged build is missing Coop app install assets.")
    assets.push(...installAssets)
  }
  const expected = Object.fromEntries(["index.html", ...assets].map((name) => [name, hash(files.get(name))]))
  const buildHash = hash(JSON.stringify([...files].sort(([a], [b]) => a.localeCompare(b)).map(([name, bytes]) => [name, hash(bytes)])))
  return { expected, buildHash }
}

export function createTailnetRelease({ checkout, port, allowedHosts, password, fetchPage = fetch }) {
  const hosts = [...allowedHosts].filter((host) => /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(?::\d{1,5})?$/.test(host))
  if (hosts.length !== 1) return null
  const local = "http://127.0.0.1:" + port
  const tailnet = "https://" + hosts[0]
  const dist = join(checkout, "dist")
  const runningBackend = coopSourceFingerprints(checkout).then(({ backend }) => backend).catch(() => null)
  let activation = Promise.resolve()

  async function request(origin, name, signal) {
    const path = name === "index.html" ? "/" : "/" + name
    const deadline = AbortSignal.timeout(5000)
    const res = await fetchPage(origin + path + "?coopReleaseCheck=" + randomUUID(), {
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      redirect: "error",
      headers: { "Cache-Control": "no-cache", ...(origin === tailnet && password && {
        Authorization: "Basic " + Buffer.from("coop:" + password).toString("base64"),
      }) },
    }).catch(() => { throw new Error(origin === local ? "Could not reach the local Coop service." : "Could not reach the Coop Tailnet endpoint.") })
    if (!res.ok) {
      await res.body?.cancel()
      throw new Error(`The ${origin === local ? "local" : "Tailnet"} service returned HTTP ${res.status}.`)
    }
    return Buffer.from(await res.arrayBuffer())
  }

  function location(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("The release needs a valid task ID.")
    return join(checkout, "node_modules", ".coop-release-" + id)
  }

  async function checkBuildSource(source) {
    if (!source) return
    const current = await coopSourceFingerprints(checkout)
    if (current.frontend !== source.frontend || current.backend !== source.backend) {
      throw Object.assign(new Error("Coop changed after this build. Prepare a new build from the latest checkout."), { code: "COOP_BUILD_STALE" })
    }
  }

  return {
    checkout, tailnet,
    async backendIsCurrent(backend) { return backend === await runningBackend },
    async prepare(id) {
      const folder = location(id)
      await ensureDirectory(dirname(folder))
      await mkdir(folder, { mode: 0o700 })
      await ensureDirectory(folder)
      return { folder, build: join(folder, "build"), receipt: join(folder, "handoff.json") }
    },
    async handoff(id, { requireSource = false } = {}) {
      const folder = location(id)
      if (await realpath(folder) !== folder) throw new Error("The release handoff moved.")
      const receipt = await existingFile(join(folder, "handoff.json"))
      if (!receipt) throw new Error("The worker did not hand back a tested frontend build.")
      const result = JSON.parse(receipt)
      if (result?.tests !== "passed" || result?.scope !== "frontend") {
        throw new Error("The worker did not hand back a tested frontend build.")
      }
      const sourceBytes = await existingFile(join(folder, "source.json"))
      const source = sourceBytes && JSON.parse(sourceBytes)
      if ((requireSource || sourceBytes) && ![source?.frontend, source?.backend].every((value) => typeof value === "string" && /^[\da-f]{64}$/.test(value))) {
        throw new Error("The Tailnet build is missing its checkout fingerprint. Build again with the latest checkout.")
      }
      const files = await stagedFiles(join(folder, "build"))
      return { ...manifest(files), ...(source && { source: { frontend: source.frontend, backend: source.backend } }) }
    },
    async activate(id, handoff, signal) {
      const previousActivation = activation
      let finishActivation
      activation = new Promise((resolve) => { finishActivation = resolve })
      await previousActivation
      const rollback = new Map()
      try {
        signal?.throwIfAborted()
        await checkBuildSource(handoff.source)
        const files = await stagedFiles(join(location(id), "build"))
        const { expected, buildHash } = manifest(files)
        if (buildHash !== handoff.buildHash || handoff.url !== tailnet) throw new Error("The staged build or its destination changed after the handoff.")
        if ((await lstat(dist)).isSymbolicLink() || await realpath(dist) !== dist) throw new Error("The live frontend directory moved.")
        signal?.throwIfAborted()
        // Check the live service before touching it. The index is switched only after its assets are available.
        await Promise.all([request(local, "index.html", signal), request(tailnet, "index.html", signal)])
        for (const [name, bytes] of [...files].sort(([a], [b]) => Number(a === "index.html") - Number(b === "index.html"))) {
          if (name === "index.html") await checkBuildSource(handoff.source)
          signal?.throwIfAborted()
          const destination = resolve(dist, name)
          await ensureDirectory(dirname(destination))
          const previous = await existingFile(destination)
          if (previous?.equals(bytes)) continue
          if (previous && name.startsWith("assets/")) throw new Error("A built asset conflicts with an existing asset name.")
          rollback.set(destination, previous)
          await atomicWrite(destination, bytes)
        }
        await Promise.all([local, tailnet].map(async (origin) => {
          for (const [name, digest] of Object.entries(expected)) {
            if (hash(await request(origin, name, signal)) !== digest) throw new Error("The live frontend does not match the staged build.")
          }
        }))
        return { buildHash, verifiedAt: new Date().toISOString(), url: tailnet }
      } catch (error) {
        // Restore the previous page first. Old hashed assets remain available to open tabs.
        for (const [file, previous] of [...rollback].reverse()) {
          if (previous) await atomicWrite(file, previous)
          else await rm(file, { force: true })
        }
        throw error
      } finally { finishActivation() }
    },
  }
}
