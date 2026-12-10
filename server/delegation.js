import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, isAbsolute, join, parse } from "node:path"
import { runAgentTurn, runCodexWork } from "./agents.js"
import { saveRunAttachments } from "./attachments.js"
import { attachmentLimits } from "../shared/attachments.js"
import { now } from "./digest.js"
import { queueBrowserTask } from "./browser-tasks.js"
import { coopSourceFingerprints, explicitlyRequestsTailnetRelease } from "./tailnet-release.js"

function isGitCheckout(path) {
  const marker = join(path, ".git")
  const info = statSync(marker)
  return info.isDirectory() ? statSync(join(marker, "HEAD")).isFile()
    : info.isFile() && readFileSync(marker, "utf8").startsWith("gitdir: ")
}

function visibleDirectories(path) {
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => join(path, entry.name))
}

export function loadProjects(directory, checkout, repositories = process.env.COOP_REPOSITORIES_DIR ?? join(homedir(), "Repositories")) {
  const projects = new Map()
  const file = process.env.COOP_PROJECTS_FILE || join(directory, "projects.json")
  try {
    const input = JSON.parse(readFileSync(file, "utf8"))
    for (const [id, entry] of Object.entries(input)) {
      const { name, path, description } = entry ?? {}
      try {
        if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || typeof name !== "string" || !name.trim() || typeof path !== "string" || !isAbsolute(path)) throw new Error()
        const cwd = realpathSync(path)
        if (cwd === parse(cwd).root || !statSync(cwd).isDirectory()) throw new Error()
        projects.set(id, { id, name, checkoutName: basename(cwd), path: cwd, description, configured: true })
      } catch {
        console.error(`Invalid coop project: ${id}`)
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Could not read the coop project registry.")
  }

  const knownPaths = new Set([...projects.values()].map(({ path }) => path))
  function discover(path) {
    try {
      const cwd = realpathSync(path)
      if (cwd === parse(cwd).root || !isGitCheckout(cwd)) return false
      if (knownPaths.has(cwd)) return true
      const checkoutName = basename(cwd)
      const id = checkoutName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
      if (!id || projects.has(id)) return true
      projects.set(id, { id, name: checkoutName, checkoutName, path: cwd })
      knownPaths.add(cwd)
      return true
    } catch {
      return false
    }
  }
  if (checkout) discover(checkout)
  if (repositories && isAbsolute(repositories)) {
    try {
      const groups = visibleDirectories(repositories).filter((path) => !discover(path))
      for (const group of groups) {
        try {
          for (const path of visibleDirectories(group)) discover(path)
        } catch {}
      }
    } catch (error) {
      if (error.code !== "ENOENT") console.error("Could not scan the coop repositories directory.")
    }
  }
  return projects
}

const routeSchema = {
  type: "object", additionalProperties: false, required: ["route", "projectId", "note", "readOriginal"],
  properties: { route: { type: "string", enum: ["project", "tailnet-release", "subagent", "browser", "direct", "clarify", "queue"] },
    projectId: { type: "string" }, note: { type: "string" }, readOriginal: { type: "boolean" } },
}

export function delegationPrompt(action, context, projects, tailnetRelease) {
  const normalize = (value) => (value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
  const references = ` ${normalize([action.title, action.body, context.itemTitle, context.folder, context.request].filter(Boolean).join("\n"))} `
  const candidates = [...projects.values()].filter((project) => project.path === tailnetRelease?.checkout || project.configured || [project.id, project.name, project.checkoutName].some((value) => {
    const name = normalize(value)
    return name && references.includes(` ${name} `)
  }))
  const targets = candidates.map(({ id, name, checkoutName, description }) => ({ id, name, checkoutName, description }))
  const releaseProject = tailnetRelease && candidates.find(({ path }) => path === tailnetRelease.checkout)
  return { candidates, prompt: `You are Coop's orchestrator. Route this one approved task. Do not execute any tools. Return one structured decision.
${releaseProject ? `Choose tailnet-release with project ID ${JSON.stringify(releaseProject.id)} for an explicit request to deploy this running Coop frontend to its existing Tailnet service. This includes combined requests to implement a frontend change and deploy it. The project worker implements the requested change, if any, then prepares and hands back the build. If another app, a backend restart, an external release, or conditions not met by running the build and tests are requested, use clarify and explain the limitation.` : "The tailnet-release route is unavailable for this request."}
For repository work, choose project and use exactly one available project ID. Match the repository name, checkout name, or ID. The item and its folder are context. For repository work with no explicit target, use the matching project named by the item's folder when it identifies one. An explicit work target overrides the folder.
Choose the repository where the actual work belongs. A repository mentioned as an example, read-only fixture, or reference does not make this a cross-project change. For example, fixing an issue in the dashboard using the sample app as a test case is work in the dashboard. Ask to split the task only if it actually requires changes in multiple repositories. If you still cannot identify one available target, choose clarify and ask a specific question. Never guess a path.
For a project or subagent task, set readOriginal to true when the approved task depends on identifying facts from an explicitly linked record or the item's original source and the approved task does not already give those facts. For example, fixing the specific dependency alert named in a digest requires reading that digest first if the package and version are missing. Saved item text may be a preview. Keep the project or subagent route for the work itself. Set readOriginal to false for other tasks.
${context.browserAvailable ? "For a read-only investigation in a signed-in website, such as inspecting a Firebase Crashlytics report, choose browser. The Chrome agent uses the inbox’s browser guidance. Choose queue for sending messages or making other external changes." : "Choose queue for tasks that require a connected account or external changes."}
For substantive investigation, scripting, or long-running work outside a project that does not require a signed-in website, choose subagent. Choose queue for work requiring permissions beyond the available agents. Choose direct only if the simple one-off request can be completed from the supplied text, and give the actual result in note. Never claim work happened if no action ran. If the task requires a person, choose clarify and say what they need to do. Use an empty projectId unless selecting project or tailnet-release.
Available projects: ${JSON.stringify(targets)}
Item and routing context: ${JSON.stringify(context)}
Approved task: ${JSON.stringify({ title: action.title, body: action.body })}` }
}

const add = (events, type, text, id) => [...events.slice(-59), { at: now(), type, text: text.slice(0, 6000), id }]

export async function activateStagedRelease({ actionId, release, signal, update, tailnetRelease, followUp = false }) {
  update((current) => ({ ...current, delegation: { ...current.delegation,
    events: add(current.delegation.events, "handoff", "Coop handed activation to its Tailnet release worker") } }))
  let deployed, result
  try {
    deployed = await tailnetRelease.activate(actionId, release, signal)
    result = "Deployed and verified on Tailnet."
  } catch (error) {
    if (error.code === "COOP_BUILD_STALE") {
      release = { ...release, status: "rebuild-required" }
      result = error.message
    } else result = "Awaiting deploy. " + (signal.aborted ? "Agent work was paused." : error.message)
  }
  const finishedAt = now()
  const status = deployed ? "done" : "needs-review"
  if (followUp) {
    const resolution = deployed && { ...deployed, status: "deployed", at: finishedAt, actor: "coop" }
    return update((current) => ({ ...current, status: "needs-review", delegation: { ...current.delegation,
      release: { ...current.delegation.release, deploying: false, ...(resolution ? { resolution, error: null }
        : { error: result.slice(0, 500), rebuildRequired: release.status === "rebuild-required" }) },
      events: add(current.delegation.events, "handoff", result) } }))
  }
  update((current) => ({ ...current, status, finishedAt, result: result.slice(0, 500), delegation: { ...current.delegation,
    finishedAt, outcome: status, release: deployed ? { ...deployed, status: "deployed" } : release,
    events: add(current.delegation.events, "handoff", result) } }))
}

export async function delegateAction({ action, context = {}, source, readSource, provider, projects, codexReady, signal, update, demo, tailnetRelease, automaticTailnetRelease, attachmentDirectory }) {
  const progress = (change, type, text, id, findings) => update((current) => ({ ...current, delegation: { ...current.delegation, ...change,
    events: add(current.delegation.events, type, text, id) } }), findings)
  const finish = (status, result, { findings, ...extra } = {}) => update((current) => {
    const finishedAt = now()
    return { ...current, status, result, finishedAt, delegation: { ...current.delegation, finishedAt, outcome: status, ...extra } }
  }, findings)
  let started = false
  try {
    const releaseRequested = explicitlyRequestsTailnetRelease(context.request ?? (context.approvedProposal ? action.title : ""))
    const { prompt, candidates } = delegationPrompt(action, context, projects, releaseRequested ? tailnetRelease : null)
    const route = demo ? { route: "direct", note: "Demo task recorded." }
      : (await runAgentTurn({ provider, sessionId: null }, prompt, routeSchema, signal)).response
    signal.throwIfAborted()
    if (route.route === "browser" && context.browserAvailable) return update(queueBrowserTask)
    if (route.route === "queue" || route.route === "browser") {
      progress({ route: "queue" }, "handoff", "Coop routed this to the agent queue")
      return update((current) => ({ ...current, status: action.delegation.queuedStatus ?? "approved" }))
    }
    if (route.route === "direct") {
      progress({ route: "direct" }, "handoff", "Handled by the orchestrator")
      return finish("done", route.note)
    }
    if (route.route === "clarify") return finish("needs-review", route.note || "Coop needs a clearer project or task scope.", { retryable: true })
    const deploying = route.route === "tailnet-release"
    const project = (deploying || route.route === "project") && candidates.find(({ id }) => id === route.projectId)
    if (deploying && (!releaseRequested || !tailnetRelease || project?.path !== tailnetRelease.checkout)) {
      return finish("needs-review", "Coop Tailnet releases require an explicit request to deploy this frontend.", { retryable: true })
    }
    if ((!project && route.route !== "subagent") || !codexReady()) {
      return finish("needs-review", project || route.route === "subagent"
        ? "Enable and verify ChatGPT in Agents to run this task with Codex." : "Coop couldn’t match this task to a local project.", { retryable: true })
    }
    let evidence
    if (route.readOriginal) {
      if (!source) return finish("needs-review", "Coop couldn’t identify the exact original source. Add its link or the relevant source text to the task and try again.", { retryable: true })
      if (!source.source) return finish("needs-review", "Coop can’t read the linked record through this inbox’s connected sources. Add the relevant source text to the task and try again.", { retryable: true })
      progress({}, "handoff", "Checking the original source before handing off to Codex")
      const { result, retryable } = await readSource({ title: action.title, body: action.body, itemTitle: context.itemTitle, source: source.source, sourceUrl: source.url }, signal)
      signal.throwIfAborted()
      if (retryable) return finish("needs-review", `Coop couldn’t verify the full original source for this task. ${result}`, { retryable: true })
      evidence = { url: source.url, verifiedDetails: result }
    }
    const scratch = project ? null : await mkdtemp(join(tmpdir(), "coop-subagent-"))
    try {
      const cwd = await realpath(project ? project.path : scratch)
      if (project && (cwd !== project.path || !statSync(cwd).isDirectory() || (!project.configured && !isGitCheckout(cwd)))) {
        throw new Error("This project’s local folder changed. Try again.")
      }
      const automatic = !deploying && project && automaticTailnetRelease?.() && cwd === tailnetRelease?.checkout
      const before = automatic ? await coopSourceFingerprints(cwd) : null
      const staging = deploying || automatic ? { ...await tailnetRelease.prepare(action.id), automatic } : null
      const output = scratch && attachmentDirectory ? join(cwd, "deliverables") : null
      if (output) await mkdir(output, { mode: 0o700 })
      progress(project ? { route: "project", project: project.name } : { route: "subagent" }, "handoff",
        project ? `Handing off to Codex in ${project.name}` : "Coop handed the task to Codex")
      const result = await runCodexWork({ cwd, title: action.title || "Coop task", body: action.body, evidence, project: Boolean(project), staging, output, signal,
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
      const after = automatic ? await coopSourceFingerprints(cwd) : null
      if (after && (after.backend !== before.backend || (after.frontend !== before.frontend && !await tailnetRelease.backendIsCurrent(after.backend)))) {
        return finish("needs-review", "Awaiting backend deploy. Coop’s current server code needs a supervised rollout before testing on Tailnet.",
          { durationMs: result.durationMs, findings: result.findings, release: { status: "awaiting-backend-deploy" } })
      }
      if (staging && (!automatic || (automaticTailnetRelease() && after.frontend !== before.frontend))) {
        signal.throwIfAborted()
        const receipt = await tailnetRelease.handoff(action.id, { requireSource: true })
        const release = { status: "awaiting-deploy", buildHash: receipt.buildHash, source: receipt.source, url: tailnetRelease.tailnet }
        progress({ release, durationMs: result.durationMs }, "handoff", "Build handed back to Coop · Awaiting deploy", undefined, result.findings)
        return await activateStagedRelease({ actionId: action.id, release, signal, update, tailnetRelease })
      }
      let artifacts, artifactNote
      if (output) {
        try {
          const { files, skipped } = await saveRunAttachments(attachmentDirectory, output)
          artifacts = files.length ? files : undefined
          if (skipped) artifactNote = "Some output files could not be attached. " + attachmentLimits
        } catch { artifactNote = "Coop couldn’t save the output attachments." }
      }
      finish("needs-review", "Codex finished its turn. Review the result below.", { durationMs: result.durationMs, findings: result.findings,
        ...(artifacts && { artifacts }), ...(artifactNote && { artifactNote }) })
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {})
    }
  } catch (error) {
    finish("needs-review", (signal.aborted ? "Agent work paused." : error.message).slice(0, 500), { retryable: !started })
  }
}
