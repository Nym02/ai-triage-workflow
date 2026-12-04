import { handleWorkflowReview } from "@/lib/review";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handleWorkflowReview(request, id, "approved");
}
