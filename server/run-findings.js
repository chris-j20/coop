export const runFindingsSchema = {
  type: "array",
  items: { type: "object", additionalProperties: false, required: ["text", "url"],
    properties: { text: { type: "string" }, url: { type: "string" } } },
}

export const runFindingsPrompt = "Report up to five concise findings that add evidence to the item. Pair each finding with the HTTPS link you verified that supports it. Use the most specific source link you have. Describe open questions as unresolved and omit any finding you cannot cite. Keep the full outcome in your report."

export function findingsFromRunMessage(message) {
  const lines = message?.split(/\r?\n/) ?? []
  const heading = lines.findLastIndex((line) => line.trim() === "## Sourced findings")
  if (heading === -1) return []
  const findings = []
  for (const line of lines.slice(heading + 1)) {
    if (!line.trim() && !findings.length) continue
    const match = /^- (.+?) \[Source\]\((https:\/\/\S+)\)\s*$/.exec(line.trim())
    if (!match || findings.length >= 5) break
    findings.push({ text: match[1], url: match[2] })
  }
  return findings
}
