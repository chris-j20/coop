# Codigest

Codigest is a local inbox for agent-reviewed messages, commitments, and tasks. It keeps the original excerpts, investigation, private triage, draft replies, and action history together. Codex, Claude, or another local agent reads sources with the tools it already has and submits its findings through the Codigest CLI.

## Run locally

You need Node.js 22.12 or newer and Git.

```sh
npm ci
npm run demo
```

Open [the demo](http://127.0.0.1:4318). It uses a fresh temporary Git dataset populated with fictional messages. Running the demo queue simulates outcomes.

For a real instance build and start the local server.

```sh
npm run build
npm start
```

Open [Codigest](http://127.0.0.1:4337). Use **Request review** to flag an initial pass for your agent. The default lookback is 60 days and the default review cadence is 30 minutes. Change both in Settings. The HTTP server needs to be running while agents submit work.

Use the inbox switcher at the top left to create or switch inboxes. The default inbox is **Personal**, including data from earlier versions. Each inbox has its own items, queue, history, saved guidance and review settings in the private local dataset.

## Give your agent the workflow

Keep the list of accounts, source scope, and reading rules in the agent's own local configuration. For the first pass, ask the agent to review received and sent mail from the Gmail and Outlook accounts it can already access. Require it to state which sources it checked and any gaps.

Have a scheduled agent session run `node server/cli.js work` from this checkout. It returns the selected inbox, review request, lookback, outstanding items, replies awaiting review, saved guidance, manual notes awaiting enrichment, and count of actions released for execution. The agent can also initiate a review of its own. Use a single review worker per inbox. The UI requests reviews on each inbox's configured schedule, and your separate agent runner determines when they are picked up.

Run `node server/cli.js inboxes` to find the inbox IDs. Set `CODIGEST_INBOX` for every command in each worker so its reads and writes target the same inbox. The CLI defaults to `personal`, independent of the inbox open in the browser.

```sh
export CODIGEST_INBOX=example-studio
node server/cli.js work
```

### Run released checks with a local Codex worker

With a trusted Codex CLI installed and authenticated, run the worker alongside Codigest. Set its executable and inbox explicitly.

```sh
export CODIGEST_CODEX_BIN=/absolute/path/to/codex
export CODIGEST_INBOX=personal
npm run worker
```

The worker checks for released tasks and due scheduled follow-ups every two seconds while idle. It runs each claim in a read-only Codex session and writes the outcome back to the Queue. To drain the eligible work and exit, use `npm run worker -- --once`. Replies and other external changes still go through your separately authorized agent workflow.

### Review replies to Codigest

Posting a reply adds it to **Queue → Replies awaiting review** immediately. The agent picks it up on its next poll. **Run queue** releases approved actions.

Check `contextReviews` on each poll. The items include a `replies` history separate from the original source messages. Review all new replies, including the newest at `replies.at(-1)`, then pass its `id` as `reviewReplyId` with the updated item in `ingest`, or in `enrich` for a manual item still awaiting enrichment. Include an optional `reviewResponse` to reply in the conversation. Replace obsolete drafts and recommendations with the revised ones, or set `recommendations` to `[]` and clear the draft and proposal if none apply. An item marked `unresolved` in the reply needs newer source evidence before it can be resolved automatically.

Use the `guidance` list when triaging new items. Apply a saved note only when both its `source` and the kind of message named in its `scope` match the case. If a check must be done by the user, add it as a subtask they can complete. The reply and guidance stay in the instance's private local dataset.

### Enrich a captured note

Each note added through **New item** is saved immediately. On every poll, check the `enrichment` array in `work` for `{id, text}` entries, even if there is no scheduled review request. Investigate the note with your available tools and pipe a JSON object with the fields you found into `node server/cli.js enrich <item-id>`. Use the same ID returned by `work`. Provide a short title, add `person`, `recipient`, and `themes` when known, and cite relevant sources in `messages` or `findings`. Add `subtasks` as objects with stable `id` and `title` fields. The original note stays on the item. Any draft or proposed action still goes through user approval.

### Review sources and run approved actions

1. Scan new activity and recheck outstanding items against their original sources, including items older than the lookback. Classify each case as `Must act`, `Can contribute`, `FYI`, or `Ignored`.
2. Pipe a JSON object of up to 200 cases at a time into `node server/cli.js ingest`. Reuse a stable case ID for the same inquiry across repeated scans. Use source-qualified message IDs so messages from different apps can share a case.
3. After a scan use `node server/cli.js finish-scan`. Pass JSON such as `{"summary":"Reviewed recent mail and rechecked 8 outstanding items.","success":true}`. Set `success` to false and report the gap if a source could not be checked. The CLI prints JSON to standard output.
4. `node server/cli.js claim` claims one released action or due scheduled check and returns its exact approved text and source context, or `null`. Recheck the original source immediately before acting. If it is already handled, record that evidence and skip the action. If the recipient or circumstances changed, report `needs-review` for a fresh decision.
5. Send an approved reply verbatim to its approved recipient or complete the claimed task. Report the outcome with `node server/cli.js result <action-id>` and JSON containing `status` (`done`, `skipped`, or `needs-review`) and `result`. For a task that fully resolves the case, include `closesItem: true`. Codigest closes it once the other recommendations and approved actions are settled. Report interrupted or uncertain external sends for review and verify their outcome before any retry.

When a result identifies practical follow-up work, include `nextSteps` in the result JSON. It accepts the same objects as `recommendations`, with new IDs for that item. They appear after the outcome in the conversation and require approval. For a reply returned for review, the retry draft starts with the last approved wording.

An import can look like this.

```json
{
  "items": [
    {
      "id": "gmail:sample-thread",
      "source": "gmail",
      "title": "Reply to repair quote",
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

Use `urgent`, `today`, `normal`, or `low` for priority. Supported source IDs are `gmail`, `outlook`, `slack`, `linear`, `figma`, `notion`, `calendar`, `agent`, and `manual`. Set `source` on individual messages and findings when a case has multiple sources. Use `proposal` for an agent task. Fields describing the current recommendation are replaced by each update, while messages merge by ID and user triage edits persist.

### Multiple actions and scheduled checks

Use a `recommendations` array when a case has more than one next step. Give each recommendation a stable `id`, `title`, `body`, and `kind`. Use `task` for one-time work, `reply` with a `recipient` for an exact draft, or `follow-up` for a recurring read-only check. An explicit `recommendations` array takes precedence over `draft` and `proposal`. Use an empty array when those recommendations are obsolete.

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

The normal dataset defaults to `~/.local/share/codigest/data`. Set `CODIGEST_DATA_DIR` to use a different directory. It must live outside the source checkout in a Git repository with no remotes. The app commits changes there locally. Keep one server per dataset. After an unclean shutdown, check the PID in `.codigest.lock` before removing a stale lock.

The web server binds to loopback. `CODIGEST_PORT` changes the port. Set `CODIGEST_URL` for a CLI using a non-default port. For private access through Tailscale Serve, set `CODIGEST_ALLOWED_HOSTS` to the HTTPS hostname and port, and set `CODIGEST_TAILSCALE_USER` to the authorized Tailscale login. Serve forwards this identity to Codigest on loopback. `CODIGEST_ACCESS_TOKEN` enables optional Basic Auth with username `codigest`. Source credentials remain in the agents' own integrations.

Use `npm test` for the digest and storage checks.
