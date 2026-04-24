import { Test, TestingModule } from '@nestjs/testing';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { HttpException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { HcmService } from '../../src/hcm/hcm.service';

const mockHttpService = () => ({
  get: jest.fn(),
  post: jest.fn(),
});

describe('HcmService', () => {
  let service: HcmService;
  let http: ReturnType<typeof mockHttpService>;

  const makeAxiosResponse = (data: any, status = 200) => ({
    data,
    status,
    statusText: 'OK',
    headers: {},
    config: {},
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HcmService,
        { provide: HttpService, useFactory: mockHttpService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string, def: any) => {
              const cfg: Record<string, any> = {
                HCM_BASE_URL: 'http://localhost:3001',
                HCM_MAX_RETRIES: 2,
                HCM_TIMEOUT_MS: 500,
              };
              return cfg[key] ?? def;
            }),
          },
        },
      ],
    }).compile();

    service = module.get<HcmService>(HcmService);
    http = module.get(HttpService);
  });

  afterEach(() => jest.clearAllMocks());

  // ─── getBalance ─────────────────────────────────────────────────────────────

  describe('getBalance', () => {
    it('should return balance data on success', async () => {
      const balData = { employeeId: 'emp-001', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 20, usedDays: 3 };
      http.get.mockReturnValue(of(makeAxiosResponse(balData)));

      const result = await service.getBalance('emp-001', 'loc-us-east', 'ANNUAL');

      expect(result).toEqual(balData);
      expect(http.get).toHaveBeenCalledWith(
        'http://localhost:3001/hcm/balances',
        expect.objectContaining({ params: { employeeId: 'emp-001', locationId: 'loc-us-east', leaveType: 'ANNUAL' } }),
      );
    });

    it('should return null when HCM is unreachable (ECONNREFUSED)', async () => {
      const error: any = new Error('connect ECONNREFUSED');
      error.code = 'ECONNREFUSED';
      http.get.mockReturnValue(throwError(() => error));

      const result = await service.getBalance('emp-001', 'loc-us-east', 'ANNUAL');
      expect(result).toBeNull();
    });

    it('should return null after all retries exhausted on 5xx', async () => {
      const error: any = new Error('Internal Server Error');
      error.response = { status: 500 };
      http.get.mockReturnValue(throwError(() => error));

      const result = await service.getBalance('emp-001', 'loc-us-east', 'ANNUAL');
      expect(result).toBeNull();
      // Called initial + 2 retries = 3 times
      expect(http.get).toHaveBeenCalledTimes(3);
    });
  });

  // ─── deductBalance ──────────────────────────────────────────────────────────

  describe('deductBalance', () => {
    it('should return success response on valid deduction', async () => {
      const response = { success: true, remainingBalance: 12 };
      http.post.mockReturnValue(of(makeAxiosResponse(response)));

      const result = await service.deductBalance({
        employeeId: 'emp-001',
        locationId: 'loc-us-east',
        leaveType: 'ANNUAL',
        days: 5,
        transactionId: 'txn-123',
      });

      expect(result.success).toBe(true);
      expect(result.remainingBalance).toBe(12);
    });

    it('should throw HttpException on 4xx response from HCM', async () => {
      const error: any = new Error('Unprocessable Entity');
      error.response = {
        status: 422,
        data: { code: 'INSUFFICIENT_BALANCE', message: 'Not enough days' },
      };
      http.post.mockReturnValue(throwError(() => error));

      await expect(
        service.deductBalance({
          employeeId: 'emp-001',
          locationId: 'loc-us-east',
          leaveType: 'ANNUAL',
          days: 100,
          transactionId: 'txn-456',
        }),
      ).rejects.toThrow(HttpException);
    });

    it('should retry on 503 and eventually throw', async () => {
      const error: any = new Error('Service Unavailable');
      error.response = { status: 503 };
      http.post.mockReturnValue(throwError(() => error));

      await expect(
        service.deductBalance({
          employeeId: 'emp-001',
          locationId: 'loc-us-east',
          leaveType: 'ANNUAL',
          days: 2,
          transactionId: 'txn-789',
        }),
      ).rejects.toThrow();

      // Initial call + 2 retries
      expect(http.post).toHaveBeenCalledTimes(3);
    });
  });

  // ─── reverseDeduction ───────────────────────────────────────────────────────

  describe('reverseDeduction', () => {
    it('should call HCM reverse endpoint', async () => {
      http.post.mockReturnValue(of(makeAxiosResponse({ success: true })));

      await service.reverseDeduction({
        employeeId: 'emp-001',
        locationId: 'loc-us-east',
        leaveType: 'ANNUAL',
        days: 5,
        transactionId: 'txn-123',
      });

      expect(http.post).toHaveBeenCalledWith(
        'http://localhost:3001/hcm/balances/reverse',
        expect.objectContaining({ transactionId: 'txn-123' }),
        expect.any(Object),
      );
    });
  });
});
