import { createClient, type Row, type Transaction } from "@libsql/client";
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { TicketInput } from "@/utils/type";
import type { CustomerTier, LlmAnalysis, RoutingDecision } from "./workflow";

type CustomerContext = { tier: CustomerTier; knownCustomer: boolean };

export const runStatuses = [
  "processing", "auto_resolved", "needs_approval", "approved",
  "rejected", "spam_filtered", "failed",
] as const;
type RunStatus = (typeof runStatuses)[number];

export type WorkflowStep = {
  name: "validate_input" | "llm_extract" | "context_enrich" | "risk_route" | "human_review" | "notify";
  status: "success" | "pending" | "sending" | "skipped" | "failed";
  durationMs: number;
  details?: object;
};

export function openDb() {
  const url = process.env.TURSO_DATABASE_URL?.trim();
  const authToken = process.env.TURSO_AUTH_TOKEN?.trim();

  if (url && authToken) {
    return createClient({ url, authToken });
  }

  if (process.env.VERCEL === "1" || authToken) {
    throw new Error("Set both TURSO_DATABASE_URL and TURSO_AUTH_TOKEN.");
  }

  mkdirSync("data", { recursive: true });
  return createClient({ url: "file:data/triage.db" });
}

export async function lookupCustomer(email: string): Promise<CustomerContext> {
  const db = openDb();
  try {
    await db.execute(`
      CREATE TABLE IF NOT EXISTS customers (
        email TEXT PRIMARY KEY NOT NULL COLLATE NOCASE,
        name TEXT,
        tier TEXT NOT NULL DEFAULT 'free' CHECK (tier IN ('free', 'pro', 'enterprise')),
        account_age_days INTEGER,
        open_tickets INTEGER
      )
    `);

    const { rows } = await db.execute({
      sql: "SELECT tier FROM customers WHERE email = ? COLLATE NOCASE LIMIT 1",
      args: [email],
    });
    const tier = rows[0]?.tier;
    if (tier === "free" || tier === "pro" || tier === "enterprise") {
      return { tier, knownCustomer: true };
    }
    return { tier: "free", knownCustomer: false };
  } finally {
    db.close();
  }
}

export async function saveWorkflowRun(
  ticket: TicketInput,
  analysis: LlmAnalysis,
  customer: CustomerContext,
  decision: RoutingDecision,
  steps: WorkflowStep[] = [],
) {
  const runId = randomUUID();
  const now = new Date().toISOString();

  await withWorkflowTables(async (transaction) => {
    await transaction.execute({
      sql: `
        INSERT INTO workflow_runs (
          id, sender_email, subject, body, source, status, analysis_json,
          decision_reason, enrichment_json, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      args: [
        runId, ticket.senderEmail, ticket.subject, ticket.body, ticket.source,
        decision.status, JSON.stringify(analysis), decision.decisionReason,
        JSON.stringify({ customer }), now, now,
      ],
    });
    for (const step of steps) {
      await insertStep(transaction, runId, step);
    }
    if (decision.status === "auto_resolved") {
      await insertStep(transaction, runId, { name: "notify", status: "pending", durationMs: 0 });
    }
  });
  return runId;
}

async function withWorkflowTables<T>(operation: (transaction: Transaction) => Promise<T>) {
  const db = openDb();
  try {
    const transaction = await db.transaction("write");
    try {
      await transaction.execute(`
        CREATE TABLE IF NOT EXISTS workflow_runs (
          id TEXT PRIMARY KEY,
          sender_email TEXT NOT NULL,
          subject TEXT NOT NULL,
          body TEXT NOT NULL,
          source TEXT NOT NULL,
          status TEXT NOT NULL,
          analysis_json TEXT,
          decision_reason TEXT,
          enrichment_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);

      const { rows: columns } = await transaction.execute("PRAGMA table_info(workflow_runs)");
      if (!columns.some((column) => column.name === "decision_reason")) {
        await transaction.execute("ALTER TABLE workflow_runs ADD COLUMN decision_reason TEXT");
      }
      if (!columns.some((column) => column.name === "enrichment_json")) {
        await transaction.execute("ALTER TABLE workflow_runs ADD COLUMN enrichment_json TEXT");
      }
      await transaction.execute(`
        CREATE TABLE IF NOT EXISTS workflow_steps (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES workflow_runs(id),
          step_name TEXT NOT NULL,
          status TEXT NOT NULL,
          duration_ms INTEGER NOT NULL,
          details_json TEXT,
          created_at TEXT NOT NULL
        )
      `);
      const result = await operation(transaction);
      await transaction.commit();
      return result;
    } finally {
      transaction.close();
    }

  } finally {
    db.close();
  }
}

function parseJson(value: Row[string]) {
  return typeof value === "string" ? JSON.parse(value) : null;
}

function readRun(row: Row) {
  return {
    id: String(row.id),
    ticket: {
      senderEmail: row.sender_email,
      subject: String(row.subject),
      body: row.body,
      source: row.source,
    },
    status: row.status,
    decisionReason: row.decision_reason,
    analysis: parseJson(row.analysis_json) as LlmAnalysis | null,
    enrichment: parseJson(row.enrichment_json) as { customer: CustomerContext } | null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listWorkflowRuns(status?: RunStatus) {
  return withWorkflowTables(async (transaction) => {
    const { rows } = await transaction.execute({
      sql: `
        SELECT * FROM workflow_runs
        ${status ? "WHERE status = ?" : ""}
        ORDER BY created_at DESC, rowid DESC
      `,
      args: status ? [status] : [],
    });
    return rows.map(readRun);
  });
}

export async function getWorkflowRun(id: string) {
  return withWorkflowTables(async (transaction) => {
    const { rows: [row] } = await transaction.execute({
      sql: "SELECT * FROM workflow_runs WHERE id = ?",
      args: [id],
    });
    if (!row) return null;

    const { rows } = await transaction.execute({
      sql: "SELECT * FROM workflow_steps WHERE run_id = ? ORDER BY id",
      args: [id],
    });
    return {
      run: readRun(row),
      steps: rows.map((step) => ({
        id: step.id,
        name: step.step_name,
        status: step.status,
        durationMs: step.duration_ms,
        details: parseJson(step.details_json),
        createdAt: step.created_at,
      })),
    };
  });
}

type Review = { reviewerNote?: string } & (
  { action: "approved"; editedReply?: string } | { action: "rejected" }
);

export async function reviewWorkflowRun(id: string, review: Review) {
  return withWorkflowTables(async (transaction) => {
    const { rows: [row] } = await transaction.execute({
      sql: "SELECT * FROM workflow_runs WHERE id = ?",
      args: [id],
    });
    if (!row) return { outcome: "missing" } as const;
    if (row.status !== "needs_approval") return { outcome: "not_pending" } as const;

    const run = readRun(row);
    const editedReply = review.action === "approved" ? review.editedReply : undefined;
    const analysis = editedReply && run.analysis
      ? { ...run.analysis, draftReply: editedReply }
      : run.analysis;
    const result = await transaction.execute({
      sql: `
        UPDATE workflow_runs SET status = ?, analysis_json = ?, updated_at = ?
        WHERE id = ? AND status = 'needs_approval'
      `,
      args: [review.action, analysis ? JSON.stringify(analysis) : null, new Date().toISOString(), id],
    });
    if (result.rowsAffected === 0) return { outcome: "not_pending" } as const;

    await insertStep(transaction, id, {
      name: "human_review",
      status: "success",
      durationMs: 0,
      details: {
        decision: review.action,
        reviewerNote: review.reviewerNote,
        originalDraftReply: editedReply ? run.analysis?.draftReply : undefined,
      },
    });
    if (review.action === "approved") {
      await insertStep(transaction, id, { name: "notify", status: "pending", durationMs: 0 });
    }
    return {
      outcome: "reviewed",
      run: { ...run, status: review.action, analysis },
    } as const;
  });
}

function insertStep(transaction: Transaction, runId: string, step: WorkflowStep) {
  return transaction.execute({
    sql: `
      INSERT INTO workflow_steps (run_id, step_name, status, duration_ms, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
    args: [
      runId, step.name, step.status, step.durationMs,
      step.details ? JSON.stringify(step.details) : null,
      new Date().toISOString(),
    ],
  });
}

export async function startNotification(runId: string) {
  return withWorkflowTables(async (transaction) => {
    const { rows: [step] } = await transaction.execute({
      sql: `
        UPDATE workflow_steps SET status = 'sending'
        WHERE run_id = ? AND step_name = 'notify' AND status = 'pending'
        RETURNING id
      `,
      args: [runId],
    });
    return step ? Number(step.id) : null;
  });
}

export async function finishNotification(id: number, step: WorkflowStep) {
  await withWorkflowTables(async (transaction) => {
    await transaction.execute({
      sql: `
        UPDATE workflow_steps SET status = ?, duration_ms = ?, details_json = ?
        WHERE id = ? AND status = 'sending'
      `,
      args: [step.status, step.durationMs, JSON.stringify(step.details), id],
    });
  });
}
