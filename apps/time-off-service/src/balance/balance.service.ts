import {
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { LeaveBalance } from './entities/leave-balance.entity';
import { SyncLog, SyncStatus, SyncType } from './entities/sync-log.entity';
import { BatchSyncDto, GetBalancesQueryDto } from './dto/batch-sync.dto';
import { HcmService } from '../hcm/hcm.service';

@Injectable()
export class BalanceService {
  private readonly logger = new Logger(BalanceService.name);
  private readonly driftThreshold: number;

  constructor(
    @InjectRepository(LeaveBalance)
    private readonly balanceRepo: Repository<LeaveBalance>,
    @InjectRepository(SyncLog)
    private readonly syncLogRepo: Repository<SyncLog>,
    private readonly hcmService: HcmService,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
  ) {
    this.driftThreshold = this.config.get<number>('DRIFT_THRESHOLD_DAYS', 5);
  }

  // ─── Query ─────────────────────────────────────────────────────────────────

  async findBalances(query: GetBalancesQueryDto): Promise<LeaveBalance[]> {
    const where: Record<string, string> = {};
    if (query.employeeId) where.employeeId = query.employeeId;
    if (query.locationId) where.locationId = query.locationId;
    if (query.leaveType) where.leaveType = query.leaveType;
    return this.balanceRepo.find({ where: where as any });
  }

  async findOneOrFail(
    employeeId: string,
    locationId: string,
    leaveType: string,
  ): Promise<LeaveBalance> {
    const balance = await this.balanceRepo.findOne({
      where: { employeeId, locationId, leaveType },
    });
    if (!balance) {
      throw new NotFoundException(
        `No balance found for employee=${employeeId}, location=${locationId}, leaveType=${leaveType}`,
      );
    }
    return balance;
  }

  // ─── Real-time HCM Sync ────────────────────────────────────────────────────

  /**
   * Trigger a real-time HCM sync for one employee/location/leaveType.
   * Called explicitly via POST /balances/sync/:employeeId or internally before approval.
   */
  async syncFromHcm(
    employeeId: string,
    locationId: string,
    leaveType: string,
  ): Promise<LeaveBalance | null> {
    const hcmData = await this.hcmService.getBalance(employeeId, locationId, leaveType);
    if (!hcmData) {
      const log = this.syncLogRepo.create({
        syncType: SyncType.REALTIME,
        employeeId,
        recordsProcessed: 0,
        recordsFailed: 1,
        status: SyncStatus.FAILED,
        errorDetail: 'HCM unreachable',
      });
      await this.syncLogRepo.save(log);
      return null;
    }

    const balance = await this.upsertBalance({
      employeeId,
      locationId,
      leaveType,
      totalDays: hcmData.totalDays,
      usedDays: hcmData.usedDays,
    });

    const log = this.syncLogRepo.create({
      syncType: SyncType.REALTIME,
      employeeId,
      recordsProcessed: 1,
      recordsFailed: 0,
      status: SyncStatus.SUCCESS,
    });
    await this.syncLogRepo.save(log);

    return balance;
  }

  // ─── Batch Sync ────────────────────────────────────────────────────────────

  /**
   * Ingest a full HCM batch payload (from POST /balances/batch-sync).
   * Uses transactional upsert for atomicity. Detects and flags balance drift.
   */
  async processBatchSync(dto: BatchSyncDto): Promise<{
    processed: number;
    failed: number;
    driftWarnings: string[];
  }> {
    const driftWarnings: string[] = [];
    let failed = 0;

    await this.dataSource.transaction(async (manager) => {
      for (const item of dto.balances) {
        try {
          await this.upsertBalanceInManager(manager, item, driftWarnings);
        } catch (err) {
          this.logger.error(
            `Batch upsert failed for ${item.employeeId}/${item.locationId}: ${err.message}`,
          );
          failed++;
        }
      }
    });

    const processed = dto.balances.length - failed;

    const log = this.syncLogRepo.create({
      syncType: SyncType.BATCH,
      employeeId: null,
      recordsProcessed: processed,
      recordsFailed: failed,
      status: failed === 0 ? SyncStatus.SUCCESS : failed === dto.balances.length ? SyncStatus.FAILED : SyncStatus.PARTIAL,
      errorDetail: driftWarnings.length > 0 ? `Drift warnings: ${driftWarnings.join('; ')}` : null,
    });
    await this.syncLogRepo.save(log);

    return { processed, failed, driftWarnings };
  }

  // ─── Scheduled Sync ────────────────────────────────────────────────────────

  /**
   * Scheduled cron job: reconciles all local balances with HCM.
   * This catches "anniversary bonuses" and other out-of-band HCM changes.
   * Runs every 15 minutes by default.
   */
  @Cron(process.env.HCM_SYNC_SCHEDULE || '*/15 * * * *')
  async scheduledHcmSync(): Promise<void> {
    this.logger.log('Scheduled HCM sync started');
    const balances = await this.balanceRepo.find();

    if (balances.length === 0) {
      this.logger.log('No balances to sync');
      return;
    }

    let processed = 0;
    let failed = 0;

    for (const balance of balances) {
      const hcmData = await this.hcmService.getBalance(
        balance.employeeId,
        balance.locationId,
        balance.leaveType,
      );
      if (!hcmData) {
        failed++;
        continue;
      }
      await this.upsertBalance({
        employeeId: balance.employeeId,
        locationId: balance.locationId,
        leaveType: balance.leaveType,
        totalDays: hcmData.totalDays,
        usedDays: hcmData.usedDays,
      });
      processed++;
    }

    const log = this.syncLogRepo.create({
      syncType: SyncType.SCHEDULED,
      employeeId: null,
      recordsProcessed: processed,
      recordsFailed: failed,
      status: failed === 0 ? SyncStatus.SUCCESS : processed > 0 ? SyncStatus.PARTIAL : SyncStatus.FAILED,
    });
    await this.syncLogRepo.save(log);

    this.logger.log(`Scheduled sync complete: ${processed} synced, ${failed} failed`);
  }

  // ─── Internal Helpers ──────────────────────────────────────────────────────

  /**
   * Upsert a balance record. Detects drift vs current local totalDays.
   * Preserves local `usedDays` and `pendingDays` — only `totalDays` comes from HCM.
   */
  async upsertBalance(item: {
    employeeId: string;
    locationId: string;
    leaveType: string;
    totalDays: number;
    usedDays: number;
  }): Promise<LeaveBalance> {
    return this.upsertBalanceInManager(this.dataSource.manager, item, []);
  }

  private async upsertBalanceInManager(
    manager: any,
    item: { employeeId: string; locationId: string; leaveType: string; totalDays: number; usedDays: number },
    driftWarnings: string[],
  ): Promise<LeaveBalance> {
    const existing = await manager.findOne(LeaveBalance, {
      where: {
        employeeId: item.employeeId,
        locationId: item.locationId,
        leaveType: item.leaveType,
      },
    });

    let driftFlagged = false;

    if (existing) {
      const drift = Math.abs(Number(existing.totalDays) - Number(item.totalDays));
      if (drift > this.driftThreshold) {
        driftFlagged = true;
        const msg = `Drift detected for ${item.employeeId}/${item.locationId}/${item.leaveType}: local=${existing.totalDays} hcm=${item.totalDays} diff=${drift}`;
        this.logger.warn(msg);
        driftWarnings.push(msg);
      }

      existing.totalDays = item.totalDays;
      // HCM's usedDays is not authoritative here — we track usage locally via requests
      // Only sync totalDays from HCM; local usedDays stays as computed from requests
      existing.driftFlagged = driftFlagged;
      existing.lastSyncedAt = new Date();
      return manager.save(existing);
    }

    // First-time creation: trust HCM's usedDays as baseline
    const newBalance = manager.create(LeaveBalance, {
      employeeId: item.employeeId,
      locationId: item.locationId,
      leaveType: item.leaveType,
      totalDays: item.totalDays,
      usedDays: item.usedDays,
      pendingDays: 0,
      driftFlagged: false,
      lastSyncedAt: new Date(),
    });
    return manager.save(newBalance);
  }

  /**
   * Atomically deduct `days` from pendingDays when a request is submitted.
   * Throws if available days are insufficient (defensive local check).
   */
  async reservePendingDays(
    employeeId: string,
    locationId: string,
    leaveType: string,
    days: number,
  ): Promise<LeaveBalance> {
    return this.dataSource.transaction(async (manager) => {
      const balance = await manager.findOne(LeaveBalance, {
        where: { employeeId, locationId, leaveType },
      });

      if (!balance) {
        throw new NotFoundException(
          `No balance record for ${employeeId}/${locationId}/${leaveType}. Sync from HCM first.`,
        );
      }

      const available = Number(balance.totalDays) - Number(balance.usedDays) - Number(balance.pendingDays);
      if (available < days) {
        throw new Error(
          `Insufficient balance: available=${available}, requested=${days}`,
        );
      }

      balance.pendingDays = Number(balance.pendingDays) + days;
      return manager.save(balance);
    });
  }

  /**
   * Move `days` from pendingDays → usedDays when a request is APPROVED.
   */
  async confirmUsedDays(
    employeeId: string,
    locationId: string,
    leaveType: string,
    days: number,
  ): Promise<LeaveBalance> {
    return this.dataSource.transaction(async (manager) => {
      const balance = await manager.findOne(LeaveBalance, {
        where: { employeeId, locationId, leaveType },
      });

      if (!balance) throw new NotFoundException('Balance not found');

      balance.pendingDays = Math.max(0, Number(balance.pendingDays) - days);
      balance.usedDays = Number(balance.usedDays) + days;
      return manager.save(balance);
    });
  }

  /**
   * Release `days` from pendingDays (on REJECT or CANCEL before approval).
   */
  async releasePendingDays(
    employeeId: string,
    locationId: string,
    leaveType: string,
    days: number,
  ): Promise<LeaveBalance> {
    return this.dataSource.transaction(async (manager) => {
      const balance = await manager.findOne(LeaveBalance, {
        where: { employeeId, locationId, leaveType },
      });
      if (!balance) throw new NotFoundException('Balance not found');
      balance.pendingDays = Math.max(0, Number(balance.pendingDays) - days);
      return manager.save(balance);
    });
  }

  /**
   * Release `days` from usedDays (on CANCEL of already APPROVED request).
   */
  async releaseUsedDays(
    employeeId: string,
    locationId: string,
    leaveType: string,
    days: number,
  ): Promise<LeaveBalance> {
    return this.dataSource.transaction(async (manager) => {
      const balance = await manager.findOne(LeaveBalance, {
        where: { employeeId, locationId, leaveType },
      });
      if (!balance) throw new NotFoundException('Balance not found');
      balance.usedDays = Math.max(0, Number(balance.usedDays) - days);
      return manager.save(balance);
    });
  }
}
