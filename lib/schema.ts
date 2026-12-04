import {z} from "zod";

export const TicketInputSchema = z.object({
    senderEmail: z.email(),
    subject: z.string().min(3).max(200),
    body: z.string().min(5).max(5000),
    source: z.enum(["email", "web_form", "api"]).default("web_form")
})

export const LlmAnalysisSchema = z.object({
  category: z.enum(["billing", "technical", "account", "feature_request", "spam"]),
  urgency: z.enum(["low", "medium", "high", "critical"]),
  sentiment: z.enum(["positive", "neutral", "negative"]),
  requestedRefundAmount: z.number().nonnegative().nullable(),
  summary: z.string().min(1),
  draftReply: z.string().min(1),
  confidence: z.number().min(0).max(1),
});
