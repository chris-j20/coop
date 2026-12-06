import { createHash, randomUUID } from "node:crypto"
import { constants, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { open, readdir, realpath } from "node:fs/promises"
import { join } from "node:path"
import { attachmentImages, attachmentLimits, maxAttachmentBytes, maxAttachments, maxMessageAttachmentBytes } from "../shared/attachments.js"
import { requireValue } from "./digest.js"

const idPattern = /^[0-9a-f]{64}\.(png|jpg|gif|webp|bin)$/

function imageExtension(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "png"
  if (bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "jpg"
  if (/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return "gif"
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "webp"
  return "bin"
}

export function attachmentName(value) {
  const name = typeof value === "string" ? value.split(/[\\/]/).at(-1).replace(/[\x00-\x1f\x7f]/g, "").trim() : ""
  return Array.from(name).slice(0, 180).join("") || "Attachment"
}

export function parseAttachments(input = []) {
  requireValue(Array.isArray(input) && input.length <= maxAttachments, attachmentLimits)
  let total = 0
  return input.map((file) => {
    requireValue(file && typeof file.data === "string" && file.data.length <= Math.ceil(maxAttachmentBytes / 3) * 4, attachmentLimits)
    const bytes = Buffer.from(file.data, "base64")
    requireValue(bytes.length && bytes.toString("base64") === file.data, "An attachment could not be read.")
    total += bytes.length
    requireValue(bytes.length <= maxAttachmentBytes && total <= maxMessageAttachmentBytes, attachmentLimits)
    const extension = imageExtension(bytes)
    const meta = { id: createHash("sha256").update(bytes).digest("hex") + "." + extension, name: attachmentName(file.name),
      size: bytes.length, type: attachmentImages[extension] || "application/octet-stream" }
    return { meta, bytes }
  })
}

export function saveAttachments(directory, entries) {
  if (!entries.length) return
  const folder = join(directory, "attachments")
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  for (const { meta, bytes } of entries) {
    const destination = join(folder, meta.id)
    if (existsSync(destination)) continue
    const temporary = join(folder, "." + randomUUID())
    try {
      writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600 })
      renameSync(temporary, destination)
    } finally { rmSync(temporary, { force: true }) }
  }
}

export async function saveRunAttachments(directory, output) {
  if (await realpath(output) !== output) return { files: [], skipped: 1 }
  const entries = await readdir(output, { withFileTypes: true })
  const uploads = []
  let total = 0
  let skipped = 0
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue
    if (!entry.isFile() || uploads.length >= maxAttachments) {
      skipped++
      continue
    }
    try {
      const handle = await open(join(output, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > maxAttachmentBytes || total + stat.size > maxMessageAttachmentBytes) {
          skipped++
          continue
        }
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(stat.size + 1))
        if (bytesRead !== stat.size) {
          skipped++
          continue
        }
        uploads.push({ name: entry.name, data: buffer.subarray(0, bytesRead).toString("base64") })
        total += bytesRead
      } finally { await handle.close() }
    } catch { skipped++ }
  }
  const files = parseAttachments(uploads)
  saveAttachments(directory, files)
  return { files: files.map(({ meta }) => meta), skipped }
}

export function serveAttachment(directory, req, res, next) {
  const match = idPattern.exec(req.params.id)
  if (!match) return res.sendStatus(404)
  const type = attachmentImages[match[1]]
  if (!type || req.query.download === "1") res.attachment(attachmentName(req.query.name)).type("application/octet-stream")
  else res.type(type)
  res.sendFile(req.params.id, { root: join(directory, "attachments") }, (error) => { if (error && !res.headersSent) next(error) })
}
