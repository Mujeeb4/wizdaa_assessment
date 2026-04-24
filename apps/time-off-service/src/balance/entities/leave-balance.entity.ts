import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  VersionColumn,
  Index,
} from 'typeorm';

/**
 * Stores per-employee, per-location, per-leave-type balance data.
 * `total_days` is authoritative from HCM.
 * `used_days` is computed from APPROVED requests in this service.
 * `pending_days` is the sum of PENDING requests.
 * Optimistic locking via @VersionColumn prevents double-deduction races.
 */
@Entity('leave_balance')
@Index(['employeeId', 'locationId', 'leaveType'], { unique: true })
export class LeaveBalance {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'employee_id' })
  employeeId: string;

  @Column({ name: 'location_id' })
  locationId: string;

  @Column({ name: 'leave_type' })
  leaveType: string;

  /** Total days granted (HCM is source of truth) */
  @Column('decimal', { precision: 10, scale: 2, name: 'total_days', default: 0 })
  totalDays: number;

  /** Days consumed by APPROVED requests */
  @Column('decimal', { precision: 10, scale: 2, name: 'used_days', default: 0 })
  usedDays: number;

  /** Days locked by PENDING requests */
  @Column('decimal', { precision: 10, scale: 2, name: 'pending_days', default: 0 })
  pendingDays: number;

  /** Computed available = total - used - pending */
  get availableDays(): number {
    return Number(this.totalDays) - Number(this.usedDays) - Number(this.pendingDays);
  }

  /** Set if HCM returned a significantly different value during last sync */
  @Column({ name: 'drift_flagged', default: false })
  driftFlagged: boolean;

  /** Timestamp of last successful HCM sync */
  @Column({ name: 'last_synced_at', type: 'datetime', nullable: true })
  lastSyncedAt: Date | null;

  /** Optimistic locking — prevents concurrent balance mutations */
  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
