import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync, renameSync, realpathSync, unlinkSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { backfillUnread, trackUnread } from "./unread.js"

const checkout = fileURLToPath(new URL("..", import.meta.url))

export const emptyDigest = () => ({ items: [], queue: [], settings: { days: 60, minutes: 30 }, scans: {} })

function contains(parent, child) {
  const path = relative(parent, child)
  return path === "" || (!path.startsWith("..") && !isAbsolute(path))
}

export function externalDirectory(input) {
  const path = resolve(input)
  if (contains(checkout, path)) throw new Error("Choose a directory outside the source checkout.")
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const actual = realpathSync(path)
  if (contains(realpathSync(checkout), actual)) throw new Error("Choose a directory outside the source checkout.")
  return actual
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch (error) {
    if (error.code === "ENOENT") return fallback
    throw error
  }
}

export function writeJson(file, value) {
  const temporary = join(dirname(file), "." + randomUUID() + ".tmp")
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" })
    renameSync(temporary, file)
  } finally {
    try { unlinkSync(temporary) } catch (error) { if (error.code !== "ENOENT") throw error }
  }
}

export function openStore(directory, seed = {}) {
  const folder = externalDirectory(directory)
  const file = join(folder, "digest.json")
  // Share the lock with Codigest so both apps cannot open the same dataset.
  const lock = join(folder, ".codigest.lock")
  const git = (...args) => execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

  let root
  try { root = git("rev-parse", "--show-toplevel") } catch (error) {
    if (error.status !== 128) throw error
    git("init", "-q")
    root = folder
  }
  if (realpathSync(root) !== folder || git("remote")) throw new Error("The dataset needs its own Git repository with no remote.")
  try { writeFileSync(lock, String(process.pid), { mode: 0o600, flag: "wx" }) } catch (error) {
    if (error.code !== "EEXIST") throw error
    throw new Error("The dataset is locked. Check the PID in .codigest.lock before restarting.")
  }
  const close = () => { try { unlinkSync(lock) } catch (error) { if (error.code !== "ENOENT") throw error } }
  try {
    let value = readJson(file, { ...emptyDigest(), ...seed })
    const save = (next, message) => {
      if (git("remote")) throw new Error("Remove the dataset Git remote before saving.")
      const tracked = trackUnread(value, next)
      writeJson(file, tracked)
      value = tracked
      git("add", "--", "digest.json")
      if (git("diff", "--cached", "--name-only", "--", "digest.json")) {
        git("-c", "user.name=coop", "-c", "user.email=coop@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=" + join(folder, ".git", "coop-no-hooks"), "commit", "-qm", message, "--", "digest.json")
      }
      return tracked
    }
    save(backfillUnread(value), "Initialize digest")
    return { folder, get: () => value, save, close }
  } catch (error) {
    close()
    throw error
  }
}
