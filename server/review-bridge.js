import { randomUUID } from "node:crypto"
import { lstatSync, mkdirSync, readdirSync, unlinkSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { readJson, writeJson } from "./store.js"

const prefix = /^request-([a-f0-9-]{36})\.json$/
const receipt = /^response-[a-f0-9-]{36}\.json$/
const timeout = 45_000
const staleAt = 20 * 60_000

function privateDirectory(directory) {
  if (typeof directory !== "string" || !isAbsolute(directory)) throw new Error("Use an absolute review worker directory.")
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const stat = lstatSync(directory)
  if (!stat.isDirectory() || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error("Use a review worker directory owned by this user with mode 0700.")
  }
  return directory
}

function remove(path) {
  try { unlinkSync(path) } catch (error) { if (error.code !== "ENOENT") throw error }
}

export function pollReviewBridge(configFile, handle) {
  const config = readJson(configFile, null)
  if (!config) return
  const directory = privateDirectory(config.directory)
  for (const file of readdirSync(directory)) {
    const match = prefix.exec(file)
    if (!match && !receipt.test(file)) continue
    const path = join(directory, file)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat || !stat.isFile() || (stat.mode & 0o077)) continue
    if (Date.now() - stat.mtimeMs > staleAt) { remove(path); continue }
    if (!match) continue
    const response = join(directory, `response-${match[1]}.json`)
    if (!lstatSync(response, { throwIfNoEntry: false })) {
      let result
      try {
        if (Date.now() - stat.mtimeMs > timeout) throw new Error("The review worker request expired.")
        if (stat.size > 8 * 1024 * 1024) throw new Error("The source review report exceeds 8 MB.")
        result = { value: handle(readJson(path)) }
      } catch (error) {
        result = { error: error.status === 400 ? error.message : "Coop could not process this review worker request." }
      }
      writeJson(response, result)
    }
    remove(path)
  }
}

export async function callReviewBridge(directory, input) {
  privateDirectory(directory)
  const id = randomUUID()
  const request = join(directory, `request-${id}.json`)
  const response = join(directory, `response-${id}.json`)
  writeJson(request, input)
  try {
    const deadline = Date.now() + timeout
    do {
      const reply = readJson(response, null)
      if (reply?.error) throw new Error(reply.error)
      if (reply) return reply.value
      await delay(400)
    } while (Date.now() < deadline)
    throw new Error("Coop did not answer its local review worker.")
  } finally {
    remove(request)
    remove(response)
  }
}
