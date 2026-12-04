import { getWorkflowRun } from "@/lib/db";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const detail = await getWorkflowRun(id);
    if (!detail) {
      return Response.json({ error: "Workflow run not found" }, { status: 404 });
    }
    return Response.json(detail);
  } catch (error) {
    console.error("Could not read workflow run", error);
    return Response.json({ error: "Could not read workflow run" }, { status: 500 });
  }
}
