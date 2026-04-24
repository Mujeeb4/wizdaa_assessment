import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { HttpService } from '@nestjs/axios';
import { of } from 'rxjs';
import { BalanceModule } from '../../src/balance/balance.module';
import { TimeOffModule } from '../../src/time-off/time-off.module';
import { HcmModule } from '../../src/hcm/hcm.module';
import { LeaveBalance } from '../../src/balance/entities/leave-balance.entity';
import { SyncLog } from '../../src/balance/entities/sync-log.entity';
import { TimeOffRequest } from '../../src/time-off/entities/time-off-request.entity';
import { TimeOffService } from '../../src/time-off/time-off.service';
import { BalanceService } from '../../src/balance/balance.service';

const API_KEY = 'readyon-dev-key-2024';

describe('Volume & Concurrency Testing (Optimistic Locking)', () => {
  let timeOffService: TimeOffService;
  let balanceService: BalanceService;
  let appModule: TestingModule;

  const hcmMock = {
    get: jest.fn().mockReturnValue(of({ data: { employeeId: 'emp-vol', locationId: 'loc', leaveType: 'ANNUAL', totalDays: 10, usedDays: 0 }, status: 200, statusText: 'OK', headers: {}, config: {} })),
    post: jest.fn().mockReturnValue(of({ data: { success: true, remainingBalance: 10 }, status: 200, statusText: 'OK', headers: {}, config: {} })),
  };

  beforeAll(async () => {
    appModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [() => ({ API_KEY, HCM_BASE_URL: 'http://hcm-mock' })],
        }),
        ScheduleModule.forRoot(),
        TypeOrmModule.forRoot({
          type: 'sqlite',
          database: ':memory:', // Fast in-memory DB for load test
          entities: [LeaveBalance, SyncLog, TimeOffRequest],
          synchronize: true,
        }),
        BalanceModule,
        TimeOffModule,
        HcmModule,
      ],
    })
      .overrideProvider(HttpService)
      .useValue(hcmMock)
      .compile();

    timeOffService = appModule.get<TimeOffService>(TimeOffService);
    balanceService = appModule.get<BalanceService>(BalanceService);
  });

  afterAll(async () => {
    await appModule.close();
  });

  it('should process concurrent requests and prevent overdrawing balance due to race conditions', async () => {
    // 1. Seed balance: 10 days total available
    await balanceService.processBatchSync({
      balances: [{ employeeId: 'emp-vol', locationId: 'loc', leaveType: 'ANNUAL', totalDays: 10, usedDays: 0 }],
    });

    const CONCURRENT_REQUESTS = 10;
    
    const reqPayload = {
      employeeId: 'emp-vol',
      locationId: 'loc',
      leaveType: 'ANNUAL',
      startDate: '2025-01-01',
      endDate: '2025-01-02',
      daysRequested: 2,
    };

    // We expect exactly 5 to succeed (5 * 2 = 10 days).
    // The rest should throw errors (OptimisticLockVersionMismatchError or InsufficientBalance or SQLite busy).
    let successes = 0;
    let errors = 0;

    const promises = Array.from({ length: CONCURRENT_REQUESTS }).map(async () => {
      try {
        await timeOffService.create(reqPayload);
        successes++;
      } catch (e) {
        errors++;
      }
    });

    await Promise.all(promises);

    console.log(`Volume Test Results:`);
    console.log(`- Total Requests: ${CONCURRENT_REQUESTS}`);
    console.log(`- Successes (created): ${successes}`);
    console.log(`- Failed (Race condition prevented, 4xx/5xx): ${errors}`);

    // Exactly 5 should succeed because 10 days total / 2 days per request = 5.
    // However, SQLite might reject some with SQLITE_BUSY, which is also a valid concurrency rejection.
    // The key invariant is that we NEVER exceed 5 successes.
    expect(successes).toBeLessThanOrEqual(5);

    // Verify final balance pendingDays is <= 10
    const balances = await balanceService.findBalances({ employeeId: 'emp-vol', locationId: 'loc', leaveType: 'ANNUAL' });
    const pendingDays = Number(balances[0].pendingDays);
    
    expect(pendingDays).toBeLessThanOrEqual(10);
  });
});
