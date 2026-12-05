"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { getWorkflowRun, listWorkflowRuns } from "@/lib/db";

type Run = Awaited<ReturnType<typeof listWorkflowRuns>>[number];
type RunDetail = NonNullable<Awaited<ReturnType<typeof getWorkflowRun>>>;
type Step = RunDetail["steps"][number];

const statusLabels: Record<string, string> = {
  processing: "Processing",
  needs_approval: "Needs approval",
  auto_resolved: "No approval needed",
  approved: "Approved",
  rejected: "Rejected",
  spam_filtered: "Spam filtered",
  failed: "Failed",
};

const stepLabels: Record<string, string> = {
  validate_input: "Validate ticket",
  llm_extract: "Analyze ticket",
  context_enrich: "Look up customer",
  risk_route: "Apply routing rules",
  human_review: "Human review",
  notify: "Dispatch notification",
};

const dispatchLabels: Record<string, string> = {
  sent_to_webhook: "Sent to webhook",
  simulated: "Simulated locally",
  webhook_rejected: "Webhook rejected the notification",
  webhook_request_failed: "Webhook request failed",
  missing_draft: "Draft is missing",
  pending: "Queued",
  sending: "Sending",
};

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function formatDate(value: Run["createdAt"]) {
  if (typeof value !== "string") return "Unknown date";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : dateFormat.format(date);
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => null);
  if (!response.ok || body === null) {
    throw new Error(body?.error ?? "Could not load the requested data. Try again.");
  }
  return body as T;
}

function postJson<T>(url: string, body: object) {
  return requestJson<T>(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function Status({ value }: { value: string }) {
  return <span className="status" data-status={value}>{statusLabels[value] ?? value}</span>;
}

export function Dashboard() {
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "pending">("all");
  const [search, setSearch] = useState("");
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [listError, setListError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [listLoading, setListLoading] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setListError("");
    setListLoading(true);

    requestJson<{ runs: Run[] }>("/api/runs", { signal: controller.signal })
      .then(({ runs: result }) => {
        if (controller.signal.aborted) return;
        setRuns(result);
        setActiveId((current) => current ?? result[0]?.id ?? null);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setListError(errorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false);
      });

    return () => controller.abort();
  }, [revision]);

  useEffect(() => {
    if (!activeId) return;
    const controller = new AbortController();
    setDetailError("");

    requestJson<RunDetail>(`/api/runs/${encodeURIComponent(activeId)}`, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setDetail(result);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setDetailError(errorMessage(error));
      });

    return () => controller.abort();
  }, [activeId, revision]);

  const pending = runs.filter((run) => run.status === "needs_approval");
  const searchTerm = search.trim().toLowerCase();
  const matchingRuns = searchTerm ? runs.filter(({ ticket }) =>
    ticket.subject.toLowerCase().includes(searchTerm)
    || String(ticket.senderEmail ?? "").toLowerCase().includes(searchTerm),
  ) : runs;
  const matchingPending = searchTerm
    ? matchingRuns.filter((run) => run.status === "needs_approval")
    : pending;
  const visibleRuns = filter === "pending" ? matchingPending : matchingRuns;
  const activeDetail = detail?.run.id === activeId ? detail : null;
  let emptyMessage = "No runs yet. Submit a ticket to get started.";
  if (listLoading) {
    emptyMessage = "Loading runs…";
  } else if (searchTerm) {
    emptyMessage = "No tickets match your search.";
  } else if (filter === "pending") {
    emptyMessage = "No tickets are waiting for approval.";
  }

  function chooseRun(id: string) {
    setDetailError("");
    setActiveId(id);
  }

  function selectFilter(value: "all" | "pending") {
    setFilter(value);
    const matching = value === "pending" ? matchingPending : matchingRuns;
    if (matching.length && !matching.some((run) => run.id === activeId)) {
      chooseRun(matching[0].id);
    }
  }

  return (
    <main className="workspace">
      <header className="workspace-header">
        <div className="workspace-heading">
          <span className="workspace-mark" aria-hidden="true"><i /><i /><i /></span>
          <div><h1>Triage workspace</h1><p>Support operations</p></div>
        </div>
        <button className="button primary" onClick={() => dialog.current?.showModal()}>+ New ticket</button>
      </header>

      <div className="workspace-grid">
        <section className="panel run-list" aria-labelledby="runs-title">
          <div className="panel-heading">
            <h2 id="runs-title">Ticket runs</h2>
            <button className="button quiet" onClick={() => setRevision((value) => value + 1)} disabled={listLoading}>Refresh</button>
          </div>
          <div className="run-search">
            <label htmlFor="run-search-input">Search by subject or email</label>
            <div className="run-search-controls">
              <input
                id="run-search-input"
                ref={searchInput}
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {search && (
                <button type="button" className="button quiet" onClick={() => {
                  setSearch("");
                  searchInput.current?.focus();
                }}>Clear</button>
              )}
            </div>
          </div>
          <div className="filters" aria-label="Filter ticket runs">
            <button aria-pressed={filter === "all"} onClick={() => selectFilter("all")}>All runs <span>{runs.length}</span></button>
            <button aria-pressed={filter === "pending"} onClick={() => selectFilter("pending")}>Needs approval <span>{pending.length}</span></button>
          </div>
          {listError && <p className="error inset" role="alert">{listError}</p>}
          {!listError && !visibleRuns.length && (
            <p className="list-empty" role="status">{emptyMessage}</p>
          )}
          <ul className="run-items">
            {visibleRuns.map((run) => (
              <li key={run.id}>
                <button className="run-item" aria-current={run.id === activeId ? "true" : undefined} onClick={() => chooseRun(run.id)}>
                  <strong>{run.ticket.subject}</strong>
                  <span className="run-sender">{String(run.ticket.senderEmail ?? "")}</span>
                  <span className="run-meta">
                    <Status value={String(run.status)} />
                    <time dateTime={String(run.createdAt)}>{formatDate(run.createdAt)}</time>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section className="panel detail-panel" aria-label="Selected ticket">
          {detailError && <p className="error inset" role="alert">{detailError}</p>}
          {activeDetail ? (
            <RunView key={activeDetail.run.id} detail={activeDetail} onReview={(updated) => {
              setDetail(updated);
              setRevision((value) => value + 1);
            }} />
          ) : (
            <div className="empty-detail" role="status">
              <span className="empty-mark" aria-hidden="true">≡</span>
              <h2>{activeId && !detailError ? "Loading ticket…" : "Ticket details"}</h2>
              <p>{activeId ? detailError ? "Refresh to try again." : "Fetching the selected run." : "Select a run to see its analysis, draft reply, and workflow steps."}</p>
            </div>
          )}
        </section>
      </div>

      <NewTicket dialog={dialog} onCreated={(id) => {
        setFilter("all");
        chooseRun(id);
        setRevision((value) => value + 1);
      }} />
    </main>
  );
}

function RunView({ detail, onReview }: { detail: RunDetail; onReview: (result: RunDetail) => void }) {
  const { run, steps } = detail;
  const analysis = run.analysis;
  const customer = run.enrichment?.customer;
  const pending = run.status === "needs_approval";
  const notification = steps.findLast((step) => step.name === "notify");

  return (
    <>
      <div className="detail-heading">
        <div><p className="muted"><time dateTime={String(run.createdAt)}>{formatDate(run.createdAt)}</time></p><h2>{run.ticket.subject}</h2></div>
        <Status value={String(run.status)} />
      </div>
      <div className="detail-body">
        <section className="detail-section">
          <h3>Customer message</h3>
          <p className="muted">{String(run.ticket.senderEmail ?? "")}{customer && ` · ${customer.knownCustomer ? `${customer.tier} customer` : "Unknown customer · free tier"}`}</p>
          <p className="message">{String(run.ticket.body ?? "")}</p>
        </section>
        <section className="detail-section">
          <h3>Analysis</h3>
          {analysis ? (
            <>
              <p>{analysis.summary}</p>
              <dl className="metrics">
                <div><dt>Category</dt><dd>{analysis.category.replaceAll("_", " ")}</dd></div>
                <div><dt>Urgency</dt><dd>{analysis.urgency}</dd></div>
                <div><dt>Confidence</dt><dd>{Math.round(analysis.confidence * 100)}%</dd></div>
                {analysis.requestedRefundAmount !== null && <div><dt>Refund requested</dt><dd>${analysis.requestedRefundAmount}</dd></div>}
              </dl>
            </>
          ) : <p className="muted">No analysis saved.</p>}
          {run.decisionReason && <p className="routing-reason"><strong>Routing reason</strong> {String(run.decisionReason)}</p>}
        </section>
        <section className="detail-section">
          <h3>{run.status === "approved" ? "Approved reply" : "Draft reply"}</h3>
          {pending ? <ReviewForm run={run} onReview={onReview} /> : <p className="message">{analysis?.draftReply ?? "No reply saved."}</p>}
          <p className="dispatch"><strong>Notification</strong> {notification ? stepDescription(notification) ?? String(notification.status) : pending ? "Waiting for approval" : "No dispatch recorded"}</p>
        </section>
        <section className="detail-section">
          <h3>Workflow steps</h3>
          {steps.length ? (
            <ol className="timeline">
              {steps.map((step) => (
                <li key={String(step.id)} data-status={String(step.status)}>
                  <div><strong>{stepLabels[String(step.name)] ?? String(step.name)}</strong><span className="muted">{stepDescription(step)}</span></div>
                  <span className="step-status">{String(step.status)} · {String(step.durationMs)} ms</span>
                </li>
              ))}
            </ol>
          ) : <p className="muted">No steps were recorded for this run.</p>}
        </section>
      </div>
    </>
  );
}

function stepDescription(step: Step) {
  if (step.name === "notify") return dispatchLabels[step.details?.outcome ?? String(step.status)];
  if (step.name === "human_review" && typeof step.details?.reviewerNote === "string") return step.details.reviewerNote;
  return undefined;
}

function ReviewForm({ run, onReview }: { run: Run; onReview: (result: RunDetail) => void }) {
  const [reply, setReply] = useState(run.analysis?.draftReply ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState("");

  async function review(action: "approve" | "reject") {
    setBusy(action);
    setError("");
    try {
      const result = await postJson<RunDetail>(`/api/runs/${encodeURIComponent(run.id)}/${action}`, {
        editedReply: action === "approve" ? reply.trim() : undefined,
        reviewerNote: note.trim() || undefined,
      });
      onReview(result);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <form className="fields" onSubmit={(event) => { event.preventDefault(); void review("approve"); }}>
      <textarea aria-label="Draft reply" value={reply} onChange={(event) => setReply(event.target.value)} rows={5} maxLength={10000} disabled={busy !== null} required />
      <label>Reviewer note <span className="muted">(optional)</span>
        <textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={5000} disabled={busy !== null} />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button className="button reject" type="button" disabled={busy !== null} onClick={() => void review("reject")}>{busy === "reject" ? "Rejecting…" : "Reject"}</button>
        <button className="button primary" disabled={busy !== null || !reply.trim()}>{busy === "approve" ? "Approving…" : "Approve reply"}</button>
      </div>
    </form>
  );
}

function NewTicket({ dialog, onCreated }: { dialog: React.RefObject<HTMLDialogElement | null>; onCreated: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      const input = Object.fromEntries(new FormData(form));
      const result = await postJson<{ runId: string }>("/api/ingest", input);
      form.reset();
      dialog.current?.close();
      onCreated(result.runId);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog className="ticket-dialog" aria-labelledby="new-ticket-title" ref={dialog} onCancel={(event) => { if (busy) event.preventDefault(); }} onClose={() => setError("")}>
      <h2 id="new-ticket-title">New ticket</h2>
      <form className="fields" onSubmit={submit}>
        <label>Sender email<input name="senderEmail" type="email" placeholder="customer@example.com" autoComplete="email" required /></label>
        <label>Subject<input name="subject" minLength={3} maxLength={200} required /></label>
        <label>Message<textarea name="body" rows={6} minLength={5} maxLength={5000} required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button className="button quiet" type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
          <button className="button primary" disabled={busy}>{busy ? "Analyzing…" : "Submit ticket"}</button>
        </div>
      </form>
    </dialog>
  );
}
