# Coop

<img src="public/coop.svg" width="64" height="64" alt="">

Coop brings messages, commitments, and tasks into one local inbox. Use Codex or Claude to review sources, draft replies, and hand off approved work. Each item keeps the original request, evidence, and run history together so you can see what happened and what still needs attention.

Give each inbox its own sources and review schedule, and pair Chrome for read-only investigations in signed-in apps. Review the results in the item, including private file downloads and images you can open in Coop’s gallery.

## Screenshots

All screenshots use fictional data.

| Desktop inbox and item | Mobile inbox | Mobile item |
| --- | --- | --- |
| <a href="docs/screenshots/coop-inbox-items.png"><img src="docs/screenshots/coop-inbox-items.png" width="540" alt="Coop inbox and the selected pilot item, with its findings and proposed tasks"></a> | <a href="docs/screenshots/coop-mobile-inbox.png"><img src="docs/screenshots/coop-mobile-inbox.png" width="170" alt="Coop mobile inbox grouped by urgency and action status"></a> | <a href="docs/screenshots/coop-mobile-item.png"><img src="docs/screenshots/coop-mobile-item.png" width="170" alt="Coop mobile item with the original message and investigation"></a> |

| Desktop agent chat | Mobile agent chat |
| --- | --- |
| <a href="docs/screenshots/coop-agent-chat.png"><img src="docs/screenshots/coop-agent-chat.png" width="700" alt="Coop agent chat about the pilot blockers and a draft customer update"></a> | <a href="docs/screenshots/coop-mobile-agent-chat.png"><img src="docs/screenshots/coop-mobile-agent-chat.png" width="200" alt="The same Coop agent chat in the mobile layout"></a> |

## Run locally

You need Node.js 22.12 or newer and Git.

```sh
npm ci
npm run demo
```

Open [the demo](http://127.0.0.1:4358). It uses a fresh temporary Git dataset populated with fictional messages. Running the demo queue simulates outcomes.

For a real instance build and start the local server.

```sh
npm run build
npm start
```

Open [Coop](http://127.0.0.1:4357). Use **Request review** to flag an initial pass for your agent. The default lookback is 60 days and the default review cadence is 30 minutes. Change both in Settings. The HTTP server needs to be running while agents submit work.

Use the inbox switcher at the top left to create or switch inboxes. The default inbox is **Personal**. Each inbox has its own items, queue, history, saved guidance and review settings in the private local dataset.

Use **Settings → Inboxes** to manage folders. To move a folder with its contents and subfolders, choose **Edit** beside it and change its **Parent folder**. To move an item, open it and choose **Move**, then select the destination inbox and folder. In the main Inbox composer, ask Coop to add a task, request a review, correct an item, or dismiss it. **Activity** shows recent reviews, handoffs, and manual changes across the current view.

## Connect Coside todos

Coside can connect to a selected Coop inbox over localhost. Tasks added in
Coside appear together under one Coop item per chat and can be approved
individually. Marking the item done completes its linked todos. Marking all
linked todos done in Coside closes the item when it has no other open work.
Set `COOP_COSIDE_WEB_URL` to Coside’s web origin so **View in Coside** opens
the linked chat on the device you’re using.

## Migrate from Codigest

Coop can open a copy of your Codigest dataset, including its inboxes, items, drafts, queue, and local Git history. The original stays available as a backup.

1. Stop Codigest and Coop. Pause any Codigest review jobs or workers before switching them over.
2. From the Coop checkout, after installing dependencies and building, copy the data to a fresh directory outside both source checkouts. If `CODIGEST_DATA_DIR` is set in Codigest's service setup, use that path for `codigest_data`. If Coop already has data, choose a different destination. The copy does not merge datasets.

   ```sh
   codigest_data="${CODIGEST_DATA_DIR:-$HOME/.local/share/codigest/data}"
   coop_data="${COOP_DATA_DIR:-$HOME/.local/share/coop/data}"
   if [ ! -f "$codigest_data/digest.json" ] || [ -e "$codigest_data/.codigest.lock" ]; then
     printf '%s\n' 'Check the Codigest data path and make sure Codigest has stopped.' >&2
   elif [ -e "$coop_data" ] || [ -L "$coop_data" ]; then
     printf '%s\n' 'Choose a fresh destination for the Coop copy.' >&2
   else
     mkdir -p "$(dirname "$coop_data")" && cp -pR "$codigest_data" "$coop_data" &&
       COOP_DATA_DIR="$coop_data" npm start
   fi
   ```

3. Open Coop and check your inboxes and outstanding work. Keep the copied dataset in its own local Git repository with no remotes. If you chose a custom destination, set `COOP_DATA_DIR` in the service that starts Coop. Review **Settings → Sources**, **Agents**, and **Reviews** before enabling jobs again. Update any worker you keep to use Coop's CLI and `COOP_INBOX`.

## Connect agents

Open **Settings → Agents** to enable ChatGPT or Claude and verify the local connection. Sign in on the computer running Coop with `codex login` for ChatGPT or `claude auth login` for Claude Code. Use `COOP_CODEX_BIN` or `COOP_CLAUDE_BIN` if Coop needs a specific CLI executable.

**Pause all agents** stops Coop’s coordinator turns, new job claims, and automatic review requests while keeping provider connections, sources, and schedules saved. Review workers can check `agentsPaused` in the CLI work response before beginning a scan.

Choose a verified provider as the inbox’s orchestrator. **New headless session** starts with your first message to the coordinator. **Use an existing session** checks the ID against the runtime’s local history. Use a Codex thread ID or Claude Code session UUID from the server computer. **Message thread** sends the selected item’s context to that coordinator for a reply or a local update such as completing a task, updating its instructions, or recording activity.

For approved tasks, the orchestrator chooses a project thread, a Codex subagent, or a simple direct response. Work requiring a connected source can go to the review or agent queue. The item history shows the handoff, agent messages, and elapsed time. After a Codex turn, review the result before marking the task done.

Coop discovers local Git checkouts directly under `~/Repositories` or inside one level of grouping folders. It also includes its own checkout when run from source. Set `COOP_REPOSITORIES_DIR` to change the discovery directory, or to an empty value to skip scanning it. Name the repository in a development request or put the item in a folder named for the project. An explicit work target takes precedence over the folder. Codex work threads can search public documentation and read relevant local repositories for reference. Project edits stay in the assigned checkout.

For a running Coop instance with one Tailnet host in `COOP_ALLOWED_HOSTS`, ask Coop to “Deploy the Coop frontend to Tailnet,” or include “and deploy it to Tailnet” in a frontend change request. The project worker prepares a tested frontend build, then the release worker activates it on the existing instance. A finished run with a staged release still pending has an **Awaiting deploy** task beneath it. Use **Deploy** to publish and verify the staged build, **Done** to record a deployment you completed, or **Dismiss** to close the task. A failed verification restores the previous frontend. Backend releases require a separate rollout.

Enable **Settings → Agents → Test Coop changes on Tailnet** to make that handoff automatic for local development of Coop. Read-only work finishes normally. A change to the backend or its shared code shows **Awaiting backend deploy** so you can see when a supervised rollout is still needed.

Multiple Codex threads can work in the same checkout. They share the working tree. Coop publishes one Tailnet build at a time and checks that the staged build still matches the checkout before publishing it.

For other locations or a custom project name, add `projects.json` to the private Coop data directory or set `COOP_PROJECTS_FILE`. Each key is a project ID. Each entry provides a display name, absolute folder path, and optional description. Configured projects take precedence over discovered checkouts. Start Codex Desktop and add the same folders as local projects to group the new threads in its sidebar. Verify ChatGPT in **Settings → Agents** to let Coop start Codex threads and subagents.

```json
{
  "studio": { "name": "Studio", "path": "/absolute/path/to/studio", "description": "The studio app and its test suite" }
}
```

## Give your agent the workflow

Use **Settings → Sources** to choose apps and save source-specific advice for each inbox. Keep access credentials in the agent’s integrations. Existing agent configuration supplies coverage until sources are saved in Coop.

Coop schedules reviews for each inbox in **Settings → Reviews**. Use **Enable sync windows** to set when automatic reviews can start. The default window covers all days from 00:00 to 24:00. Select the days that share a window and set its hours in 30-minute steps. Unchecked days have no scheduled hours. **Create rule** appears when there are unassigned days. Windows use the time zone of the computer running Coop, and manual review requests can start outside those hours.

Set the inbox’s Chrome profile and account instructions in **Settings → Sources → Chrome access**. These instructions apply to both source reviews and Chrome investigations. Source advice still applies when reviewing that specific app. Use a local browser-capable agent as the worker. It can poll `COOP_INBOX=<inbox-id> node server/cli.js claim-scan` and check the claimed source using the returned Chrome guidance, source advice, lookback, and outstanding items. A `null` claim means there is no review ready for that inbox.

Send a completed claim and its findings to `COOP_INBOX=<same-inbox-id> node server/cli.js finish-scan`. Pass JSON with `claimId`, `success`, `summary`, and optional `items` in the ingest format below. Report access gaps with `success: false`. **Activity** shows when the agent starts and finishes a source review, any access gaps, and the time since each source's last successful check. An interrupted claim expires and becomes available to a worker again. Keep sync read-only in the source apps. Review can prepare a proposal in Coop for separate approval.

For sandboxed workers on the same Mac, Coop supports a private directory for claim and finish requests. Put `{"directory":"/absolute/path/to/private-review-worker"}` in a sibling of the data directory named `<data-directory>.review-worker.json`. Use a directory owned by your user with mode 0700 that the worker can write. Set `COOP_REVIEW_BRIDGE` to that path when calling the CLI. In this mode, `claim-scan` picks the oldest eligible review across inboxes. Set `COOP_INBOX` to the inbox in that claim when calling `finish-scan`.

Approved read-only Chrome investigations start as soon as the inbox’s paired browser is available. Open local Coop or its HTTPS Tailnet address, choose the inbox, and go to **Settings → Sources → Chrome access → Playwright setup**. Use **Install extension** to add the Playwright Extension in the chosen Chrome profile. Enter the profile, copy its token from the extension’s **Manage clients** page, and paste it into **Playwright connection token**. **Pair Chrome** saves the profile once it verifies the connection. Verify ChatGPT in **Settings → Agents** so Coop can launch the investigation. Coop stores the token privately on the computer running the inbox and returns the result to the assigned task for review.

A scheduled job can run `COOP_INBOX=<inbox-id> node server/cli.js sync-sources` to pick up a pending review or start one when due. The worker checks sources one at a time in the paired Chrome profile and records coverage and access gaps in **Activity**. It uses navigation and snapshots. Verify completion with `node server/cli.js state`. Run `node server/cli.js sync-sources --now` for an immediate full review or pass a source name such as `outlook` for one enabled source. External review workers can continue to use `claim-scan` and `finish-scan`.

`node server/cli.js work` also returns the selected inbox, review request, lookback, outstanding items, replies awaiting review, saved guidance, manual notes awaiting enrichment, and count of actions released for execution. Existing review workers can continue to use it.

The work response includes `sourceCoverage`. When configured, review only enabled sources and follow their advice. The review worker reports what it checked and any access gaps. When you ask **Message thread** to check an original thread, Coop runs a read-only investigation through the paired Chrome profile and posts the result in the item’s run history. If it can’t identify the original thread, it asks you to paste the link. Chrome investigations and other completed agent runs add new findings with source links to the item’s **Investigation** section.

The work response also lists the current inbox's `folders`. Include the matching `folderId` when ingesting a reviewed item. Omit it when the correct folder is unclear. A move made from the app takes precedence over later reviews.

Run `node server/cli.js inboxes` to find the inbox IDs. Set `COOP_INBOX` for every command in each worker so its reads and writes target the same inbox. The CLI defaults to `personal`, independent of the inbox open in the browser.

```sh
export COOP_INBOX=example-studio
node server/cli.js work
```

### Run released checks with a local Codex worker

With a trusted Codex CLI installed and authenticated, run the worker alongside coop. Set its executable and inbox explicitly.

```sh
export COOP_CODEX_BIN=/absolute/path/to/codex
export COOP_INBOX=personal
npm run worker
```

The worker checks for released tasks and due scheduled follow-ups every two seconds while idle. It runs each claim in a read-only Codex session and writes the outcome back to the Queue. To drain the eligible work and exit, use `npm run worker -- --once`. Replies and other external changes still go through your separately authorized agent workflow.

### Review replies to coop

Posting a reply adds it to **Queue → Replies awaiting review** immediately. The agent picks it up on its next poll. **Run queue** releases approved actions.

Check `contextReviews` on each poll. The items include a `replies` history separate from the original source messages. Review all new replies, including the newest at `replies.at(-1)`, then pass its `id` as `reviewReplyId` with the updated item in `ingest`, or in `enrich` for a manual item still awaiting enrichment. Include an optional `reviewResponse` to reply in the conversation. Replace obsolete drafts and recommendations with the revised ones, or set `recommendations` to `[]` and clear the draft and proposal if none apply. An item marked `unresolved` in the reply needs newer source evidence before it can be resolved automatically.

Use the `guidance` list when triaging new items. Apply a saved note only when both its `source` and the kind of message named in its `scope` match the case. If a check must be done by the user, add it as a subtask they can complete. The reply and guidance stay in the instance's private local dataset.

### Enrich a captured note

Each note added through **New item** is saved immediately. On every poll, check the `enrichment` array in `work` for `{id, text}` entries, even if there is no scheduled review request. Investigate the note with your available tools and pipe a JSON object with the fields you found into `node server/cli.js enrich <item-id>`. Use the same ID returned by `work`. Provide a short title, add `person`, `recipient`, and `themes` when known, and cite relevant sources in `messages` or `findings`. Add `subtasks` as objects with stable `id` and `title` fields. The original note stays on the item. Any draft or proposed action still goes through user approval.

### Review sources and run approved actions

1. Scan new activity and recheck outstanding items against their original sources, including items older than the lookback. Classify each case as `Must act`, `Can contribute`, `FYI`, or `Ignored`.
2. Prepare up to 200 cases per report. Reuse a stable case ID for the same inquiry across repeated scans. Use source-qualified message IDs so messages from different apps can share a case.
3. After a browser review, submit the report and cases together using `finish-scan` and its claim ID. An existing unclaimed review worker can continue to use `ingest` followed by `finish-scan` with a summary and success flag.
4. `node server/cli.js claim` claims one released action or due scheduled check and returns its exact approved text and source context, or `null`. Recheck the original source immediately before acting. If it is already handled, record that evidence and skip the action. If the recipient or circumstances changed, report `needs-review` for a fresh decision.
5. Send an approved reply verbatim to its approved recipient or complete the claimed task. Report the outcome with `node server/cli.js result <action-id>` and JSON containing `status` (`done`, `skipped`, or `needs-review`) and `result`. A completed task can also include `findings` with up to five `{text, url}` entries, each backed by its HTTPS source link. For a task that fully resolves the case, include `closesItem: true`. coop closes it once the other recommendations and approved actions are settled. Report interrupted or uncertain external sends for review and verify their outcome before any retry.

For a Slack notification visibly identified as coming from the Linear app, keep the Slack permalink and excerpt and set `linearAppNotification: true` on the message. Put direct issue links copied from the notification in its optional `linearIssueLinks` array. Coop can also use a direct issue URL present in that message body. A single issue becomes the item’s default review source when Linear is enabled for that inbox. Explicit review links and saved user overrides take precedence.

When a result identifies practical follow-up work, include `nextSteps` in the result JSON. It accepts the same objects as `recommendations`, with new IDs for that item. They appear after the outcome in the conversation and require approval. For a reply returned for review, the retry draft starts with the last approved wording.

An import can look like this.

```json
{
  "items": [
    {
      "id": "gmail:sample-thread",
      "source": "gmail",
      "title": "Repair quote and availability",
      "person": "Riley Carter",
      "theme": "Home",
      "disposition": "Must act",
      "priority": "today",
      "due": "2026-05-14T12:00:00+12:00",
      "reason": "The Friday slot may be released at noon.",
      "summary": "The contractor can hold Friday until noon.",
      "url": "https://example.com/sample-thread",
      "messages": [
        {
          "id": "gmail:sample-message",
          "author": "Riley Carter",
          "date": "2026-05-14T08:54:00+12:00",
          "body": "I can hold the Friday slot until noon.",
          "url": "https://example.com/sample-thread"
        }
      ],
      "findings": [
        {
          "source": "gmail",
          "text": "The quote includes labour and materials."
        }
      ],
      "draft": "Could you hold Friday while I confirm?",
      "recipient": "Riley Carter in the original Gmail thread"
    }
  ]
}
```

Use the lasting subject for the item title. Put specific next steps in its tasks or drafts so the item still makes sense when a step is completed, deferred, or dismissed. A title edited in Triage or through the coordinator persists across source reviews.

Use `urgent`, `today`, `normal`, or `low` for priority. Supported source IDs are `gmail`, `outlook`, `slack`, `linear`, `figma`, `notion`, `calendar`, `agent`, and `manual`. Set `source` on individual messages and findings when a case has multiple sources. Use `proposal` for an agent task. Fields describing the current recommendation are replaced by each update, while messages merge by ID and user triage edits persist.

### Multiple actions and scheduled checks

Use a `recommendations` array when a case has more than one next step. Give each recommendation a stable `id`, `title`, `body`, and `kind`. Use `task` for one-time work, `reply` with a `recipient` for an exact draft, or `follow-up` for a recurring read-only check. Set `requiresHuman: true` on tasks that a person must do. Use `appointmentAt` on items for confirmed appointments, using an ISO date and time. An explicit `recommendations` array takes precedence over `draft` and `proposal`. Use an empty array when those recommendations are obsolete.

For tasks or unsent drafts that should surface later, set `availableAt` to the action date and optionally `dueAt` to the deadline, both as ISO timestamps with offsets. Use the earliest actionable date, such as when bookings open. Keep an associated draft in the reply recommendation body and use `taskLabel` if it needs a short action title. Coop keeps it Upcoming until `availableAt`, then makes it available for approval.

A daily check can look like this.

```json
{
  "id": "check-signup",
  "kind": "follow-up",
  "title": "Recheck signup readiness",
  "body": "Read the signup issue and record whether the fix has been verified.",
  "schedule": {"time": "10:00", "timeZone": "Pacific/Auckland", "through": "2027-01-15"}
}
```

Accepting a follow-up makes it available to the worker at the specified local time each day through the end date, inclusive. One-time approvals still use **Run queue**. Have the agent worker poll when a scheduled check is due. A worker that polls late can run the check later within the window. Include the `claimId` returned by `claim` when reporting the result of a scheduled check. Keep checks read-only and propose any resulting action for separate approval. If source evidence resolves the case, submit it via `ingest` so the remaining checks stop.

For resolved items, include `resolution` with the original qualifying `messageId` and an exact `quote` from that source snapshot. Set `reopen: true` when new source activity revives a case. Preserve ambiguous situations for review, such as a meeting that could have happened in person or a payment without a receipt.

## Data and access

The normal dataset defaults to `~/.local/share/coop/data`. Set `COOP_DATA_DIR` to use a different directory. It must live outside the source checkout in a Git repository with no remotes. The app commits changes there locally. Keep one server per dataset. After an unclean shutdown, check the PID in `.codigest.lock` before removing a stale lock.

The web server binds to loopback. `COOP_PORT` changes the port. Set `COOP_URL` for a CLI using a non-default port. For private access through Tailscale Serve, set `COOP_ALLOWED_HOSTS` to the HTTPS hostname and port, and set `COOP_TAILSCALE_USER` to the authorized Tailscale login. Serve forwards this identity to coop on loopback. `COOP_ACCESS_TOKEN` enables optional Basic Auth with username `coop`. Source credentials remain in the agents' own integrations.

Use `npm test` for the digest and storage checks.

## Cosuite

<img src="docs/cosuite.svg" width="48" height="48" alt="Cosuite icon">

Cosuite is a collection of local tools for working with AI agents.

- <a href="https://github.com/chris-j20/coside"><img src="https://raw.githubusercontent.com/chris-j20/coside/main/src/favicon.svg" width="24" height="24" alt="">&nbsp;Coside</a> — Find and resume AI chats, read transcripts side by side, and see activity in a calendar.
- <a href="https://github.com/chris-j20/coskill"><img src="https://raw.githubusercontent.com/chris-j20/coskill/main/public/coskill.svg" width="24" height="24" alt="">&nbsp;Coskill</a> — Find, search, and read local agent skills in a Markdown library.
- <a href="https://github.com/chris-j20/cospeak"><img src="https://raw.githubusercontent.com/chris-j20/cospeak/main/static/cospeak-32.png" width="24" height="24" alt="">&nbsp;Cospeak</a> — Record live dictation, transcribe audio, and generate speech with custom voices on your Mac.
- <a href="https://github.com/chris-j20/codash"><img src="https://raw.githubusercontent.com/chris-j20/codash/main/web/mark.svg" width="24" height="24" alt="">&nbsp;Codash</a> — Monitor local services, open their Tailnet or local links, and start or stop configured macOS services.
