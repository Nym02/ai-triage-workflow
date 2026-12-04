import { z } from "zod";
import { getWorkflowRun, reviewWorkflowRun } from "./db";
import { dispatchNotification } from "./notifier";

const rejectSchema = z.object({ reviewerNote: z.string().trim().max(5000).optional() });
const approveSchema = rejectSchema.extend({ editedReply: z.string().trim().min(1).max(10000).optional() });

export async function handleWorkflowReview(request: Request, id: string, action: "approved" | "rejected") {
  let body: unknown;
  try {
    const text = await request.text();
    body = text.trim() ? JSON.parse(text) : {};
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const input = action === "approved"
    ? approveSchema.safeParse(body)
    : rejectSchema.safeParse(body);
  if (!input.success) {
    return Response.json({ error: "Invalid review", issues: input.error.issues }, { status: 400 });
  }

  try {
    const result = await reviewWorkflowRun(id, { action, ...input.data });
    if (result.outcome === "missing") {
      return Response.json({ error: "Workflow run not found" }, { status: 404 });
    }
    if (result.outcome === "not_pending") {
      return Response.json({ error: "Workflow run is not pending approval" }, { status: 400 });
    }
    if (action === "approved") {
      await dispatchNotification({
        runId: id,
        status: action,
        subject: result.run.ticket.subject,
        draftReply: result.run.analysis?.draftReply ?? null,
      });
    }
    return Response.json(await getWorkflowRun(id));
  } catch (error) {
    console.error("Could not complete workflow review", error);
    return Response.json({ error: "Could not complete workflow review" }, { status: 500 });
  }
}
