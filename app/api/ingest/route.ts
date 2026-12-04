import { analyzeTicket } from "@/lib/llm";
import { TicketInputSchema } from "@/lib/schema";
import { lookupCustomer, saveWorkflowRun } from "@/lib/db";
import { routeTicket } from "@/lib/workflow";
import { dispatchNotification } from "@/lib/notifier";

export async function POST(request: Request) {
  const validationStarted = performance.now();
  let input: unknown;

  try {
    input = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const result = TicketInputSchema.safeParse(input);

  if (!result.success) {
    return Response.json(
      { error: "Invalid ticket", issues: result.error.issues },
      { status: 400 },
    );
  }

  const validationDuration = Math.round(performance.now() - validationStarted);
  const llmStarted = performance.now();
  let analysis: Awaited<ReturnType<typeof analyzeTicket>>;
  try {
    analysis = await analyzeTicket(result.data);
  } catch (error) {
    const description = error instanceof Error && !(error instanceof SyntaxError)
      ? error.name
      : "Invalid response";
    console.error("Gemini ticket analysis failed", description);
    return Response.json({ error: "Ticket analysis failed" }, { status: 502 });
  }

  const llmDuration = Math.round(performance.now() - llmStarted);
  try {
    const lookupStarted = performance.now();
    const customer = await lookupCustomer(result.data.senderEmail);
    const lookupDuration = Math.round(performance.now() - lookupStarted);
    const routingStarted = performance.now();
    const decision = routeTicket(analysis, customer);
    const runId = await saveWorkflowRun(result.data, analysis, customer, decision, [
      { name: "validate_input", status: "success", durationMs: validationDuration },
      { name: "llm_extract", status: "success", durationMs: llmDuration },
      { name: "context_enrich", status: "success", durationMs: lookupDuration, details: { customer } },
      {
        name: "risk_route", status: "success",
        durationMs: Math.round(performance.now() - routingStarted), details: decision,
      },
    ]);

    if (decision.status === "auto_resolved") {
      await dispatchNotification({
        runId, status: decision.status, subject: result.data.subject, draftReply: analysis.draftReply,
      });
    }

    return Response.json({ runId, ticket: result.data, analysis, customer, ...decision });
  } catch (error) {
    console.error("Could not complete workflow run", error);
    return Response.json({ error: "Could not save workflow run" }, { status: 500 });
  }
}
