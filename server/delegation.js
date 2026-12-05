import { readFileSync, statSync } from "node:fs"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join, parse } from "node:path"
import { runAgentTurn, runCodexWork } from "./agents.js"
import { now } from "./digest.js"

const runningProjects = new Set()

export function loadProjects(directory) {
  const file = process.env.COOP_PROJECTS_FILE || join(directory, "projects.json")
  try {
    const input = JSON.parse(readFileSync(file, "utf8"))
    return new Map(Object.entries(input).map(([id, { name, path, description }]) => {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || !name?.trim() || !isAbsolute(path) || path === parse(path).root || !statSync(path).isDirectory()) {
        throw new Error(`Invalid coop project: ${id}`)
      }
      return [id, { id, name, path, description }]
    }))
  } catch (error) {
    if (error.code === "ENOENT" && error.path === file) return new Map()
    console.error("Could not load coop projects:", error.message)
    return new Map()
  }
}

const routeSchema = {
  type: "object", additionalProperties: false, required: ["route", "projectId", "note"],
  properties: { route: { type: "string", enum: ["project", "subagent", "direct", "clarify", "queue"] },
    projectId: { type: "string" }, note: { type: "string" } },
}

export async function delegateAction({ action, provider, projects, codexReady, signal, update, demo }) {
  const add = (events, type, text, id) => [...events.slice(-59), { at: now(), type, text: text.slice(0, 6000), id }]
  const progress = (change, type, text, id) => update((current) => ({ ...current, delegation: { ...current.delegation, ...change,
    events: add(current.delegation.events, type, text, id) } }))
  const finish = (status, result, extra = {}) => update((current) => {
    const finishedAt = now()
    return { ...current, status, result, finishedAt, delegation: { ...current.delegation, finishedAt, outcome: status, ...extra } }
  })
  let started = false
  try {
    const targets = [...projects.values()].map(({ id, name, description }) => ({ id, name, description }))
    const prompt = `You are coop's orchestrator. Route this one approved task. Do not execute any tools. Return one structured decision.
For work on a repository or named project folder, choose project and use exactly one matching project ID from the registered projects. If you cannot identify a single registered folder with confidence, choose clarify and ask a specific question. Never guess a path. If a task spans more than one project, ask to split it.
For substantive investigation, scripting, or long-running work outside a project, choose subagent. Choose queue only for sending external messages, tasks requiring a connected inbox or browser account, or work requiring permissions beyond a local sandbox. Choose direct only if the simple one-off request can be completed from the supplied text, and give the actual result in note. Never claim work happened if no action ran. If the task requires a person, choose clarify and say what they need to do. Use an empty projectId unless selecting project.
Registered projects: ${JSON.stringify(targets)}
Approved task: ${JSON.stringify({ title: action.title, body: action.body })}`
    const route = demo ? { route: "direct", note: "Demo task recorded." }
      : (await runAgentTurn({ provider, sessionId: null }, prompt, routeSchema, signal)).response
    signal.throwIfAborted()
    if (route.route === "queue") {
      progress({ route: "queue" }, "handoff", "Coop routed this to the agent queue")
      return update((current) => ({ ...current, status: "approved" }))
    }
    if (route.route === "direct") {
      progress({ route: "direct" }, "handoff", "Handled by the orchestrator")
      return finish("done", route.note)
    }
    if (route.route === "clarify") return finish("needs-review", route.note || "Coop needs a clearer project or task scope.", { retryable: true })
    const project = route.route === "project" && projects.get(route.projectId)
    if ((!project && route.route !== "subagent") || !codexReady()) {
      return finish("needs-review", project || route.route === "subagent"
        ? "Enable and verify ChatGPT in Agents to run this task with Codex." : "Coop couldn’t identify a registered project folder.", { retryable: true })
    }
    const scratch = project ? null : await mkdtemp(join(tmpdir(), "coop-subagent-"))
    let reserved
    try {
      const cwd = await realpath(project ? project.path : scratch)
      if (project && (!isAbsolute(cwd) || cwd === parse(cwd).root)) throw new Error("Invalid local project directory.")
      if (project && runningProjects.has(cwd)) return finish("needs-review", `${project.name} already has an active Coop task. Try again once it finishes.`, { retryable: true })
      if (project) runningProjects.add(reserved = cwd)
      progress(project ? { route: "project", project: project.name } : { route: "subagent" }, "handoff",
        project ? `Handing off to Codex in ${project.name}` : "Coop requested a Codex subagent")
      const result = await runCodexWork({ cwd, title: action.title || "Coop task", body: action.body, project: Boolean(project), signal,
        onThread(threadId) {
          started = true
          progress({ threadId }, "thread", `Opened a Codex thread in ${project.name}`)
        },
        onTurn(turnId) {
          started = true
          progress({ turnId, startedAt: now() }, "working", project ? `Codex working in ${project.name}` : "Codex working in a scratch folder")
        },
        onActivity(type, text, id) { progress({}, type, text, id) },
      })
      if (result.status !== "completed") throw new Error(signal.aborted ? "Agent work paused." : "The Codex turn ended before completion.")
      finish("needs-review", "Codex finished its turn. Review the result below.", { durationMs: result.durationMs })
    } finally {
      if (reserved) runningProjects.delete(reserved)
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {})
    }
  } catch (error) {
    finish("needs-review", (signal.aborted ? "Agent work paused." : error.message).slice(0, 500), { retryable: !started })
  }
}
