import { z } from "zod";
import { listWorkflowRuns, runStatuses } from "@/lib/db";

const statusSchema = z.enum(runStatuses).optional();

export async function GET(request: Request) {
  const status = statusSchema.safeParse(new URL(request.url).searchParams.get("status") ?? undefined);
  if (!status.success) {
    return Response.json({ error: "Invalid run status" }, { status: 400 });
  }

  try {
    return Response.json({ runs: await listWorkflowRuns(status.data) });
  } catch (error) {
    console.error("Could not list workflow runs", error);
    return Response.json({ error: "Could not list workflow runs" }, { status: 500 });
  }
}
