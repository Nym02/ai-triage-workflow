import type { z } from "zod";
import type { LlmAnalysisSchema } from "./schema";

export type LlmAnalysis = z.infer<typeof LlmAnalysisSchema>;
export type CustomerTier = "free" | "pro" | "enterprise";

export type RoutingDecision = {
  status: "spam_filtered" | "needs_approval" | "auto_resolved";
  decisionReason: string;
};

export function routeTicket(
  analysis: LlmAnalysis,
  customer: { tier: CustomerTier },
): RoutingDecision {
  if (analysis.category === "spam" && analysis.confidence >= 0.85) {
    return {
      status: "spam_filtered",
      decisionReason: "Spam detected with at least 85% confidence",
    };
  }

  const refundAmount = analysis.requestedRefundAmount;
  if (refundAmount !== null && refundAmount > 50) {
    return { status: "needs_approval", decisionReason: "Refund exceeds $50" };
  }

  if (customer.tier === "enterprise" && analysis.sentiment === "negative") {
    return {
      status: "needs_approval",
      decisionReason: "Enterprise customer ticket has negative sentiment",
    };
  }

  if (analysis.urgency === "critical") {
    return { status: "needs_approval", decisionReason: "Ticket urgency is critical" };
  }

  if (analysis.confidence < 0.8) {
    return {
      status: "needs_approval",
      decisionReason: "Analysis confidence is below 80%",
    };
  }

  return { status: "auto_resolved", decisionReason: "No approval rules matched" };
}
