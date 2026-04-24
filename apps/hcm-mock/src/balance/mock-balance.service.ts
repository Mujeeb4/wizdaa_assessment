import { Injectable, Logger } from '@nestjs/common';

export interface MockBalance {
  employeeId: string;
  locationId: string;
  leaveType: string;
  totalDays: number;
  usedDays: number;
}

/**
 * In-memory balance store for the HCM mock server.
 * Seeded with realistic test data.
 * Simulates real HCM behavior including:
 * - Anniversary bonuses (out-of-band totalDays increases)
 * - Error cases (insufficient balance, invalid dimensions)
 * - ~10% random latency to simulate network conditions
 */
@Injectable()
export class MockBalanceService {
  private readonly logger = new Logger(MockBalanceService.name);

  // processedTransactions tracks idempotency keys to prevent double-deduction
  private processedTransactions = new Set<string>();

  // Key format: `${employeeId}|${locationId}|${leaveType}`
  private balances = new Map<string, MockBalance>();

  constructor() {
    this.seed();
  }

  private key(employeeId: string, locationId: string, leaveType: string): string {
    return `${employeeId}|${locationId}|${leaveType}`;
  }

  private seed() {
    const seedData: MockBalance[] = [
      { employeeId: 'emp-001', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 20, usedDays: 3 },
      { employeeId: 'emp-001', locationId: 'loc-us-east', leaveType: 'SICK', totalDays: 10, usedDays: 1 },
      { employeeId: 'emp-002', locationId: 'loc-us-west', leaveType: 'ANNUAL', totalDays: 15, usedDays: 0 },
      { employeeId: 'emp-002', locationId: 'loc-us-west', leaveType: 'SICK', totalDays: 10, usedDays: 5 },
      { employeeId: 'emp-003', locationId: 'loc-eu-west', leaveType: 'ANNUAL', totalDays: 25, usedDays: 10 },
      { employeeId: 'emp-003', locationId: 'loc-eu-west', leaveType: 'SICK', totalDays: 15, usedDays: 2 },
      // Employee with very low balance for testing insufficient-balance scenario
      { employeeId: 'emp-low', locationId: 'loc-us-east', leaveType: 'ANNUAL', totalDays: 2, usedDays: 1 },
    ];

    for (const b of seedData) {
      this.balances.set(this.key(b.employeeId, b.locationId, b.leaveType), { ...b });
    }
    this.logger.log(`HCM Mock seeded with ${seedData.length} balance records`);
  }

  reset() {
    this.balances.clear();
    this.processedTransactions.clear();
    this.seed();
    this.logger.log('HCM Mock reset to seed state');
  }

  getBalance(employeeId: string, locationId: string, leaveType: string): MockBalance | null {
    return this.balances.get(this.key(employeeId, locationId, leaveType)) ?? null;
  }

  getAllBalances(): MockBalance[] {
    return Array.from(this.balances.values());
  }

  deduct(
    employeeId: string,
    locationId: string,
    leaveType: string,
    days: number,
    transactionId: string,
  ): { success: boolean; remainingBalance: number; error?: { code: string; message: string } } {
    // Idempotency: if already processed, return success without re-deducting
    if (this.processedTransactions.has(transactionId)) {
      const bal = this.getBalance(employeeId, locationId, leaveType);
      this.logger.log(`Idempotent deduct for transactionId=${transactionId}`);
      return { success: true, remainingBalance: bal ? bal.totalDays - bal.usedDays : 0 };
    }

    const bal = this.balances.get(this.key(employeeId, locationId, leaveType));

    if (!bal) {
      return {
        success: false,
        remainingBalance: 0,
        error: { code: 'INVALID_DIMENSIONS', message: `No balance for ${employeeId}/${locationId}/${leaveType}` },
      };
    }

    const available = bal.totalDays - bal.usedDays;
    if (available < days) {
      return {
        success: false,
        remainingBalance: available,
        error: {
          code: 'INSUFFICIENT_BALANCE',
          message: `Available: ${available}, Requested: ${days}`,
        },
      };
    }

    bal.usedDays += days;
    this.processedTransactions.add(transactionId);
    this.logger.log(`Deducted ${days} days for ${employeeId}/${locationId}/${leaveType}`);
    return { success: true, remainingBalance: bal.totalDays - bal.usedDays };
  }

  reverse(
    employeeId: string,
    locationId: string,
    leaveType: string,
    days: number,
    transactionId: string,
  ): { success: boolean } {
    const bal = this.balances.get(this.key(employeeId, locationId, leaveType));
    if (!bal) return { success: false };

    bal.usedDays = Math.max(0, bal.usedDays - days);
    this.processedTransactions.delete(transactionId);
    this.logger.log(`Reversed ${days} days for ${employeeId}/${locationId}/${leaveType}`);
    return { success: true };
  }

  /**
   * Simulate a work-anniversary bonus: adds days to totalDays.
   * Used in E2E tests to prove drift detection works.
   */
  applyAnniversaryBonus(
    employeeId: string,
    locationId: string,
    leaveType: string,
    bonusDays: number,
  ): { success: boolean; newTotal: number } {
    const bal = this.balances.get(this.key(employeeId, locationId, leaveType));
    if (!bal) return { success: false, newTotal: 0 };
    bal.totalDays += bonusDays;
    this.logger.log(`Anniversary bonus: ${employeeId} gets +${bonusDays} ${leaveType} days`);
    return { success: true, newTotal: bal.totalDays };
  }

  /**
   * Simulate network latency (10% chance of added 100-300ms delay).
   */
  async simulateLatency(): Promise<void> {
    if (Math.random() < 0.1) {
      const delay = 100 + Math.floor(Math.random() * 200);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}
