import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  VersionColumn,
  Index,
} from 'typeorm';

export enum RequestStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
}

/**
 * Lifecycle of a single time-off request.
 * State machine: PENDING → APPROVED | REJECTED | CANCELLED
 *                APPROVED → CANCELLED  (triggers HCM reversal)
 * hcmTransactionId is used as idempotency key on HCM API calls.
 */
@Entity('time_off_request')
@Index(['employeeId', 'status'])
export class TimeOffRequest {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'employee_id' })
  employeeId: string;

  @Column({ name: 'location_id' })
  locationId: string;

  @Column({ name: 'leave_type' })
  leaveType: string;

  @Column({ name: 'start_date', type: 'date' })
  startDate: string;

  @Column({ name: 'end_date', type: 'date' })
  endDate: string;

  @Column('decimal', { precision: 10, scale: 2, name: 'days_requested' })
  daysRequested: number;

  @Column({
    type: 'text',
    default: RequestStatus.PENDING,
  })
  status: RequestStatus;

  @Column({ nullable: true, type: 'text' })
  reason: string | null;

  @Column({ name: 'manager_id', type: 'text', nullable: true })
  managerId: string | null;

  /**
   * UUID sent to HCM for deduplication — generated once on creation.
   * If a retry sends the same ID, HCM must treat it as idempotent.
   */
  @Column({ name: 'hcm_transaction_id', unique: true })
  hcmTransactionId: string;

  /** Last error message from HCM, if any */
  @Column({ name: 'hcm_error', nullable: true, type: 'text' })
  hcmError: string | null;

  /**
   * True when HCM was unreachable at approval time; balance was approved
   * using local data only. Should be reconciled on next HCM sync.
   */
  @Column({ name: 'hcm_unconfirmed', default: false })
  hcmUnconfirmed: boolean;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
