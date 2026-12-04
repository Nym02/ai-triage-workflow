# AI Triage Workflow

AI Triage Workflow is a support operations dashboard that analyzes incoming tickets with Gemini, routes them using explicit business rules, and records each decision. Reviewers can edit and approve draft replies, reject tickets with a note, and see whether a notification reached Discord, Slack, or another configured webhook.

The app uses Next.js App Router, TypeScript, React, Tailwind CSS, Zod, and `@libsql/client`. It runs with a local SQLite file or a hosted Turso libSQL database.

## Quick start

1. Install Node.js 20.9 or later and run `npm ci` in the project directory.
2. Copy [`.env.example`](.env.example) to `.env.local` and set `GEMINI_API_KEY`. Leave the Turso and webhook settings blank for a local run with simulated notifications.
3. Run `npm run dev` and open [http://localhost:3000](http://localhost:3000).
4. Choose **New ticket** and use the message “I was charged twice. Please refund the extra $75.” If Gemini extracts the refund amount, the run appears under **Needs approval**. Edit the reply and approve it. With no webhook configured, the run detail shows **Simulated locally**.

Use `npm run build` to build for production and `npm start` to run the build.

## Configuration

Keep `.env.local` and its credentials out of version control.

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Required to analyze incoming tickets. |
| `GEMINI_MODEL` | Optional model override. Defaults to `gemini-3.1-flash-lite`. |
| `TURSO_DATABASE_URL` | Hosted libSQL database URL. Set with `TURSO_AUTH_TOKEN` to use Turso. |
| `TURSO_AUTH_TOKEN` | Database token with permission to create tables and write runs. |
| `WEBHOOK_URL` | Optional webhook for Discord, Slack, or another HTTP receiver. |

For local SQLite, the app creates `data/triage.db` and initializes the tables as needed. With Turso configured, those same tables are created in the cloud database. Existing local runs and customers need to be imported separately if you want to keep them.

## How a ticket moves through the app

1. **Validate and analyze.** Zod validates the input. The server sends a JSON Schema to Gemini for structured output, then validates the returned category, urgency, sentiment, refund amount, summary, draft reply, and confidence.
2. **Look up the customer.** The app checks the `customers` table by sender email. Unknown senders use the `free` tier for routing.
3. **Apply routing rules.** The first matching rule sets the run status and decision reason.
4. **Save and review.** The app records the ticket, analysis, customer context, and steps. Reviewers can edit a pending draft and approve it, or reject it. Reviewer notes appear in the workflow trace.
5. **Dispatch a notification.** Approval and the `auto_resolved` route trigger the webhook. The dashboard displays the delivery outcome alongside the run status.

| Priority | Rule | Outcome |
| --- | --- | --- |
| 1 | Spam category with confidence at least 85% | `spam_filtered` |
| 2 | Requested refund over $50 | `needs_approval` |
| 3 | Enterprise customer with negative sentiment | `needs_approval` |
| 4 | Critical urgency | `needs_approval` |
| 5 | Confidence below 80% | `needs_approval` |
| 6 | No previous rule matched | `auto_resolved` |

The dashboard displays `auto_resolved` as **No approval needed**. That status records the routing outcome. Support tickets can still need customer follow-up.

## Discord and Slack notifications

Set `WEBHOOK_URL` to an incoming webhook for a test channel and restart the app. Submit a new refund ticket, approve its draft, and check the channel for the ticket subject, run ID, status, and draft reply. For Discord, follow the [Discord webhook setup guide](https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks).

| Dashboard outcome | Meaning |
| --- | --- |
| **Sent to webhook** | The webhook returned a successful HTTP response. |
| **Simulated locally** | Dispatch was recorded with no `WEBHOOK_URL` configured. |
| **Webhook rejected the notification** or **Webhook request failed** | The webhook returned an error or the request failed. The review decision is still saved. |

The current integration posts to the configured webhook destination. Customer email delivery is outside this workflow.

## API

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Basic liveness check. |
| `POST /api/ingest` | Analyze and save a ticket. Returns `runId`, `ticket`, `analysis`, `customer`, `status`, and `decisionReason`. |
| `GET /api/runs` | List runs newest first. Pass `?status=needs_approval` for the pending queue. |
| `GET /api/runs/:id` | Get a saved run and its workflow steps. |
| `POST /api/runs/:id/approve` | Approve a pending run. Accepts optional `editedReply` and `reviewerNote`. |
| `POST /api/runs/:id/reject` | Reject a pending run. Accepts an optional `reviewerNote`. |

Example JSON body for `POST /api/ingest`.

```json
{
  "senderEmail": "customer@example.com",
  "subject": "Duplicate charge",
  "body": "I was charged twice. Please refund the extra $75.",
  "source": "web_form"
}
```

`source` defaults to `web_form` and also accepts `email` or `api`. To inspect a notification, look for the `notify` step in `GET /api/runs/:id`.

## Deploy with Vercel and Turso

1. Create a Turso libSQL database and a database token with write access. Copy both values into the Vercel project's environment settings. [Turso TypeScript quickstart](https://docs.turso.tech/sdk/ts/quickstart)
2. Import the source repository as a Next.js project. Set the Gemini key and the webhook URL for the environment you want to deploy. Redeploy after changing any variables. [Vercel environment variables](https://vercel.com/docs/environment-variables)
3. Test from the deployed dashboard. Submit a new refund ticket, approve the draft, verify the channel message, then reload the saved run to confirm persistence.

Use a protected deployment for internal testing. The app currently exposes ticket data and review actions through its API without app-level authentication. Before using real customer data, restrict access to the dashboard and its API routes. [Vercel Deployment Protection](https://vercel.com/docs/deployment-protection)

## Project structure

| Path | Responsibility |
| --- | --- |
| [`app/dashboard.tsx`](app/dashboard.tsx) | Ticket form, approval queue, and run detail. |
| [`app/api/`](app/api) | Ingest, run history, review, and health routes. |
| [`lib/schema.ts`](lib/schema.ts) and [`lib/llm.ts`](lib/llm.ts) | Ticket validation and Gemini structured output. |
| [`lib/workflow.ts`](lib/workflow.ts) and [`lib/review.ts`](lib/review.ts) | Routing and review decisions. |
| [`lib/db.ts`](lib/db.ts) | Database selection and persistence for customers, runs, and steps. |
| [`lib/notifier.ts`](lib/notifier.ts) | Webhook formatting, dispatch, and delivery outcomes. |
| [`doc/srs.md`](doc/srs.md) | Original project requirements. |
