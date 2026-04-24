import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
} from 'typeorm';

export enum SyncType {
  REALTIME = 'REALTIME',
  BATCH = 'BATCH',
  SCHEDULED = 'SCHEDULED',
}

export enum SyncStatus {
  SUCCESS = 'SUCCESS',
  PARTIAL = 'PARTIAL',
  FAILED = 'FAILED',
}

/**
 * Audit trail for every HCM synchronization event.
 * Used for debugging balance drift and operational monitoring.
 */
@Entity('sync_log')
export class SyncLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'sync_type', type: 'text' })
  syncType: SyncType;

  /** Null for BATCH / SCHEDULED syncs (affects all employees) */
  @Column({ name: 'employee_id', type: 'text', nullable: true })
  employeeId: string | null;

  @Column({ name: 'records_processed', default: 0 })
  recordsProcessed: number;

  @Column({ name: 'records_failed', default: 0 })
  recordsFailed: number;

  @Column({ name: 'status', type: 'text' })
  status: SyncStatus;

  @Column({ name: 'error_detail', nullable: true, type: 'text' })
  errorDetail: string | null;

  @CreateDateColumn({ name: 'triggered_at' })
  triggeredAt: Date;
}
