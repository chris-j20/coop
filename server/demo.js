import { ingest } from "./digest.js"
import { calendarDay, nextFollowUp, shiftDay } from "../shared/follow-ups.js"

export function demo() {
  const timestamp = (offset) => new Date(Date.now() + offset * 3600_000).toISOString()
  const example = (id, source) => "https://example.com/" + source + "/" + id
  const message = (id, source, author, body, offset) => ({ id, source, author, body, date: timestamp(offset), url: example(id, source) })
  const state = { items: [], queue: [], scans: { finishedAt: timestamp(-0.2), summary: "Reviewed two mailboxes and recent workspace activity." } }
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const today = calendarDay(Date.now(), timeZone)
  const weekday = new Date(today + "T00:00:00Z").getUTCDay()
  const pilotSchedule = { time: "10:00", timeZone, through: shiftDay(today, (5 - weekday + 7) % 7) }
  if (!nextFollowUp(pilotSchedule)) pilotSchedule.through = shiftDay(pilotSchedule.through, 7)
  const cases = [
    {
      id: "demo:fernfield-pilot", title: "Fernfield Studio pilot readiness", source: "gmail", person: "Maya Ellis", theme: "Customer onboarding",
      themes: ["Launch readiness", "Billing"], disposition: "Must act", priority: "urgent", due: timestamp(2),
      reason: "Maya needs an update today. Mobile signup and tester access both block tomorrow’s pilot.",
      summary: "Fernfield asked for one update covering signup, tester access, the pilot decision, and a corrected invoice.",
      messages: [
        message("fernfield-pilot-email", "gmail", "Maya Ellis · Fernfield Studio", [
          "Before we confirm tomorrow’s pilot, could you cover these four things in one reply?",
          "1. The Continue button disappears when we test signup on an iPhone.",
          "2. Jordan still hasn’t received the tester invite.",
          "3. Are we keeping the 9 am pilot slot? Who makes the final call?",
          "4. Could billing reissue the invoice with PO FS-217? That can follow separately.",
        ].join("\n"), -3),
        message("fernfield-pilot-slack", "slack", "Jordan Bell · Fernfield Studio", "I can retest signup on the same iPhone once I can get into the pilot workspace.", -1),
      ],
      findings: [
        { source: "linear", text: "PILOT-42 records the hidden Continue button in mobile Safari. The fix is in review and a device retest is still pending.", url: example("pilot-42", "linear") },
        { source: "slack", text: "Jordan confirmed the invite never arrived. The onboarding owner has not confirmed a resend.", url: example("fernfield-pilot-slack", "slack") },
        { source: "calendar", text: "Tomorrow’s 9 am pilot slot is reserved. Maya is the decision-maker and is waiting on signup and tester access.", url: example("fernfield-pilot-checkpoint", "calendar") },
        { source: "gmail", text: "Finance confirmed PO FS-217 in the thread. The existing invoice still carries the previous PO.", url: example("fernfield-pilot-email", "gmail") },
      ],
      subtasks: [
        { id: "safari-retest", title: "Confirm the signup fix and retest on an iPhone" },
        { id: "tester-access", title: "Verify Jordan can access the pilot workspace" },
        { id: "pilot-decision", title: "Confirm the 9 am pilot decision with Maya" },
        { id: "invoice-po", title: "Ask billing for an invoice with PO FS-217" },
      ],
      recommendations: [
        { id: "retest-signup", kind: "task", title: "Check the signup fix", body: "Check PILOT-42 for the fix ETA and identify what still needs testing on an iPhone." },
        { id: "check-access", kind: "task", title: "Investigate Jordan’s invite", body: "Check the onboarding thread for the invite status and record what Jordan needs to sign in." },
        { id: "pilot-followup", kind: "follow-up", title: "Recheck the pilot blockers", body: "Read the signup issue, onboarding thread, and pilot confirmation. Record whether Maya has both checks for her go/no-go decision.", schedule: pilotSchedule },
        { id: "invoice-correction", kind: "task", title: "Prepare the invoice correction", body: "Gather PO FS-217 and the current invoice for billing to review." },
        {
          id: "maya-update", kind: "reply", title: "Update Maya on all four items", recipient: "Maya Ellis · Gmail thread",
          body: [
            "Hi Maya, here’s where the four items stand:",
            "",
            "1. The iPhone signup fix is in review. We still need a retest before calling it clear.",
            "2. I’ll check Jordan’s invite with onboarding and confirm when Jordan can sign in.",
            "3. I’ll keep 9 am reserved for now and bring you both checks before you make the go/no-go call.",
            "4. I’ll send billing PO FS-217 so they can reissue the invoice separately.",
          ].join("\n"),
        },
      ],
    },
    {
      id: "demo:handoff", title: "Confirm the 4 pm handoff", source: "slack", person: "Sam Lee", theme: "Scoping",
      disposition: "Must act", priority: "urgent", due: timestamp(-2), reason: "Sign-off is waiting.", summary: "You agreed to catch up yesterday. The handoff is still unconfirmed.",
      messages: [
        message("slack-41", "slack", "Sam Lee", "Can we run through the handoff at 4?", -20),
        message("slack-42", "slack", "You", "Yes, see you at 4.", -19.9),
      ],
      findings: [{ source: "calendar", text: "The 4 pm calendar block ended.", url: example("handoff", "calendar") }, { source: "slack", text: "No follow-up appeared in the thread.", url: example("slack-42", "slack") }],
      draft: "Did we cover the handoff yesterday, or should I find 10 minutes today?", recipient: "Sam Lee · Slack thread",
    },
    {
      id: "demo:quote", title: "Reply to repair quote", source: "gmail", person: "Riley Carter", theme: "Home",
      disposition: "Must act", priority: "today", due: timestamp(4), reason: "The Friday slot may be released at noon.",
      summary: "Atlas Repairs quoted $640 and can hold Friday until noon.",
      messages: [message("gmail-13", "gmail", "Riley Carter", "I can hold the Friday slot until noon. The estimate is $640 including labour and materials.", -4)],
      findings: [{ source: "gmail", text: "The quote includes labour and materials." }],
      draft: "Could you hold Friday while I confirm?", recipient: "Riley Carter · Gmail",
    },
    {
      id: "demo:invoice", title: "Check invoice #1042", source: "outlook", person: "Avery Chen", theme: "Finance",
      disposition: "Must act", priority: "normal", reason: "The supplier followed up and payment is unconfirmed.",
      summary: "A $1,250 invoice remains open until there is a receipt or payment record.",
      messages: [message("outlook-29", "outlook", "Avery Chen", "Could you confirm whether invoice #1042 has been paid?", -3)],
      findings: [{ source: "outlook", text: "Invoice and reminder found.", url: example("outlook-29", "outlook") }, { source: "gmail", text: "No matching receipt found in recent mail." }],
      proposal: "Find the payment record for invoice #1042 and report whether it matches the supplier invoice.",
    },
    {
      id: "demo:visit", title: "Prepare for studio visit", source: "calendar", person: "North Studio", theme: "Personal",
      disposition: "Must act", priority: "normal", due: timestamp(24), summary: "Bring photo ID and complete the visitor form before the 9 am visit.",
      messages: [message("gmail-visit", "gmail", "North Studio", "Please bring photo ID and complete the visitor form before arrival.", -10)],
      findings: [{ source: "calendar", text: "Studio visit is booked for tomorrow at 9 am.", url: example("studio", "calendar") }],
      subtasks: [{ id: "photo-id", title: "Pack photo ID" }, { id: "visitor-form", title: "Complete the visitor form" }],
      proposal: "Prepare a packing and departure checklist for the studio visit.",
    },
    {
      id: "demo:scope", title: "Decide onboarding scope", source: "linear", person: "Mara Chen", theme: "Scoping",
      disposition: "Can contribute", priority: "normal", summary: "The current scope covers email invites and first sign-in. Workspace import is a proposed addition.",
      messages: [message("slack-59", "slack", "Mara Chen", "A few customers asked if they can import a workspace during setup.", -8), message("linear-33", "linear", "Product", "The first release includes email invite and sign-in.", -7)],
      findings: [{ source: "linear", text: "Invite flow is in scope.", url: example("linear-33", "linear") }, { source: "figma", text: "Workspace import is a design draft.", url: example("import-draft", "figma") }],
      proposal: "Draft a short scope decision with trade-offs for shipping workspace import in the first release.",
    },
    {
      id: "demo:preview", title: "Homepage copy notes", source: "figma", person: "Design", theme: "UX design",
      disposition: "FYI", priority: "low", summary: "Shared for awareness.",
      messages: [message("figma-11", "figma", "Design", "The homepage copy preview is ready for reviewers.", -5)],
    },
    {
      id: "demo:heartbeat", title: "Build bot heartbeat", source: "slack", person: "Build bot", theme: "Operations",
      disposition: "Ignored", priority: "low", summary: "Routine status update. No request identified.",
      messages: [message("slack-bot", "slack", "Build bot", "All scheduled jobs are healthy.", -2)],
    },
    {
      id: "demo:venue", title: "Venue booking confirmed", source: "outlook", person: "North Hall", theme: "Personal",
      disposition: "FYI", priority: "low", summary: "The venue confirmed the booking in the original thread.",
      messages: [message("outlook-10", "outlook", "North Hall", "Your booking is confirmed for 14 May.", -8)],
      resolution: { messageId: "outlook-10", quote: "Your booking is confirmed for 14 May." },
    },
    {
      id: "demo:metrics", title: "Weekly metrics image", source: "agent", person: "Reporting agent", theme: "Operations",
      disposition: "FYI", priority: "low", summary: "The reporting agent prepared the weekly support metrics.",
      messages: [message("agent-6", "agent", "Reporting agent", "The weekly metrics image is ready.", -11)],
      resolution: { messageId: "agent-6", quote: "The weekly metrics image is ready." },
    },
  ]
  const { items, queue } = ingest(state, cases.map((item) => ({
    ...item,
    url: [...item.messages, ...(item.findings || [])].find((entry) => entry.source === item.source && entry.url)?.url,
  })))
  const metrics = items.find((item) => item.id === "demo:metrics")
  metrics.closedBy = "agent"
  metrics.result = "Prepared the weekly support report.\n\n- 24 new requests\n- 19 resolved\n- 5 still open"
  return { items, queue, scans: state.scans }
}
