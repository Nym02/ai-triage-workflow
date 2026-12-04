import { finishNotification, startNotification, type WorkflowStep } from "./db";

type Notification = {
  runId: string;
  status: "auto_resolved" | "approved";
  subject: string;
  draftReply: string | null;
};

export async function dispatchNotification(notification: Notification) {
  const id = await startNotification(notification.runId);
  if (id === null) return;

  const started = performance.now();
  const result = await sendNotification(notification);
  await finishNotification(id, {
    name: "notify",
    durationMs: Math.round(performance.now() - started),
    ...result,
  });
}

async function sendNotification(
  notification: Notification,
): Promise<Pick<WorkflowStep, "status" | "details">> {
  const webhookUrl = process.env.WEBHOOK_URL?.trim();
  if (!notification.draftReply) {
    return { status: "failed", details: { outcome: "missing_draft" } };
  }
  if (!webhookUrl) {
    return { status: "skipped", details: { outcome: "simulated" } };
  }

  try {
    const endpoint = new URL(webhookUrl);
    const message = [
      `Ticket: ${notification.subject}`,
      `Run: ${notification.runId} (${notification.status})`,
      "",
      notification.draftReply,
    ].join("\n");
    let payload: object = notification;
    if (endpoint.hostname === "hooks.slack.com" || endpoint.hostname === "hooks.slack-gov.com") {
      payload = { blocks: [{ type: "section", text: { type: "plain_text", text: message.slice(0, 3000) } }] };
    } else if (endpoint.hostname === "discord.com" || endpoint.hostname === "discordapp.com") {
      payload = { content: message.slice(0, 2000), allowed_mentions: { parse: [] } };
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      return { status: "failed", details: { outcome: "webhook_rejected", httpStatus: response.status } };
    }
    return { status: "success", details: { outcome: "sent_to_webhook" } };
  } catch {
    return { status: "failed", details: { outcome: "webhook_request_failed" } };
  }
}
