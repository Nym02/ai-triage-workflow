# SRS: AI Triage & Action Workflow Engine

**Version:** 1.1  
**Target Stack:** Next.js (App Router, JavaScript, Tailwind CSS), Zod, Turso / libSQL (`@libsql/client`), Ollama Cloud API  
**Hosting Target:** Vercel (Free Hobby Tier) + Turso (Free Tier)

---

## 1. Scope & Architecture
The system is a unified full-stack **Next.js (App Router)** application with API routes, a single-page operations dashboard, and a CLI evaluation runner. It processes inbound support/ops tickets through a deterministic multi-step pipeline combining LLM structured extraction, SQLite (`@libsql/client`) enrichment, rule-based risk routing, human-in-the-loop (HITL) approval, and webhook notifications.

### Directory Layout
```text
ai-triage-workflow/
├── package.json
├── .env.example
├── README.md
├── app/
│   ├── layout.js                  # Root layout + metadata
│   ├── page.js                    # 1-page Operations Dashboard (Submit, Approval Queue, Trace Viewer)
│   └── api/
│       ├── health/route.js        # GET /api/health
│       ├── ingest/route.js        # POST /api/ingest
│       └── runs/
│           ├── route.js           # GET /api/runs
│           └── [id]/
│               ├── route.js       # GET /api/runs/:id
│               ├── approve/route.js
│               └── reject/route.js
├── lib/
│   ├── db.js                      # @libsql/client (local file:data/triage.db or Turso cloud) + seed
│   ├── schemas.js                 # Zod schemas for input & LLM structured output
│   ├── llm.js                     # Pluggable LLM adapter (Mock Mode + Ollama Cloud) + Zod retry
│   ├── workflow.js                # Pipeline orchestrator & deterministic risk router
│   └── notifier.js                # Discord/Slack webhook dispatcher + local fallback
└── eval/
    ├── test_cases.json            # 15–20 labeled test tickets
    └── run_eval.js                # Automated accuracy, schema pass rate, & latency runner
```

---

## 2. Data Models & Schemas

### 2.1 Inbound Ticket Schema (`TicketInputSchema`)
| Field | Type | Required | Constraints |
| :--- | :--- | :--- | :--- |
| `senderEmail` | `string` | Yes | Valid email format |
| `subject` | `string` | Yes | Min 3 chars, max 200 chars |
| `body` | `string` | Yes | Min 5 chars, max 5000 chars |
| `source` | `string` | No | Default `"web_form"` (`"email" \| "web_form" \| "api"`) |

### 2.2 LLM Structured Output Schema (`LlmAnalysisSchema`)
| Field | Type | Constraints |
| :--- | :--- | :--- |
| `category` | `enum` | `"billing" \| "technical" \| "account" \| "feature_request" \| "spam"` |
| `urgency` | `enum` | `"low" \| "medium" \| "high" \| "critical"` |
| `sentiment` | `enum` | `"positive" \| "neutral" \| "negative"` |
| `requestedRefundAmount` | `number \| null` | Non-negative number or `null` |
| `summary` | `string` | 1–2 concise sentences |
| `draftReply` | `string` | Actionable, polite customer response |
| `confidence` | `number` | Float between `0.0` and `1.0` |

### 2.3 Database Tables (SQLite / Turso via `@libsql/client`)
1. **`customers`**
   * `email` (TEXT PRIMARY KEY)
   * `name` (TEXT)
   * `tier` (TEXT: `"free" | "pro" | "enterprise"`)
   * `account_age_days` (INTEGER)
   * `open_tickets` (INTEGER)
2. **`known_issues`**
   * `id` (TEXT PRIMARY KEY)
   * `title` (TEXT)
   * `keywords` (TEXT JSON array)
   * `status` (TEXT: `"investigating" | "active" | "resolved"`)
3. **`workflow_runs`**
   * `id` (TEXT PRIMARY KEY)
   * `sender_email`, `subject`, `body`, `source` (TEXT)
   * `status` (TEXT: `"processing" | "auto_resolved" | "needs_approval" | "approved" | "rejected" | "spam_filtered" | "failed"`)
   * `decision_reason` (TEXT)
   * `analysis_json` (TEXT JSON)
   * `enrichment_json` (TEXT JSON)
   * `total_duration_ms` (INTEGER)
   * `created_at`, `updated_at` (TEXT ISO timestamp)
4. **`workflow_steps`**
   * `id` (INTEGER PRIMARY KEY AUTOINCREMENT)
   * `run_id` (TEXT FK → `workflow_runs.id`)
   * `step_name` (TEXT: `"validate_input" | "llm_extract" | "context_enrich" | "risk_route" | "notify" | "human_review"`)
   * `status` (TEXT: `"success" | "retry" | "skipped" | "failed"`)
   * `duration_ms` (INTEGER)
   * `details_json` (TEXT JSON)
   * `created_at` (TEXT ISO timestamp)

### 2.4 Database Connection Strategy (`lib/db.js`)
* **Local Development:** If `TURSO_DATABASE_URL` is unset, defaults to `file:data/triage.db` (auto-creating the `data/` folder, tables, and seed data).
* **Production (Vercel + Turso):** Connects to `TURSO_DATABASE_URL` with `TURSO_AUTH_TOKEN`.

---

## 3. API Specification (Next.js App Router)

| Method | Endpoint | Request Body | Response (`200`/`201`) | Error Codes |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | — | `{ ok, provider, mockMode, dbMode }` | `500` |
| `POST` | `/api/ingest` | `{ senderEmail, subject, body, source? }` | Full `workflow_run` object + `steps[]` | `400` (Zod), `500` |
| `GET` | `/api/runs` | Query: `?status=...` | `{ runs: [...] }` (ordered newest first) | `500` |
| `GET` | `/api/runs/:id` | — | `{ run, steps }` | `404` |
| `POST` | `/api/runs/:id/approve` | `{ editedReply?, reviewerNote? }` | Updated `{ run, steps }` | `400`, `404` |
| `POST` | `/api/runs/:id/reject` | `{ reviewerNote? }` | Updated `{ run, steps }` | `400`, `404` |

---

## 4. Workflow State Machine & Business Rules

### 4.1 Execution Sequence
1. **`validate_input`**: Parse request against `TicketInputSchema`. Reject `400` on failure.
2. **`llm_extract`**: Call configured LLM provider. Parse JSON and validate against `LlmAnalysisSchema`.
   * *Retry Policy:* Up to **2 retries** if JSON parsing or Zod validation fails, passing the Zod error message back to the LLM.
3. **`context_enrich`**: Query `customers` by `senderEmail` (default to `{ tier: "free", knownCustomer: false }` if not found) and match `known_issues` against ticket text.
4. **`risk_route`** (Deterministic Rules):
   * **Rule 1 (`spam_filtered`):** `category === "spam" && confidence >= 0.85`
   * **Rule 2 (`needs_approval`):** Any of:
     * `requestedRefundAmount !== null && requestedRefundAmount > 50`
     * `customer.tier === "enterprise" && sentiment === "negative"`
     * `urgency === "critical"`
     * `confidence < 0.80`
   * **Rule 3 (`auto_resolved`):** All other valid tickets.
5. **`notify`**:
   * Triggered automatically for `auto_resolved`, or upon `POST /api/runs/:id/approve`.
   * Sends formatted payload to `WEBHOOK_URL` (Discord/Slack) if configured; otherwise records a simulated local dispatch step.

---

## 5. LLM & Evaluation Requirements

### 5.1 Pluggable LLM Adapter (`lib/llm.js`)
* Controlled via `LLM_PROVIDER` env var: `mock` (default if `OLLAMA_API_KEY` is unset) or `ollama`.
* **Ollama Cloud:** Calls `https://ollama.com/api/chat` with `Authorization: Bearer $OLLAMA_API_KEY`, `model: process.env.OLLAMA_MODEL || "gemma4:31b"`, `format: "json"`, and `stream: false`.
* **Mock Mode:** Deterministic keyword + heuristic analyzer that exercises all categories, refund amounts, urgency levels, and low-confidence edge cases so the entire app and eval suite work offline with zero API cost.

### 5.2 Evaluation Harness (`eval/run_eval.js`)
* Reads `eval/test_cases.json` (15–20 diverse tickets with `expectedCategory` and `expectedStatus`).
* Executes each ticket through the workflow engine.
* Prints a CLI summary report:
  * Total cases, Passed, Failed
  * **Category Accuracy (%)**
  * **Routing Decision Accuracy (%)**
  * **Schema Validation Pass Rate (%)**
  * **Average Latency (ms)**

---

## 6. Non-Functional Requirements
* **Startup:** `npm install && npm run dev` starts on `http://localhost:3000` with automatic SQLite table creation and seed data.
* **Resilience:** No unhandled promise rejections; failed LLM/webhook calls log a `failed` step in `workflow_steps` and return structured JSON errors.
* **Security:** `.env.local` / `.env` excluded via `.gitignore`; `OLLAMA_API_KEY` and `TURSO_AUTH_TOKEN` remain server-side only.
