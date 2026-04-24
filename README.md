# Time-Off Microservice

> **Take-home assessment submission.** NestJS + SQLite microservice for managing employee time-off request lifecycles and HCM balance synchronization.

---

## Project Structure

```
wizdaa_assessment/
├── apps/
│   ├── time-off-service/     # Main microservice (port 3000)
│   │   ├── src/
│   │   │   ├── balance/      # Balance management + HCM sync
│   │   │   ├── time-off/     # Request lifecycle (PENDING→APPROVED/REJECTED/CANCELLED)
│   │   │   ├── hcm/          # HCM HTTP client (retry, idempotency)
│   │   │   └── common/       # Guards, filters
│   │   └── test/
│   │       ├── unit/         # Pure service unit tests (all deps mocked)
│   │       └── e2e/          # Full HTTP integration tests (in-memory SQLite)
│   └── hcm-mock/             # Mock HCM server (port 3001) with balance simulation
├── TRD.md                    # Technical Requirements Document
└── README.md
```

---

## Prerequisites

- Node.js v18+ (tested on v24)
- npm v9+

---

## Setup

### 1. Fix npm permissions (if needed)
```bash
sudo chown -R $(whoami) ~/.npm
```

### 2. Install all dependencies
```bash
# From the repo root
cd apps/time-off-service && npm install
cd ../hcm-mock && npm install
```

### 3. Configure environment
The `.env` files are pre-configured for local development. Key variables for `time-off-service`:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Service port |
| `HCM_BASE_URL` | `http://localhost:3001` | URL of the HCM server (mock or real) |
| `API_KEY` | `readyon-dev-key-2024` | X-API-Key for all requests |
| `DB_PATH` | `./data/time_off.sqlite` | SQLite database path |
| `HCM_SYNC_SCHEDULE` | `*/15 * * * *` | Cron for scheduled reconciliation |
| `DRIFT_THRESHOLD_DAYS` | `5` | Drift warning threshold (days) |
| `HCM_MAX_RETRIES` | `3` | Retry attempts on transient HCM errors |
| `HCM_TIMEOUT_MS` | `5000` | HCM request timeout |

---

## Running the Services

### Start the HCM Mock Server (do this first)
```bash
cd apps/hcm-mock
npm run start:dev
# Listening on http://localhost:3001
```

### Start the Time-Off Microservice
```bash
cd apps/time-off-service
npm run start:dev
# Listening on http://localhost:3000
# Swagger: http://localhost:3000/api/docs
```

---

## API Quick Reference

All requests require `X-API-Key: readyon-dev-key-2024` header.

### Seed a balance (required before requests)
```bash
curl -X POST http://localhost:3000/balances/batch-sync \
  -H "Content-Type: application/json" \
  -H "X-API-Key: readyon-dev-key-2024" \
  -d '{
    "balances": [
      { "employeeId": "emp-001", "locationId": "loc-us-east", "leaveType": "ANNUAL", "totalDays": 20, "usedDays": 3 }
    ]
  }'
```

### Submit a time-off request
```bash
curl -X POST http://localhost:3000/time-off/requests \
  -H "Content-Type: application/json" \
  -H "X-API-Key: readyon-dev-key-2024" \
  -d '{
    "employeeId": "emp-001",
    "locationId": "loc-us-east",
    "leaveType": "ANNUAL",
    "startDate": "2025-07-01",
    "endDate": "2025-07-05",
    "daysRequested": 5,
    "reason": "Summer vacation"
  }'
```

### Approve a request
```bash
curl -X PATCH http://localhost:3000/time-off/requests/{id}/approve \
  -H "Content-Type: application/json" \
  -H "X-API-Key: readyon-dev-key-2024" \
  -d '{ "managerId": "mgr-001" }'
```

### Check balance
```bash
curl "http://localhost:3000/balances?employeeId=emp-001&locationId=loc-us-east" \
  -H "X-API-Key: readyon-dev-key-2024"
```

### Simulate an anniversary bonus (on the HCM mock)
```bash
curl -X POST http://localhost:3001/hcm/simulate/anniversary-bonus \
  -H "Content-Type: application/json" \
  -d '{ "employeeId": "emp-001", "locationId": "loc-us-east", "leaveType": "ANNUAL", "bonusDays": 5 }'
```

---

## Running Tests

### Unit Tests
```bash
cd apps/time-off-service
npm test
```

### Unit Tests + Coverage Report
```bash
cd apps/time-off-service
npm run test:cov
# Opens coverage report in ./coverage/lcov-report/index.html
```

### E2E Tests
```bash
cd apps/time-off-service
npm run test:e2e
```

> **Note:** E2E tests use an in-memory SQLite database and a fully mocked HCM HTTP layer. No external services are needed.

---

## Test Coverage

| File | Statements | Branches | Functions |
|---|---|---|---|
| `balance.service.ts` | ≥ 85% | ≥ 75% | ≥ 90% |
| `time-off.service.ts` | ≥ 90% | ≥ 85% | 100% |
| `hcm.service.ts` | ≥ 85% | ≥ 80% | 100% |

Coverage report is generated at `apps/time-off-service/coverage/`.

---

## Test Scenarios Covered

| Scenario | Layer | File |
|---|---|---|
| Balance CRUD and filtering | Unit | `balance.service.spec.ts` |
| HCM sync success / HCM down | Unit | `balance.service.spec.ts` |
| Reserve pending — success | Unit | `balance.service.spec.ts` |
| Reserve pending — insufficient | Unit | `balance.service.spec.ts` |
| Batch sync with drift warning | Unit | `balance.service.spec.ts` |
| Create request — happy path | Unit | `time-off.service.spec.ts` |
| Create — invalid date range | Unit | `time-off.service.spec.ts` |
| Create — insufficient balance | Unit | `time-off.service.spec.ts` |
| Approve — HCM confirms | Unit | `time-off.service.spec.ts` |
| Approve — HCM insufficient | Unit | `time-off.service.spec.ts` |
| Approve — HCM deduct fails | Unit | `time-off.service.spec.ts` |
| Approve — HCM unreachable (fallback) | Unit | `time-off.service.spec.ts` |
| Approve — already approved (409) | Unit | `time-off.service.spec.ts` |
| Approve — HCM 4xx business error | Unit | `time-off.service.spec.ts` |
| Reject PENDING — success | Unit | `time-off.service.spec.ts` |
| Reject non-PENDING (409) | Unit | `time-off.service.spec.ts` |
| Cancel PENDING — pending released | Unit | `time-off.service.spec.ts` |
| Cancel APPROVED — HCM reversal | Unit | `time-off.service.spec.ts` |
| Cancel APPROVED — HCM unconfirmed (skip reversal) | Unit | `time-off.service.spec.ts` |
| Cancel APPROVED — HCM reversal fails (still cancels) | Unit | `time-off.service.spec.ts` |
| Cancel REJECTED (400) | Unit | `time-off.service.spec.ts` |
| HCM getBalance — success | Unit | `hcm.service.spec.ts` |
| HCM getBalance — ECONNREFUSED (null) | Unit | `hcm.service.spec.ts` |
| HCM getBalance — 5xx retry exhausted | Unit | `hcm.service.spec.ts` |
| HCM deduct — success | Unit | `hcm.service.spec.ts` |
| HCM deduct — 4xx throws HttpException | Unit | `hcm.service.spec.ts` |
| HCM deduct — 503 retries 3x | Unit | `hcm.service.spec.ts` |
| Full: submit → approve → balance updated | E2E | `time-off.e2e-spec.ts` |
| Full: submit → reject → balance released | E2E | `time-off.e2e-spec.ts` |
| Submit exceeding balance (422) | E2E | `time-off.e2e-spec.ts` |
| HCM reports insufficient at approval (auto-reject) | E2E | `time-off.e2e-spec.ts` |
| HCM down → approved with hcmUnconfirmed=true | E2E | `time-off.e2e-spec.ts` |
| Batch sync — full corpus | E2E | `time-off.e2e-spec.ts` |
| Batch sync — drift detection | E2E | `time-off.e2e-spec.ts` |
| Real-time sync updates totalDays | E2E | `time-off.e2e-spec.ts` |
| Missing API key → 401 | E2E | `time-off.e2e-spec.ts` |
| Wrong API key → 401 | E2E | `time-off.e2e-spec.ts` |
| Missing required fields → 400 | E2E | `time-off.e2e-spec.ts` |
| Negative daysRequested → 400 | E2E | `time-off.e2e-spec.ts` |
| Non-existent request → 404 | E2E | `time-off.e2e-spec.ts` |
| Cancel APPROVED → HCM deduct + reverse both called | E2E | `time-off.e2e-spec.ts` |

---

## HCM Mock Server

The `hcm-mock` app simulates Workday/SAP with real business logic:

| Endpoint | Description |
|---|---|
| `GET /hcm/balances` | Real-time balance lookup |
| `POST /hcm/balances/deduct` | Deduct days (with idempotency) |
| `POST /hcm/balances/reverse` | Reverse a deduction |
| `GET /hcm/batch` | Return full corpus of all balances |
| `POST /hcm/simulate/anniversary-bonus` | Add bonus days to trigger drift |
| `POST /hcm/simulate/reset` | Reset all balances to seed state |

**Seed data** (available by default):
- `emp-001 / loc-us-east / ANNUAL`: 20 total, 3 used
- `emp-001 / loc-us-east / SICK`: 10 total, 1 used
- `emp-002 / loc-us-west / ANNUAL`: 15 total, 0 used
- `emp-003 / loc-eu-west / ANNUAL`: 25 total, 10 used
- `emp-low / loc-us-east / ANNUAL`: 2 total, 1 used ← for testing insufficient balance

---

## Architecture Decisions

See [`TRD.md`](./TRD.md) for the full Technical Requirements Document including:
- All challenges and failure modes
- Synchronization strategy
- Concurrency and locking approach
- Alternatives considered with tradeoffs

---

## Scaling Notes

This service is built for SQLite (as required). For production scale:

| Concern | SQLite Approach | Production Recommendation |
|---|---|---|
| Concurrency | Optimistic locks + transactions | PostgreSQL `SELECT FOR UPDATE` |
| Horizontal scale | Single node (file DB) | PostgreSQL + Redis distributed lock |
| HCM async | Synchronous with fallback | BullMQ job queue |
| Balance events | Cron polling | Kafka/SQS consumer |

The codebase is structured to allow a TypeORM driver swap from `better-sqlite3` to `pg` with minimal changes.
