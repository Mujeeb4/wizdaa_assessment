import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConflictException, BadRequestException, NotFoundException } from '@nestjs/common';
import { TimeOffService } from '../../src/time-off/time-off.service';
import { TimeOffRequest, RequestStatus } from '../../src/time-off/entities/time-off-request.entity';
import { BalanceService } from '../../src/balance/balance.service';
import { HcmService } from '../../src/hcm/hcm.service';

const mockRequestRepo = () => ({
  create: jest.fn(),
  save: jest.fn(),
  find: jest.fn(),
  findOne: jest.fn(),
});

const mockBalanceService = () => ({
  reservePendingDays: jest.fn(),
  confirmUsedDays: jest.fn(),
  releasePendingDays: jest.fn(),
  releaseUsedDays: jest.fn(),
});

const mockHcmService = () => ({
  getBalance: jest.fn(),
  deductBalance: jest.fn(),
  reverseDeduction: jest.fn(),
});

describe('TimeOffService', () => {
  let service: TimeOffService;
  let requestRepo: ReturnType<typeof mockRequestRepo>;
  let balanceService: ReturnType<typeof mockBalanceService>;
  let hcmService: ReturnType<typeof mockHcmService>;

  const makeRequest = (overrides: Partial<TimeOffRequest> = {}): TimeOffRequest => ({
    id: 'req-uuid',
    employeeId: 'emp-001',
    locationId: 'loc-us-east',
    leaveType: 'ANNUAL',
    startDate: '2025-06-01',
    endDate: '2025-06-05',
    daysRequested: 5,
    status: RequestStatus.PENDING,
    reason: null,
    managerId: null,
    hcmTransactionId: 'txn-uuid',
    hcmError: null,
    hcmUnconfirmed: false,
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TimeOffService,
        { provide: getRepositoryToken(TimeOffRequest), useFactory: mockRequestRepo },
        { provide: BalanceService, useFactory: mockBalanceService },
        { provide: HcmService, useFactory: mockHcmService },
      ],
    }).compile();

    service = module.get<TimeOffService>(TimeOffService);
    requestRepo = module.get(getRepositoryToken(TimeOffRequest));
    balanceService = module.get(BalanceService);
    hcmService = module.get(HcmService);
  });

  afterEach(() => jest.clearAllMocks());

  // ─── create ─────────────────────────────────────────────────────────────────

  describe('create', () => {
    it('should create a PENDING request and reserve pending days', async () => {
      const dto = {
        employeeId: 'emp-001',
        locationId: 'loc-us-east',
        leaveType: 'ANNUAL',
        startDate: '2025-06-01',
        endDate: '2025-06-05',
        daysRequested: 5,
      };
      const req = makeRequest();

      balanceService.reservePendingDays.mockResolvedValue({});
      requestRepo.create.mockReturnValue(req);
      requestRepo.save.mockResolvedValue(req);

      const result = await service.create(dto);

      expect(balanceService.reservePendingDays).toHaveBeenCalledWith(
        'emp-001', 'loc-us-east', 'ANNUAL', 5,
      );
      expect(requestRepo.save).toHaveBeenCalled();
      expect(result.status).toBe(RequestStatus.PENDING);
    });

    it('should throw BadRequestException when startDate > endDate', async () => {
      const dto = {
        employeeId: 'emp-001',
        locationId: 'loc-us-east',
        leaveType: 'ANNUAL',
        startDate: '2025-06-10',
        endDate: '2025-06-05',
        daysRequested: 5,
      };

      await expect(service.create(dto)).rejects.toThrow(BadRequestException);
      expect(balanceService.reservePendingDays).not.toHaveBeenCalled();
    });

    it('should propagate insufficient balance error from BalanceService', async () => {
      balanceService.reservePendingDays.mockRejectedValue(
        new Error('Insufficient balance: available=1, requested=5'),
      );

      await expect(
        service.create({
          employeeId: 'emp-001',
          locationId: 'loc-us-east',
          leaveType: 'ANNUAL',
          startDate: '2025-06-01',
          endDate: '2025-06-05',
          daysRequested: 5,
        }),
      ).rejects.toThrow('Insufficient balance');
    });
  });

  // ─── approve ────────────────────────────────────────────────────────────────

  describe('approve', () => {
    it('should approve request when HCM confirms sufficient balance', async () => {
      const req = makeRequest();
      requestRepo.findOne.mockResolvedValue(req);

      hcmService.getBalance.mockResolvedValue({
        employeeId: 'emp-001', locationId: 'loc-us-east', leaveType: 'ANNUAL',
        totalDays: 20, usedDays: 3,
      });
      hcmService.deductBalance.mockResolvedValue({ success: true, remainingBalance: 12 });
      balanceService.confirmUsedDays.mockResolvedValue({});
      requestRepo.save.mockImplementation((r) => Promise.resolve(r));

      const result = await service.approve('req-uuid', { managerId: 'mgr-001' });

      expect(hcmService.getBalance).toHaveBeenCalled();
      expect(hcmService.deductBalance).toHaveBeenCalled();
      expect(balanceService.confirmUsedDays).toHaveBeenCalled();
      expect(result.status).toBe(RequestStatus.APPROVED);
      expect(result.hcmUnconfirmed).toBe(false);
    });

    it('should reject request when HCM reports insufficient balance', async () => {
      const req = makeRequest();
      requestRepo.findOne.mockResolvedValue(req);

      hcmService.getBalance.mockResolvedValue({
        totalDays: 5, usedDays: 4, // available = 1, requested = 5
        employeeId: 'emp-001', locationId: 'loc-us-east', leaveType: 'ANNUAL',
      });
      balanceService.releasePendingDays.mockResolvedValue({});
      requestRepo.save.mockImplementation((r) => Promise.resolve(r));

      const result = await service.approve('req-uuid', { managerId: 'mgr-001' });

      expect(balanceService.releasePendingDays).toHaveBeenCalled();
      expect(result.status).toBe(RequestStatus.REJECTED);
      expect(result.hcmError).toContain('HCM insufficient balance');
    });

    it('should reject request when HCM deduction returns success=false', async () => {
      const req = makeRequest();
      requestRepo.findOne.mockResolvedValue(req);

      hcmService.getBalance.mockResolvedValue({ totalDays: 20, usedDays: 3, employeeId: 'emp-001', locationId: 'loc-us-east', leaveType: 'ANNUAL' });
      hcmService.deductBalance.mockResolvedValue({
        success: false,
        remainingBalance: 0,
        error: { code: 'INVALID_DIMS', message: 'Invalid dimension combination' },
      });
      balanceService.releasePendingDays.mockResolvedValue({});
      requestRepo.save.mockImplementation((r) => Promise.resolve(r));

      const result = await service.approve('req-uuid', { managerId: 'mgr-001' });

      expect(result.status).toBe(RequestStatus.REJECTED);
      expect(result.hcmError).toBe('Invalid dimension combination');
    });

    it('should approve with hcmUnconfirmed=true when HCM is unreachable', async () => {
      const req = makeRequest();
      requestRepo.findOne.mockResolvedValue(req);

      hcmService.getBalance.mockResolvedValue(null); // HCM down
      balanceService.confirmUsedDays.mockResolvedValue({});
      requestRepo.save.mockImplementation((r) => Promise.resolve(r));

      const result = await service.approve('req-uuid', { managerId: 'mgr-001' });

      expect(result.status).toBe(RequestStatus.APPROVED);
      expect(result.hcmUnconfirmed).toBe(true);
      expect(hcmService.deductBalance).not.toHaveBeenCalled();
    });

    it('should throw ConflictException when approving non-PENDING request', async () => {
      const req = makeRequest({ status: RequestStatus.APPROVED });
      requestRepo.findOne.mockResolvedValue(req);

      await expect(service.approve('req-uuid', { managerId: 'mgr-001' })).rejects.toThrow(
        ConflictException,
      );
    });

    it('should reject and release days when HCM throws a 4xx error', async () => {
      const req = makeRequest();
      requestRepo.findOne.mockResolvedValue(req);

      const { HttpException } = await import('@nestjs/common');
      hcmService.getBalance.mockResolvedValue({ totalDays: 20, usedDays: 3, employeeId: 'emp-001', locationId: 'loc-us-east', leaveType: 'ANNUAL' });
      hcmService.deductBalance.mockRejectedValue(
        new HttpException({ message: 'Leave type not active', hcmCode: 'LEAVE_INACTIVE' }, 422),
      );
      balanceService.releasePendingDays.mockResolvedValue({});
      requestRepo.save.mockImplementation((r) => Promise.resolve(r));

      const result = await service.approve('req-uuid', { managerId: 'mgr-001' });

      expect(result.status).toBe(RequestStatus.REJECTED);
      expect(balanceService.releasePendingDays).toHaveBeenCalled();
    });
  });

  // ─── reject ─────────────────────────────────────────────────────────────────

  describe('reject', () => {
    it('should reject a PENDING request and release pending days', async () => {
      const req = makeRequest();
      requestRepo.findOne.mockResolvedValue(req);
      balanceService.releasePendingDays.mockResolvedValue({});
      requestRepo.save.mockImplementation((r) => Promise.resolve(r));

      const result = await service.reject('req-uuid', { managerId: 'mgr-001', reason: 'Staffing' });

      expect(balanceService.releasePendingDays).toHaveBeenCalledWith('emp-001', 'loc-us-east', 'ANNUAL', 5);
      expect(result.status).toBe(RequestStatus.REJECTED);
    });

    it('should throw ConflictException when rejecting non-PENDING request', async () => {
      requestRepo.findOne.mockResolvedValue(makeRequest({ status: RequestStatus.APPROVED }));
      await expect(service.reject('req-uuid', { managerId: 'mgr-001' })).rejects.toThrow(ConflictException);
    });
  });

  // ─── cancel ─────────────────────────────────────────────────────────────────

  describe('cancel', () => {
    it('should cancel PENDING request and release pending days', async () => {
      requestRepo.findOne.mockResolvedValue(makeRequest({ status: RequestStatus.PENDING }));
      balanceService.releasePendingDays.mockResolvedValue({});
      requestRepo.save.mockImplementation((r) => Promise.resolve(r));

      const result = await service.cancel('req-uuid', {});

      expect(balanceService.releasePendingDays).toHaveBeenCalled();
      expect(balanceService.releaseUsedDays).not.toHaveBeenCalled();
      expect(result.status).toBe(RequestStatus.CANCELLED);
    });

    it('should cancel APPROVED request, trigger HCM reversal, and release used days', async () => {
      requestRepo.findOne.mockResolvedValue(makeRequest({ status: RequestStatus.APPROVED, hcmUnconfirmed: false }));
      hcmService.reverseDeduction.mockResolvedValue({});
      balanceService.releaseUsedDays.mockResolvedValue({});
      requestRepo.save.mockImplementation((r) => Promise.resolve(r));

      const result = await service.cancel('req-uuid', {});

      expect(hcmService.reverseDeduction).toHaveBeenCalled();
      expect(balanceService.releaseUsedDays).toHaveBeenCalled();
      expect(result.status).toBe(RequestStatus.CANCELLED);
    });

    it('should skip HCM reversal for hcmUnconfirmed APPROVED requests', async () => {
      requestRepo.findOne.mockResolvedValue(
        makeRequest({ status: RequestStatus.APPROVED, hcmUnconfirmed: true }),
      );
      balanceService.releaseUsedDays.mockResolvedValue({});
      requestRepo.save.mockImplementation((r) => Promise.resolve(r));

      const result = await service.cancel('req-uuid', {});

      expect(hcmService.reverseDeduction).not.toHaveBeenCalled();
      expect(result.status).toBe(RequestStatus.CANCELLED);
    });

    it('should still cancel locally even if HCM reversal fails', async () => {
      requestRepo.findOne.mockResolvedValue(makeRequest({ status: RequestStatus.APPROVED }));
      hcmService.reverseDeduction.mockRejectedValue(new Error('HCM network error'));
      balanceService.releaseUsedDays.mockResolvedValue({});
      requestRepo.save.mockImplementation((r) => Promise.resolve(r));

      const result = await service.cancel('req-uuid', {});

      expect(result.status).toBe(RequestStatus.CANCELLED);
      expect(balanceService.releaseUsedDays).toHaveBeenCalled();
    });

    it('should throw BadRequestException when cancelling REJECTED request', async () => {
      requestRepo.findOne.mockResolvedValue(makeRequest({ status: RequestStatus.REJECTED }));
      await expect(service.cancel('req-uuid', {})).rejects.toThrow(BadRequestException);
    });
  });

  // ─── findAll / findOne ──────────────────────────────────────────────────────

  describe('findAll', () => {
    it('should filter by employeeId and status', async () => {
      requestRepo.find.mockResolvedValue([]);
      await service.findAll({ employeeId: 'emp-001', status: RequestStatus.PENDING });
      expect(requestRepo.find).toHaveBeenCalledWith({
        where: { employeeId: 'emp-001', status: RequestStatus.PENDING },
        order: { createdAt: 'DESC' },
      });
    });
  });

  describe('findOne', () => {
    it('should throw NotFoundException for unknown ID', async () => {
      requestRepo.findOne.mockResolvedValue(null);
      await expect(service.findOne('bad-id')).rejects.toThrow(NotFoundException);
    });
  });
});
