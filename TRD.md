# Technical Requirements Document (TRD)
## Time-Off Microservice
**Version:** 1.0  
**Author:** Take-Home Assessment Submission  
**Date:** April 2025  
**Stack:** NestJS · TypeORM · SQLite · TypeScript

---

## 1. Executive Summary

ReadyOn needs a backend microservice that manages the full lifecycle of employee time-off requests while staying synchronized with an external Human Capital Management (HCM) system (e.g., Workday, SAP). The HCM is the authoritative source of truth for leave balances, but ReadyOn must operate defensively — the HCM can be slow, unavailable, or may update balances out-of-band without notifying ReadyOn.

This document describes the architecture, API design, data model, synchronization strategy, failure modes, and engineering tradeoffs of the Time-Off Microservice.

---

## 2. Problem Statement & Challenges

### 2.1 Dual-Write Consistency
Two systems — ReadyOn and HCM — can mutate the same balance, but only HCM is authoritative. If an employee has 10 days of leave and requests 2 on ReadyOn, both systems must agree. This creates a classic distributed systems problem: **how do you keep two sources of truth consistent without making HCM a synchronous blocker on every user action?**

### 2.2 Out-of-Band Balance Changes
The HCM performs balance changes that ReadyOn has no control over:
- **Work anniversary bonuses**: Extra leave credited on employee anniversaries.
- **Year-start refreshes**: Full balance reset at the start of a leave year.
- **Manager overrides**: Direct HCM edits by HR admins.
- **Carryover rules**: Automatic addition of unused days from prior period.

ReadyOn must detect these changes and reconcile its local view — otherwise employees see stale, incorrect balances.

### 2.3 Race Conditions
If an employee submits two simultaneous requests (e.g., browser double-click, or two devices), both might check the local balance, see sufficient days, and both succeed — resulting in a double-deduction that puts the balance below zero. This must be prevented atomically.

### 2.4 HCM Unreliability
The HCM API is an external dependency. It can:
- Be temporarily unavailable (5xx, network timeouts).
- Return slow responses under load.
- Return business errors (4xx) for invalid combinations of dimensions or insufficient balance.

A hard dependency on HCM for every approval would make ReadyOn brittle and degraded when HCM is down.

### 2.5 Idempotency on Retry
Network failures may cause ReadyOn to retry a deduct call to HCM. Without idempotency control, a retry could deduct days twice. The HCM may or may not implement native idempotency — we must assume it does not and guard at our layer.

---

## 3. Personas & Use Cases

| Persona | Key Need |
|---|---|
| **Employee** | See accurate, real-time balance. Submit requests and get instant feedback. Cancel pending/approved requests. |
| **Manager** | Review pending requests with valid balance data. Approve or reject with confidence. |
| **HR System / HCM** | Push bulk balance updates (batch). ReadyOn reflects them accurately and promptly. |
| **Ops/Engineering** | Monitor sync health, debug drift, replay failed syncs. |

---

## 4. Architecture Overview

```
┌─────────────────────────────────────────────────────────┐
│                  Time-Off Microservice                  │
│                                                         │
│  ┌─────────────────┐     ┌──────────────────────────┐  │
│  │  TimeOff Module │     │     Balance Module        │  │
│  │  ─────────────  │     │  ────────────────────     │  │
│  │  TimeOffService │────►│  BalanceService           │  │
│  │  TimeOffCtrl    │     │  BalanceController        │  │
│  └────────┬────────┘     └────────────┬─────────────┘  │
│           │                           │                 │
│           ▼                           ▼                 │
│      ┌──────────┐              ┌────────────┐          │
│      │ SQLite   │              │  HcmService│          │
│      │ (TypeORM)│              │  (HTTP)    │          │
│      └──────────┘              └─────┬──────┘          │
│                                      │                 │
└──────────────────────────────────────┼─────────────────┘
                                       │  REST
                              ┌────────▼──────────┐
                              │   HCM System      │
                              │  (Workday/SAP)    │
                              └───────────────────┘
```

**Key design principles:**
1. **Local-first reads**: Balance queries always serve from local SQLite — never block on HCM.
2. **HCM-validated writes**: Approvals validate against HCM in real-time but degrade gracefully.
3. **Idempotent mutations**: All HCM calls carry a stable `transactionId` UUID.
4. **Scheduled reconciliation**: A cron job re-syncs all balances every 15 minutes.

---

## 5. Data Model

### 5.1 `leave_balance`

| Column | Type | Description |
|---|---|---|
| `id` | UUID PK | |
| `employee_id` | VARCHAR | |
| `location_id` | VARCHAR | Dimension from HCM (country/office) |
| `leave_type` | VARCHAR | e.g. ANNUAL, SICK, PARENTAL |
| `total_days` | DECIMAL | Authoritative total from HCM |
| `used_days` | DECIMAL | Approved requests (locally tracked) |
| `pending_days` | DECIMAL | Sum of PENDING requests (locked) |
| `drift_flagged` | BOOLEAN | Set if last sync showed significant drift |
| `last_synced_at` | DATETIME | Timestamp of last successful HCM sync |
| `version` | INT | Optimistic lock counter |
| `created_at` / `updated_at` | DATETIME | |

**Unique constraint:** `(employee_id, location_id, leave_type)`.

**Computed field:** `availableDays = total_days - used_days - pending_days`.

### 5.2 `time_off_request`

| Column | Type | Description |
|---|---|---|
| `id` | UUID PK | |
| `employee_id` | VARCHAR | |
| `location_id` | VARCHAR | |
| `leave_type` | VARCHAR | |
| `start_date` / `end_date` | DATE | |
| `days_requested` | DECIMAL | |
| `status` | ENUM | PENDING \| APPROVED \| REJECTED \| CANCELLED |
| `reason` | TEXT | Optional employee note |
| `manager_id` | VARCHAR | Set on approve/reject |
| `hcm_transaction_id` | UUID UNIQUE | Idempotency key for HCM API calls |
| `hcm_error` | TEXT | Last HCM error message |
| `hcm_unconfirmed` | BOOLEAN | True if approved without HCM confirmation |
| `version` | INT | Optimistic lock |

### 5.3 `sync_log`

Audit table for every HCM sync operation. Used for debugging, operational alerting, and compliance reporting.

---

## 6. API Design

### 6.1 Authentication
All endpoints require an `X-API-Key` header. In production, this would be replaced with JWT/OAuth2 with role claims.

### 6.2 Time-Off Request Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/time-off/requests` | Submit new request (→ PENDING) |
| `GET` | `/time-off/requests` | List requests; filter by `employeeId`, `status` |
| `GET` | `/time-off/requests/:id` | Fetch single request |
| `PATCH` | `/time-off/requests/:id/approve` | Approve PENDING → APPROVED (or auto-REJECTED on HCM fail) |
| `PATCH` | `/time-off/requests/:id/reject` | Reject PENDING → REJECTED |
| `PATCH` | `/time-off/requests/:id/cancel` | Cancel PENDING/APPROVED → CANCELLED |

### 6.3 Balance Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/balances` | Query balances by `employeeId`, `locationId`, `leaveType` |
| `POST` | `/balances/sync/:employeeId` | Real-time HCM sync for one employee |
| `POST` | `/balances/batch-sync` | Ingest full HCM batch payload |

### 6.4 Swagger / OpenAPI
Available at `GET /api/docs` when the service is running.

---

## 7. State Machine

```
                    ┌──────────────────────────────────┐
                    │           PENDING                 │
                    │  (pending_days += daysRequested)  │
                    └──────┬──────────┬────────┬────────┘
                           │          │        │
                    approve│    reject│        │cancel
                           │          │        │
               ┌───────────▼──┐  ┌───▼───┐  ┌─▼──────┐
               │   APPROVED   │  │REJECTED│  │CANCELLED│
               │(used +=days, │  │(pending│  │(pending │
               │ pending -=)  │  │ -=)    │  │ -=)     │
               └──────┬───────┘  └───────┘  └─────────┘
                      │
                 cancel│  (HCM reversal + used -=)
                      │
               ┌──────▼───────┐
               │  CANCELLED   │
               └──────────────┘
```

**Rules:**
- Only `PENDING` requests can be approved or rejected.
- Both `PENDING` and `APPROVED` requests can be cancelled.
- Cancelling an `APPROVED` request triggers a HCM reversal call.
- `REJECTED` and `CANCELLED` are terminal states.

---

## 8. Synchronization Strategy

### 8.1 On-Submit (Pre-lock)
When an employee submits a request, ReadyOn **locally** reserves the days in `pending_days`. This is an atomic, transactional operation using SQLite's serializable isolation. No HCM call is made at submission time.

**Rationale:** HCM calls at submission would slow down the employee experience and create a hard dependency on HCM availability for every request submission.

### 8.2 On-Approve (Double-Validation)
When a manager approves a request:
1. **Local check** (already passed at submission via pending lock).
2. **HCM real-time call** (`GET /hcm/balances`) to confirm HCM still agrees.
3. **HCM deduct call** (`POST /hcm/balances/deduct`) with the idempotency `transactionId`.
4. **Local commit**: move `pending_days` → `used_days`.

If step 2 or 3 fails:
- **4xx (business error)**: Auto-reject with the HCM error message.
- **5xx / timeout**: Approve with `hcmUnconfirmed = true` (fallback to local balance).

### 8.3 Real-Time Sync (`POST /balances/sync/:employeeId`)
Fetches a single employee's balance from HCM and upserts the local record. Updates `total_days` from HCM. Does **not** overwrite `used_days` or `pending_days` (those are locally authoritative).

### 8.4 Batch Sync (`POST /balances/batch-sync`)
Accepts the full corpus from HCM. Processes all records in a single SQLite transaction using upsert semantics. Detects drift (where `|local.total_days - hcm.total_days| > DRIFT_THRESHOLD_DAYS`) and sets the `drift_flagged` field. Returns a summary with drift warnings.

### 8.5 Scheduled Reconciliation (`@Cron`)
Every 15 minutes, the service iterates all known balances, calls the HCM real-time API for each, and updates `total_days`. This is the primary mechanism for catching out-of-band changes like anniversary bonuses. Results are logged in `sync_log`.

---

## 9. Failure Modes & Mitigations

| Failure | Detection | Mitigation |
|---|---|---|
| HCM unreachable at approval | `getBalance()` returns `null` | Approve with `hcmUnconfirmed=true`; reconcile on next scheduled sync |
| HCM returns 4xx (bad dimensions) | HTTP error bubbled up | Auto-reject request; release pending days; log `hcm_error` |
| HCM returns 4xx (insufficient balance) | Balance check in `HcmService` | Auto-reject; release pending days; log `hcm_error` |
| Double-submission race condition | SQLite transaction + optimistic lock | Second request fails with "Insufficient balance" |
| Duplicate deduct retry to HCM | `transactionId` sent with every call | HCM (or our layer) deduplicates via transaction UUID |
| Balance drift (anniversary bonus) | Drift detection in batch/scheduled sync | `drift_flagged=true`; warning logged; total updated |
| Cancelling approved request, HCM reversal fails | Try/catch with logger | Cancel locally anyway; log error; ops can manually reconcile |

---

## 10. Concurrency & Locking

### Optimistic Locking
Every `leave_balance` and `time_off_request` entity has a `@VersionColumn()`. TypeORM appends `WHERE version = N` to all updates, throwing `OptimisticLockVersionMismatchError` if another writer modified the record concurrently.

### SQLite Transactions
All balance mutations (`reservePendingDays`, `confirmUsedDays`, `releasePendingDays`, `releaseUsedDays`) wrap their read-modify-write in a `dataSource.transaction()`. SQLite's file-level write serialization ensures these are atomic even without row-level locking.

### Why Not Pessimistic Locking?
SQLite does not support `SELECT FOR UPDATE`. Optimistic locking + transactions is the idiomatic approach for SQLite. For horizontal scaling with a shared DB (PostgreSQL), we would switch to pessimistic row-level locks.

---

## 11. Alternatives Considered

### Alternative A: Sync on Every Request Submission
**Idea:** Call HCM before every submission to get the latest balance, then deduct immediately.  
**Rejected because:**
- Creates hard latency dependency on HCM for employee UX.
- If HCM is slow, submission feels slow.
- Doesn't solve the race condition (two simultaneous submissions would both pass the HCM check before either is saved).
- Local `pending_days` tracking with atomic SQLite transactions is more reliable.

### Alternative B: Event-Driven (Kafka/RabbitMQ)
**Idea:** HCM publishes events; ReadyOn consumes them asynchronously.  
**Not chosen for this scope because:**
- Adds significant infrastructure complexity (message broker).
- Requires HCM to have event publishing capability (not stated).
- Polling/batch is simpler and sufficient for the described use case.
- Would be the right choice at scale (>10k employees, multi-region).

### Alternative C: PostgreSQL Instead of SQLite
**Idea:** Use PostgreSQL for proper row-level locking (`SELECT FOR UPDATE`).  
**Not chosen because:** Assessment specifies SQLite. However, the architecture is designed to allow a drop-in replacement by changing the TypeORM driver. Documented in README.

### Alternative D: Microservice with Message Queue for Approval
**Idea:** Decouple approval from HCM call using a work queue (BullMQ).  
**Not chosen for MVP because:** Adds complexity. The current synchronous approach with graceful fallback achieves the same resilience goal for the described scale. Would be Phase 2.

### Alternative E: HCM as Pure Source of Truth (No Local Cache)
**Idea:** Never store balances locally; always fetch from HCM.  
**Rejected because:**
- Requires HCM to always be available for any balance read.
- No way to track `pending_days` across the approval lifecycle.
- Terrible employee UX when HCM is slow.
- Doesn't solve the race condition problem.

---

## 12. Security Considerations

- All endpoints are protected by `X-API-Key` header guard.
- In production: replace with JWT with `employee` / `manager` role claims.
- Managers can only call `approve`/`reject` — the system relies on `managerId` being passed in the body (assessment scope).
- No PII is stored beyond employee and location IDs.
- SQLite file should be on encrypted storage in production.

---

## 13. Observability

- **Logging:** NestJS built-in Logger on all service methods. Warnings on HCM unavailability, drift, retry attempts.
- **Sync Audit:** Every sync operation (real-time, batch, scheduled) is recorded in `sync_log` with status and error details.
- **Swagger:** Full OpenAPI spec at `/api/docs` for integration teams.
- **Health endpoint:** `GET /health` (can be extended with DB connectivity check).

---

## 14. Future Improvements (Out of Scope)

1. **JWT authentication** with employee/manager role distinction.
2. **BullMQ job queue** for async HCM deductions at scale.
3. **WebSocket notifications** to push approval status to employees in real time.
4. **PostgreSQL migration** for horizontal scaling.
5. **Webhook receiver** for HCM push notifications instead of polling.
6. **Soft-delete** on requests with full audit history.
7. **Multi-day leave validation** (skip weekends/holidays based on location calendar).
