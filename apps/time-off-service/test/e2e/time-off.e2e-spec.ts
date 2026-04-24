import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { HttpService } from '@nestjs/axios';
import { of } from 'rxjs';
import { AllExceptionsFilter } from '../../src/common/filters/http-exception.filter';
import { BalanceModule } from '../../src/balance/balance.module';
import { TimeOffModule } from '../../src/time-off/time-off.module';
import { HcmModule } from '../../src/hcm/hcm.module';
import { LeaveBalance } from '../../src/balance/entities/leave-balance.entity';
import { SyncLog } from '../../src/balance/entities/sync-log.entity';
import { TimeOffRequest } from '../../src/time-off/entities/time-off-request.entity';
import { RequestStatus } from '../../src/time-off/entities/time-off-request.entity';

const API_KEY = 'readyon-dev-key-2024';
const HEADERS = { 'x-api-key': API_KEY };

/**
 * Build the full NestJS app with an in-memory SQLite DB and a mocked HCM HTTP layer.
 * `hcmMock` is the object we mutate per-test to control HCM responses.
 */
async function buildApp(hcmMock: { get: jest.Mock; post: jest.Mock }) {
  const module: TestingModule = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        load: [() => ({
          API_KEY,
          HCM_BASE_URL: 'http://hcm-mock',
          HCM_MAX_RETRIES: 1,
          HCM_TIMEOUT_MS: 500,
          DRIFT_THRESHOLD_DAYS: 5,
          HCM_SYNC_SCHEDULE: '0 0 31 2 *', // never fires in tests
        })],
      }),
      ScheduleModule.forRoot(),
      TypeOrmModule.forRoot({
        type: 'sqlite',
        database: ':memory:',
        entities: [LeaveBalance, SyncLog, TimeOffRequest],
        synchronize: true,
        dropSchema: false,
      }),
      BalanceModule,
      TimeOffModule,
      HcmModule,
    ],
  })
    .overrideProvider(HttpService)
    .useValue({ get: hcmMock.get, post: hcmMock.post })
    .compile();

  const app = module.createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.init();
  return app;
}

const makeAxiosResp = (data: any, status = 200) =>
  of({ data, status, statusText: 'OK', headers: {}, config: {} });

describe('Time-Off E2E — Happy Path', () => {
  let app: INestApplication;
  const hcmMock = { get: jest.fn(), post: jest.fn() };

  beforeAll(async () => {
    app = await buildApp(hcmMock);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    // Default: HCM has 20 total, 3 used → 17 available
    hcmMock.get.mockReturnValue(
      makeAxiosResp({ employeeId: 'emp-001', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 20, usedDays: 3 }),
    );
    hcmMock.post.mockReturnValue(makeAxiosResp({ success: true, remainingBalance: 12 }));
  });

  it('POST /balances/batch-sync → seeds balance', async () => {
    const res = await request(app.getHttpServer())
      .post('/balances/batch-sync')
      .set(HEADERS)
      .send({
        balances: [
          { employeeId: 'emp-001', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 20, usedDays: 3 },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.processed).toBe(1);
    expect(res.body.failed).toBe(0);
  });

  it('POST /time-off/requests → creates PENDING request', async () => {
    const res = await request(app.getHttpServer())
      .post('/time-off/requests')
      .set(HEADERS)
      .send({
        employeeId: 'emp-001',
        locationId: 'loc-us-east',
        leaveType: 'ANNUAL',
        startDate: '2025-07-01',
        endDate: '2025-07-05',
        daysRequested: 5,
      });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('PENDING');
    expect(res.body.hcmTransactionId).toBeTruthy();
  });

  it('Full flow: submit → approve → balance updated', async () => {
    // 1. Seed balance
    await request(app.getHttpServer()).post('/balances/batch-sync').set(HEADERS).send({
      balances: [{ employeeId: 'emp-hf', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 20, usedDays: 0 }],
    });

    // 2. Submit request
    const submitRes = await request(app.getHttpServer())
      .post('/time-off/requests')
      .set(HEADERS)
      .send({ employeeId: 'emp-hf', locationId: 'loc-us-east', leaveType: 'ANNUAL', startDate: '2025-08-01', endDate: '2025-08-05', daysRequested: 5 });

    expect(submitRes.status).toBe(201);
    const reqId = submitRes.body.id;

    // 3. Approve
    const approveRes = await request(app.getHttpServer())
      .patch(`/time-off/requests/${reqId}/approve`)
      .set(HEADERS)
      .send({ managerId: 'mgr-001' });

    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('APPROVED');
    expect(approveRes.body.hcmUnconfirmed).toBe(false);

    // 4. Verify balance: pendingDays=0, usedDays=5
    const balRes = await request(app.getHttpServer())
      .get('/balances')
      .set(HEADERS)
      .query({ employeeId: 'emp-hf', locationId: 'loc-us-east', leaveType: 'ANNUAL' });

    expect(balRes.status).toBe(200);
    expect(Number(balRes.body[0].usedDays)).toBe(5);
    expect(Number(balRes.body[0].pendingDays)).toBe(0);
  });

  it('Submit → reject → balance released', async () => {
    await request(app.getHttpServer()).post('/balances/batch-sync').set(HEADERS).send({
      balances: [{ employeeId: 'emp-rej', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 10, usedDays: 0 }],
    });

    const submitRes = await request(app.getHttpServer()).post('/time-off/requests').set(HEADERS).send({
      employeeId: 'emp-rej', locationId: 'loc-us-east', leaveType: 'ANNUAL',
      startDate: '2025-09-01', endDate: '2025-09-03', daysRequested: 3,
    });
    const reqId = submitRes.body.id;

    const rejectRes = await request(app.getHttpServer())
      .patch(`/time-off/requests/${reqId}/reject`)
      .set(HEADERS)
      .send({ managerId: 'mgr-001', reason: 'Peak season' });

    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.status).toBe('REJECTED');

    const balRes = await request(app.getHttpServer()).get('/balances').set(HEADERS)
      .query({ employeeId: 'emp-rej', locationId: 'loc-us-east', leaveType: 'ANNUAL' });

    expect(Number(balRes.body[0].pendingDays)).toBe(0);
    expect(Number(balRes.body[0].usedDays)).toBe(0);
  });
});

describe('Time-Off E2E — Insufficient Balance', () => {
  let app: INestApplication;
  const hcmMock = { get: jest.fn(), post: jest.fn() };

  beforeAll(async () => {
    app = await buildApp(hcmMock);
  });

  afterAll(async () => { await app.close(); });

  beforeEach(() => jest.clearAllMocks());

  it('should return 422 when requesting more days than available', async () => {
    // Seed a very tight balance: 2 total, 1 used → 1 available
    await request(app.getHttpServer()).post('/balances/batch-sync').set(HEADERS).send({
      balances: [{ employeeId: 'emp-low', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 2, usedDays: 1 }],
    });

    const res = await request(app.getHttpServer())
      .post('/time-off/requests')
      .set(HEADERS)
      .send({ employeeId: 'emp-low', locationId: 'loc-us-east', leaveType: 'ANNUAL', startDate: '2025-10-01', endDate: '2025-10-05', daysRequested: 5 });

    expect(res.status).toBe(422);
    expect(res.body.error).toBeDefined();
  });

  it('should reject during approval when HCM reports insufficient balance', async () => {
    // Seed adequate local balance
    await request(app.getHttpServer()).post('/balances/batch-sync').set(HEADERS).send({
      balances: [{ employeeId: 'emp-hcm-low', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 20, usedDays: 0 }],
    });

    const submitRes = await request(app.getHttpServer()).post('/time-off/requests').set(HEADERS).send({
      employeeId: 'emp-hcm-low', locationId: 'loc-us-east', leaveType: 'ANNUAL',
      startDate: '2025-11-01', endDate: '2025-11-03', daysRequested: 3,
    });
    const reqId = submitRes.body.id;

    // HCM says only 1 available
    hcmMock.get.mockReturnValue(makeAxiosResp({
      employeeId: 'emp-hcm-low', locationId: 'loc-us-east', leaveType: 'ANNUAL',
      totalDays: 2, usedDays: 1,
    }));

    const approveRes = await request(app.getHttpServer())
      .patch(`/time-off/requests/${reqId}/approve`)
      .set(HEADERS)
      .send({ managerId: 'mgr-001' });

    // Should auto-reject due to HCM insufficient balance
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('REJECTED');
    expect(approveRes.body.hcmError).toContain('HCM insufficient balance');
  });
});

describe('Time-Off E2E — HCM Down (Graceful Fallback)', () => {
  let app: INestApplication;
  const hcmMock = { get: jest.fn(), post: jest.fn() };

  beforeAll(async () => {
    app = await buildApp(hcmMock);
  });

  afterAll(async () => { await app.close(); });

  beforeEach(() => jest.clearAllMocks());

  it('should approve with hcmUnconfirmed=true when HCM is unreachable', async () => {
    await request(app.getHttpServer()).post('/balances/batch-sync').set(HEADERS).send({
      balances: [{ employeeId: 'emp-hcm-down', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 20, usedDays: 0 }],
    });

    const submitRes = await request(app.getHttpServer()).post('/time-off/requests').set(HEADERS).send({
      employeeId: 'emp-hcm-down', locationId: 'loc-us-east', leaveType: 'ANNUAL',
      startDate: '2025-12-01', endDate: '2025-12-03', daysRequested: 3,
    });

    // HCM is down
    const connErr: any = new Error('ECONNREFUSED');
    connErr.code = 'ECONNREFUSED';
    hcmMock.get.mockImplementation(() => { throw connErr; });

    const approveRes = await request(app.getHttpServer())
      .patch(`/time-off/requests/${submitRes.body.id}/approve`)
      .set(HEADERS)
      .send({ managerId: 'mgr-001' });

    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('APPROVED');
    expect(approveRes.body.hcmUnconfirmed).toBe(true);
  });
});

describe('Time-Off E2E — Batch Sync & Drift Detection', () => {
  let app: INestApplication;
  const hcmMock = { get: jest.fn(), post: jest.fn() };

  beforeAll(async () => {
    app = await buildApp(hcmMock);
  });

  afterAll(async () => { await app.close(); });

  beforeEach(() => jest.clearAllMocks());

  it('should detect drift when HCM sends significantly different totalDays', async () => {
    // First sync: 10 days
    await request(app.getHttpServer()).post('/balances/batch-sync').set(HEADERS).send({
      balances: [{ employeeId: 'emp-drift', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 10, usedDays: 0 }],
    });

    // Second sync: 20 days (drift = 10 > threshold of 5)
    const res = await request(app.getHttpServer()).post('/balances/batch-sync').set(HEADERS).send({
      balances: [{ employeeId: 'emp-drift', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 20, usedDays: 0 }],
    });

    expect(res.status).toBe(200);
    expect(res.body.driftWarnings.length).toBeGreaterThan(0);
    expect(res.body.driftWarnings[0]).toContain('Drift detected');
  });

  it('should process full batch payload and update all records', async () => {
    const balances = [
      { employeeId: 'emp-b1', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 20, usedDays: 2 },
      { employeeId: 'emp-b2', locationId: 'loc-us-west', leaveType: 'SICK', totalDays: 10, usedDays: 0 },
      { employeeId: 'emp-b3', locationId: 'loc-eu-west', leaveType: 'ANNUAL', totalDays: 25, usedDays: 5 },
    ];

    const res = await request(app.getHttpServer()).post('/balances/batch-sync').set(HEADERS).send({ balances });

    expect(res.status).toBe(200);
    expect(res.body.processed).toBe(3);
    expect(res.body.failed).toBe(0);
  });

  it('POST /balances/sync/:employeeId → triggers real-time HCM sync', async () => {
    // Pre-seed
    await request(app.getHttpServer()).post('/balances/batch-sync').set(HEADERS).send({
      balances: [{ employeeId: 'emp-sync', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 15, usedDays: 0 }],
    });

    // HCM now has 18 days
    hcmMock.get.mockReturnValue(
      makeAxiosResp({ employeeId: 'emp-sync', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 18, usedDays: 0 }),
    );

    const res = await request(app.getHttpServer())
      .post('/balances/sync/emp-sync')
      .set(HEADERS)
      .query({ locationId: 'loc-us-east', leaveType: 'ANNUAL' });

    expect(res.status).toBe(200);
    expect(Number(res.body.totalDays)).toBe(18);
  });
});

describe('Time-Off E2E — Authentication', () => {
  let app: INestApplication;
  const hcmMock = { get: jest.fn(), post: jest.fn() };

  beforeAll(async () => {
    app = await buildApp(hcmMock);
  });

  afterAll(async () => { await app.close(); });

  it('should return 401 when X-API-Key header is missing', async () => {
    const res = await request(app.getHttpServer()).get('/balances');
    expect(res.status).toBe(401);
  });

  it('should return 401 when X-API-Key is wrong', async () => {
    const res = await request(app.getHttpServer()).get('/balances').set('x-api-key', 'wrong-key');
    expect(res.status).toBe(401);
  });
});

describe('Time-Off E2E — Validation', () => {
  let app: INestApplication;
  const hcmMock = { get: jest.fn(), post: jest.fn() };

  beforeAll(async () => {
    app = await buildApp(hcmMock);
  });

  afterAll(async () => { await app.close(); });

  it('should return 400 when required fields are missing', async () => {
    const res = await request(app.getHttpServer())
      .post('/time-off/requests')
      .set(HEADERS)
      .send({ employeeId: 'emp-001' }); // missing many fields

    expect(res.status).toBe(400);
  });

  it('should return 400 when daysRequested <= 0', async () => {
    const res = await request(app.getHttpServer())
      .post('/time-off/requests')
      .set(HEADERS)
      .send({
        employeeId: 'emp-001', locationId: 'loc-us-east', leaveType: 'ANNUAL',
        startDate: '2025-06-01', endDate: '2025-06-05', daysRequested: -1,
      });

    expect(res.status).toBe(400);
  });

  it('should return 404 for non-existent request', async () => {
    const res = await request(app.getHttpServer())
      .get('/time-off/requests/00000000-0000-0000-0000-000000000000')
      .set(HEADERS);

    expect(res.status).toBe(404);
  });
});

describe('Time-Off E2E — Cancel Approved Request', () => {
  let app: INestApplication;
  const hcmMock = { get: jest.fn(), post: jest.fn() };

  beforeAll(async () => {
    app = await buildApp(hcmMock);
    hcmMock.get.mockReturnValue(
      makeAxiosResp({ employeeId: 'emp-ca', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 20, usedDays: 0 }),
    );
    hcmMock.post.mockReturnValue(makeAxiosResp({ success: true, remainingBalance: 15 }));
  });

  afterAll(async () => { await app.close(); });

  it('should trigger HCM reversal when cancelling an APPROVED request', async () => {
    // Seed
    await request(app.getHttpServer()).post('/balances/batch-sync').set(HEADERS).send({
      balances: [{ employeeId: 'emp-ca', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 20, usedDays: 0 }],
    });

    // Submit
    const submitRes = await request(app.getHttpServer()).post('/time-off/requests').set(HEADERS).send({
      employeeId: 'emp-ca', locationId: 'loc-us-east', leaveType: 'ANNUAL',
      startDate: '2025-07-01', endDate: '2025-07-05', daysRequested: 5,
    });
    const reqId = submitRes.body.id;

    // Approve
    await request(app.getHttpServer()).patch(`/time-off/requests/${reqId}/approve`).set(HEADERS).send({ managerId: 'mgr-001' });

    // Cancel
    const cancelRes = await request(app.getHttpServer()).patch(`/time-off/requests/${reqId}/cancel`).set(HEADERS).send({});

    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.status).toBe('CANCELLED');

    // Verify HCM post was called for deduct AND reverse
    const postCalls = hcmMock.post.mock.calls.map((c) => c[0]);
    expect(postCalls.some((url) => url.includes('deduct'))).toBe(true);
    expect(postCalls.some((url) => url.includes('reverse'))).toBe(true);

    // Verify used days back to 0
    const balRes = await request(app.getHttpServer()).get('/balances').set(HEADERS)
      .query({ employeeId: 'emp-ca', locationId: 'loc-us-east', leaveType: 'ANNUAL' });
    expect(Number(balRes.body[0].usedDays)).toBe(0);
  });
});
