import { z } from "zod";
import type { MessageMeta } from "../lib/game.js";
import type { WorkshopImageAttachmentResult } from "./images.js";

export const ProposalStatusSchema = z.enum(["pending", "approved", "rejected"]);
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>;

export const ProposalActionSchema = z.enum(["create", "update"]);
export type ProposalAction = z.infer<typeof ProposalActionSchema>;

export const ProposalTargetSchema = z.object({
  documentId: z.string().min(1),
  updatedAt: z.string().min(1),
  review: z.object({
    sessionId: z.string().min(1),
    changes: z.array(z.object({
      events: z.array(z.object({ id: z.string().min(1), title: z.string() })).min(1),
      before: z.string().max(1000),
      after: z.string().min(1).max(1000),
    })).min(1).max(50),
  }).optional(),
});
export type ProposalTarget = z.infer<typeof ProposalTargetSchema>;
export type CardReview = NonNullable<ProposalTarget["review"]>;

export const ProposalSchema = z.object({
  id: z.string(),
  campaignId: z.string(),
  conversationId: z.string(),
  type: z.string(),
  title: z.string(),
  content: z.string(),
  fields: z.record(z.unknown()),
  action: ProposalActionSchema,
  // У старых предложений нет снимка цели. Их можно открыть и отклонить.
  target: ProposalTargetSchema.optional(),
  status: ProposalStatusSchema,
  createdAt: z.string(),
});
export type Proposal = z.infer<typeof ProposalSchema>;

export const DraftProposalSchema = z.object({
  type: z.string(),
  title: z.string().min(1),
  content: z.string().min(1),
  fields: z.record(z.unknown()).optional(),
  documentId: z.string().min(1).optional(),
  action: ProposalActionSchema.optional(),
});
export type DraftProposal = z.infer<typeof DraftProposalSchema>;

export interface ConversationMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  meta?: MessageMeta;
}

export interface BrainstormResponse {
  conversationId: string;
  reply: string;
  proposals: Proposal[];
  imageAttachments?: WorkshopImageAttachmentResult[];
}
