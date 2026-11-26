# Codigest product brief

Codigest is a single-user digest for messages, commitments, and tasks spread across apps. It brings the items that need attention to the top, shows what the agent found, and gives the user a place to review and run the next actions.

## First milestone

Have an agent review approximately 60 days of received and sent mail across one Gmail account and one Outlook account using the agent's existing tools. The agent submits outstanding requests, commitments, and follow-ups to Codigest with the original source, evidence, and a proposed next step or draft. It checks later messages in the thread for evidence of resolution. Users can also add context or track a task manually.

Request reviews on a schedule throughout the day. Agents check for requests, submit new activity, and recheck open items, including ones older than the initial backfill window. Show the last successful review and any reported failures. The milestone succeeds when a user can identify what still needs their attention across both inboxes, trace each finding to its source, and tell which follow-ups have a draft or an action ready.

## Intake and triage

Configure source accounts and scope in the agent's instructions. Use Codigest settings for lookback and review cadence. Slack scope can cover all accessible activity, mentions only, or selected channels. Broader coverage also includes Outlook, Gmail, Linear and Figma comments, tasks assigned to the user in Notion, calendar events, manual tasks, and follow-ups submitted by Codex or Claude sessions. Calendar items can prompt preparation, reminders, or follow-up. Users can capture a task as plain text and let an agent add recipients, themes, source evidence, or subtasks later.

For every item it reviews, Codigest records whether the user **Must act**, **Can contribute**, should see it as **FYI**, or can **Ignore** it. Processed groups let the user check that activity was considered, including items with no next action. The user can dismiss the items shown in a processed group together and restore individual items from the collapsed Dismissed section. Per-instance settings and user overrides guide future triage.

An item can bring together multiple sources about the same request. Each source keeps its own snapshot and deep link, and each proposed action can be approved on its own. Source, person, and theme are available as filters. Themes are instance-specific and optional.

## Priority and evidence

The Inbox is priority-sorted and shows open items that have no active queued action. Each actionable item can have an editable private response target, a severity, and a short explanation of what delay would cost. Escalated items are visible as a group. Urgency and work status can be scanned independently, so an overdue item can also show **Draft ready** or **Action proposed**. Active queued actions appear in Queue and closed items appear in Completed. An item can return to Inbox for follow-up after an action finishes while the underlying request remains open.

For example, a promised 4 pm conversation with no follow-up can become an overdue loop to close. An elapsed calendar block does not confirm that the conversation happened. A time-sensitive quote or an invoice with no evidence of payment can surface with the relevant date, evidence, and suggested check.

An item opens to its original inquiry and an investigation with the checks performed, links to sources, and any unresolved questions. Source favicons link to the original conversation or record. Activity history records meaningful changes, including drafts, approval, execution results, and evidence for closing or reopening an item.

## Drafts and actions

- Scheduled review can gather permitted evidence, investigate open questions, and prepare drafts or proposed actions.
- A user can approve any number of independent recommendations on the same item, including edited reply drafts and agent tasks. **Run queue** releases one-time actions for an agent to claim. Accepted daily follow-ups become claimable at their scheduled time through the approved end date. An action or scheduled check can finish while its originating item remains open.
- Instance rules can authorize bounded recurring work automatically, such as creating a weekly metrics image for a company update. The result is visible in the item history.
- Before executing queued work, recheck the source for material changes. If the user already sent the reply or the request was resolved elsewhere, record that outcome and skip the duplicate. If new evidence changes what should be sent or done, return the action for review. Retries should preserve the outcome of work that already succeeded.
- Close items automatically when source evidence confirms resolution and record the reason in Completed. Keep uncertain cases available for review. Reopen the same item when later activity renews the request.

## Local installation and data

Run a local web server for each installation. A personal installation can be reachable over Tailscale and linked from a project hub. A work installation runs on the work machine with localhost access. Use local Codex or Claude agents for source access, research, and execution. Codigest stores the evidence and work they submit. Source credentials and permissions stay with the agent's tools.

Keep each instance's dataset, including source snapshots and item history, in a Git repository outside the public source checkout, with no remote. Scheduled jobs commit meaningful dataset changes locally. Keep credentials outside both repositories. The source checkout uses generic configuration examples and fictional fixtures.

## Interface direction

Build the interface on shadcn/ui. Put Inbox, Queue, and Completed at the top of one resizable item pane alongside the detail pane. Order Inbox sections by escalation, proposed actions and drafts, other open work, and processed activity. Use shared compact spacing, typography, row heights, and control sizes across the workflow.

Lead with dense, readable inbox rows and visible source icons. Give the inquiry the friendliness of a conversation transcript, with Markdown excerpts and relevant emoji from the source. Keep approvals specific to the action, and keep evidence available while making a decision. The initial concepts use a shared desktop light theme to compare a priority inbox, an investigation detail view, and an approval queue.
