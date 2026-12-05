import React, { useEffect, useState } from "react"
import { Switch } from "radix-ui"
import { Button } from "@/components/ui/button"
import { DialogFooter } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { agentProviders } from "../../shared/agents.js"

const providers = Object.entries(agentProviders)

function ProviderIcon({ agent }) {
  return <img className="agent-icon" src={`/source-icons/${agent.icon}`} alt="" width="18" height="18" />
}

export function AgentSettings({ inbox, request, demo }) {
  const [settings, setSettings] = useState(null)
  const [draft, setDraft] = useState(null)
  const [pending, setPending] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  useEffect(() => {
    let cancelled = false
    request("agents", { inbox: inbox.id }).then((result) => {
      if (cancelled) return
      setSettings(result)
      setDraft(result.orchestrator)
    }).catch((failure) => { if (!cancelled) setError(failure.message) })
    return () => { cancelled = true }
  }, [inbox.id, request])

  async function update(key, path, method, body, saved) {
    setPending(key)
    setError("")
    setNotice("")
    try {
      const result = await request(path, { method, body, inbox: inbox.id })
      setSettings(result)
      if (saved) {
        setDraft(result.orchestrator)
        setNotice(result.orchestrator ? `Orchestrator saved for ${inbox.name}.` : `Orchestrator cleared for ${inbox.name}.`)
      }
    } catch (failure) { setError(failure.message) }
    finally { setPending("") }
  }

  if (!settings) return error ? <p role="alert" className="agent-error">{error}</p> : <p role="status" className="agent-hint">Loading agents…</p>

  const verified = providers.filter(([id]) => {
    const connection = settings.connections[id]
    return connection?.enabled && connection.checkedAt && !connection.error
  }).map(([id]) => id)
  const provider = verified.includes(draft?.provider) ? draft.provider : ""
  const current = draft?.provider === provider ? draft : { provider, mode: "new", sessionId: "" }
  const saved = settings.orchestrator
  const locked = Boolean(pending) || settings.paused

  function submit(event) {
    event.preventDefault()
    void update("save", "orchestrator", "PUT", current, true)
  }

  return <div className="agent-settings">
    <form className="field-form agent-orchestrator" onSubmit={submit}>
      <h3>Orchestrator for {inbox.name}</h3>
      {saved ? <p className="agent-current">
        <ProviderIcon agent={agentProviders[saved.provider]} />
        <strong>{agentProviders[saved.provider].name}</strong>
        <span>{saved.mode === "existing" ? "Existing session" : saved.sessionId ? "Headless session" : "New headless session"}</span>
        {!verified.includes(saved.provider) && <span className="agent-hint">Verification needed</span>}
      </p> : <p className="agent-hint">No orchestrator assigned. Approved tasks go to the queue.</p>}
      {verified.length === 0 ? <p className="agent-hint">Verify an agent to choose it for this inbox.</p> : <>
        <Select value={provider} disabled={locked} onValueChange={(value) => setDraft({ provider: value, mode: "new", sessionId: "" })}>
          <SelectTrigger aria-label="Default orchestrator" className="w-full"><SelectValue placeholder="Choose an agent" /></SelectTrigger>
          <SelectContent>{verified.map((id) => <SelectItem key={id} value={id}><ProviderIcon agent={agentProviders[id]} />{agentProviders[id].name}</SelectItem>)}</SelectContent>
        </Select>
        {provider && <>
          <fieldset className="agent-session-options" disabled={locked}>
            <legend>Session</legend>
            <label><input type="radio" name="agent-session" checked={current.mode === "new"}
              onChange={() => setDraft({ ...current, mode: "new", sessionId: "" })} /> New headless session</label>
            <label><input type="radio" name="agent-session" checked={current.mode === "existing"}
              onChange={() => setDraft({ ...current, mode: "existing" })} /> Use an existing session</label>
          </fieldset>
          {current.mode === "new" ? <p className="agent-hint">{current.sessionId ? "Messages continue this inbox’s headless session." : "Starts with your first message to the coordinator."}</p> : <label>
            Local session ID
            <Input required value={current.sessionId ?? ""} onChange={(event) => setDraft({ ...current, sessionId: event.target.value })}
              maxLength={124} spellCheck={false} autoCapitalize="off" autoComplete="off" disabled={locked} />
            <small>Use a {agentProviders[provider].runtime} session ID from this computer.</small>
          </label>}
        </>}
      </>}
      {error && <p className="agent-error" role="alert">{error}</p>}
      {notice && <p className="agent-verified" role="status">{notice}</p>}
      {(saved || provider) && <DialogFooter>
        {saved && <Button type="button" variant="ghost" disabled={locked} onClick={() => void update("clear", "orchestrator", "PUT", { provider: null }, true)}>Clear</Button>}
        {provider && <Button type="submit" disabled={locked || (current.mode === "existing" && !current.sessionId?.trim())}>Save orchestrator</Button>}
      </DialogFooter>}
    </form>
    <section className="agent-shared-settings" aria-label="Shared agent settings">
      <div><h3>Shared agent settings</h3><p className="agent-hint">Applies to all inboxes.</p></div>
      <div className="agent-master">
        <div><strong>Pause all agents</strong><p className="agent-hint">{settings.paused ? "Agent work and scheduled reviews are paused." : "Pause work and scheduled reviews while keeping your settings."}</p></div>
        <Switch.Root checked={settings.paused} disabled={Boolean(pending)} className="agent-switch" aria-label="Pause all agents"
          onCheckedChange={(paused) => void update("pause", "agents/pause", "PATCH", { paused })}>
          <Switch.Thumb className="agent-switch-thumb" />
        </Switch.Root>
      </div>
      {settings.automaticTailnetRelease != null && <div className="agent-master">
        <div><strong>Test Coop changes on Tailnet</strong><p className="agent-hint">Publish tested Coop frontend changes automatically. Server changes wait for a backend rollout.</p></div>
        <Switch.Root checked={settings.automaticTailnetRelease} disabled={Boolean(pending)} className="agent-switch" aria-label="Test Coop changes on Tailnet"
          onCheckedChange={(enabled) => void update("tailnet-preview", "agents/tailnet-preview", "PATCH", { enabled })}>
          <Switch.Thumb className="agent-switch-thumb" />
        </Switch.Root>
      </div>}
      <p className="agent-hint">{demo ? "Connections are simulated in this demo." : "Use a sign-in on the computer running coop."}</p>
      <ul className="agent-providers" aria-label="Agent connections">
        {providers.map(([id, agent]) => {
          const connection = settings.connections[id]
          const enabled = Boolean(connection?.enabled)
          const connected = verified.includes(id)
          return <li key={id} className="agent-provider">
            <div className="agent-provider-main">
              <ProviderIcon agent={agent} />
              <div><strong>{agent.name}</strong><p className={connected ? "agent-verified" : "agent-hint"} role="status">
                {connected ? "Verified" : enabled ? connection.error ? "Needs attention" : "Verification needed" : agent.runtime}
              </p></div>
            </div>
            <Switch.Root checked={enabled} disabled={locked} className="agent-switch" aria-label={`Enable ${agent.name}`}
              onCheckedChange={(checked) => void update(id, `agents/${id}`, "PATCH", { enabled: checked })}>
              <Switch.Thumb className="agent-switch-thumb" />
            </Switch.Root>
            {enabled && <div className="agent-provider-details">
              {connection.error && <p role="alert" className="agent-error">{connection.error}</p>}
              <Button type="button" variant="outline" size="sm" disabled={locked}
                aria-label={`Verify ${agent.name}`} onClick={() => void update(`verify-${id}`, `agents/${id}/verify`, "POST")}>
                {pending === `verify-${id}` ? "Verifying…" : connected ? "Verify again" : "Verify connection"}
              </Button>
            </div>}
          </li>
        })}
      </ul>
      {settings.projects?.length > 0 && <div className="agent-orchestrator">
        <h3>Codex project folders</h3>
        <p className="agent-hint">{settings.projects.map(({ name }) => name).join(" · ")}</p>
      </div>}
    </section>
  </div>
}
