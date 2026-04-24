import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';
import { TimeOffRequest, RequestStatus } from './entities/time-off-request.entity';
import { CreateTimeOffRequestDto } from './dto/create-request.dto';
import { ApproveRequestDto, RejectRequestDto, CancelRequestDto } from './dto/update-request.dto';
import { BalanceService } from '../balance/balance.service';
import { HcmService } from '../hcm/hcm.service';

@Injectable()
export class TimeOffService {
  private readonly logger = new Logger(TimeOffService.name);

  constructor(
    @InjectRepository(TimeOffRequest)
    private readonly requestRepo: Repository<TimeOffRequest>,
    private readonly balanceService: BalanceService,
    private readonly hcmService: HcmService,
  ) {}

  // ─── Create ────────────────────────────────────────────────────────────────

  /**
   * Submit a new time-off request.
   *
   * Flow:
   * 1. Validate date range.
   * 2. Reserve pendingDays locally (atomic, optimistic lock).
   * 3. Persist the request with status=PENDING.
   *
   * The HCM deduction only happens at APPROVAL time, not submission.
   * This separates the "intent to request" from the "authoritative deduction".
   */
  async create(dto: CreateTimeOffRequestDto): Promise<TimeOffRequest> {
    // Basic date validation
    if (new Date(dto.startDate) > new Date(dto.endDate)) {
      throw new BadRequestException('startDate must be before or equal to endDate');
    }

    // Reserve pending balance locally (throws if insufficient)
    await this.balanceService.reservePendingDays(
      dto.employeeId,
      dto.locationId,
      dto.leaveType,
      dto.daysRequested,
    );

    const request = this.requestRepo.create({
      ...dto,
      status: RequestStatus.PENDING,
      hcmTransactionId: uuidv4(), // idempotency key for HCM
      hcmError: null,
      hcmUnconfirmed: false,
    });

    return this.requestRepo.save(request);
  }

  // ─── Query ─────────────────────────────────────────────────────────────────

  async findAll(filters: { employeeId?: string; status?: RequestStatus }): Promise<TimeOffRequest[]> {
    const where: any = {};
    if (filters.employeeId) where.employeeId = filters.employeeId;
    if (filters.status) where.status = filters.status;
    return this.requestRepo.find({ where, order: { createdAt: 'DESC' } });
  }

  async findOne(id: string): Promise<TimeOffRequest> {
    const req = await this.requestRepo.findOne({ where: { id } });
    if (!req) throw new NotFoundException(`Time-off request ${id} not found`);
    return req;
  }

  // ─── Approve ───────────────────────────────────────────────────────────────

  /**
   * Approve a PENDING request.
   *
   * Flow:
   * 1. Verify request is PENDING.
   * 2. Double-validate with HCM real-time API.
   *    a. If HCM confirms: call HCM deduct endpoint.
   *    b. If HCM unreachable: approve with hcmUnconfirmed=true (fallback).
   *    c. If HCM rejects (4xx): reject the request.
   * 3. Move pendingDays → usedDays locally.
   * 4. Persist APPROVED status.
   */
  async approve(id: string, dto: ApproveRequestDto): Promise<TimeOffRequest> {
    const request = await this.findOne(id);
    this.assertStatus(request, RequestStatus.PENDING, 'approve');

    let hcmUnconfirmed = false;
    let hcmError: string | null = null;

    try {
      // Step 1: Real-time balance check from HCM
      const hcmBalance = await this.hcmService.getBalance(
        request.employeeId,
        request.locationId,
        request.leaveType,
      );

      if (hcmBalance !== null) {
        const hcmAvailable = Number(hcmBalance.totalDays) - Number(hcmBalance.usedDays);
        if (hcmAvailable < Number(request.daysRequested)) {
          // HCM says insufficient — reject
          await this.balanceService.releasePendingDays(
            request.employeeId,
            request.locationId,
            request.leaveType,
            Number(request.daysRequested),
          );
          request.status = RequestStatus.REJECTED;
          request.managerId = dto.managerId;
          request.hcmError = `HCM insufficient balance: available=${hcmAvailable}, requested=${request.daysRequested}`;
          return this.requestRepo.save(request);
        }

        // Step 2: Deduct from HCM
        const deductResult = await this.hcmService.deductBalance({
          employeeId: request.employeeId,
          locationId: request.locationId,
          leaveType: request.leaveType,
          days: Number(request.daysRequested),
          transactionId: request.hcmTransactionId,
        });

        if (!deductResult.success) {
          await this.balanceService.releasePendingDays(
            request.employeeId,
            request.locationId,
            request.leaveType,
            Number(request.daysRequested),
          );
          request.status = RequestStatus.REJECTED;
          request.managerId = dto.managerId;
          request.hcmError = deductResult.error?.message || 'HCM deduction failed';
          return this.requestRepo.save(request);
        }
      } else {
        // HCM unreachable — use local balance as fallback
        this.logger.warn(
          `HCM unreachable for approval of request ${id}. Approving with local balance only.`,
        );
        hcmUnconfirmed = true;
      }
    } catch (err) {
      // HCM returned a 4xx business error
      await this.balanceService.releasePendingDays(
        request.employeeId,
        request.locationId,
        request.leaveType,
        Number(request.daysRequested),
      );
      request.status = RequestStatus.REJECTED;
      request.managerId = dto.managerId;
      request.hcmError = err.message || 'HCM error';
      return this.requestRepo.save(request);
    }

    // Commit: move pending → used
    await this.balanceService.confirmUsedDays(
      request.employeeId,
      request.locationId,
      request.leaveType,
      Number(request.daysRequested),
    );

    request.status = RequestStatus.APPROVED;
    request.managerId = dto.managerId;
    request.hcmUnconfirmed = hcmUnconfirmed;
    request.hcmError = hcmError;

    return this.requestRepo.save(request);
  }

  // ─── Reject ────────────────────────────────────────────────────────────────

  /**
   * Reject a PENDING request.
   * Releases pending days back to the balance.
   */
  async reject(id: string, dto: RejectRequestDto): Promise<TimeOffRequest> {
    const request = await this.findOne(id);
    this.assertStatus(request, RequestStatus.PENDING, 'reject');

    await this.balanceService.releasePendingDays(
      request.employeeId,
      request.locationId,
      request.leaveType,
      Number(request.daysRequested),
    );

    request.status = RequestStatus.REJECTED;
    request.managerId = dto.managerId;
    if (dto.reason) request.reason = dto.reason;

    return this.requestRepo.save(request);
  }

  // ─── Cancel ────────────────────────────────────────────────────────────────

  /**
   * Cancel a PENDING or APPROVED request.
   * - PENDING cancel: releases pending days.
   * - APPROVED cancel: reverses HCM deduction + releases used days.
   */
  async cancel(id: string, dto: CancelRequestDto): Promise<TimeOffRequest> {
    const request = await this.findOne(id);

    if (
      request.status !== RequestStatus.PENDING &&
      request.status !== RequestStatus.APPROVED
    ) {
      throw new BadRequestException(
        `Cannot cancel request in status ${request.status}`,
      );
    }

    if (request.status === RequestStatus.PENDING) {
      await this.balanceService.releasePendingDays(
        request.employeeId,
        request.locationId,
        request.leaveType,
        Number(request.daysRequested),
      );
    } else {
      // APPROVED — need to reverse HCM deduction
      try {
        if (!request.hcmUnconfirmed) {
          await this.hcmService.reverseDeduction({
            employeeId: request.employeeId,
            locationId: request.locationId,
            leaveType: request.leaveType,
            days: Number(request.daysRequested),
            transactionId: request.hcmTransactionId,
          });
        }
      } catch (err) {
        this.logger.error(`HCM reversal failed for request ${id}: ${err.message}`);
        // Still cancel locally — HCM reversal failure is logged but not blocking
      }
      await this.balanceService.releaseUsedDays(
        request.employeeId,
        request.locationId,
        request.leaveType,
        Number(request.daysRequested),
      );
    }

    request.status = RequestStatus.CANCELLED;
    if (dto.reason) request.reason = dto.reason;

    return this.requestRepo.save(request);
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private assertStatus(
    request: TimeOffRequest,
    expected: RequestStatus,
    action: string,
  ): void {
    if (request.status !== expected) {
      throw new ConflictException(
        `Cannot ${action} request in status ${request.status}. Expected ${expected}.`,
      );
    }
  }
}
