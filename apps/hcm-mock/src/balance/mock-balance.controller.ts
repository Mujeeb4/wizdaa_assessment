import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  HttpCode,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { MockBalanceService } from './mock-balance.service';

@Controller('hcm')
export class MockBalanceController {
  constructor(private readonly svc: MockBalanceService) {}

  /** Real-time balance lookup */
  @Get('balances')
  async getBalance(
    @Query('employeeId') employeeId: string,
    @Query('locationId') locationId: string,
    @Query('leaveType') leaveType: string,
  ) {
    await this.svc.simulateLatency();
    const bal = this.svc.getBalance(employeeId, locationId, leaveType);
    if (!bal) {
      throw new NotFoundException(
        `No balance for ${employeeId}/${locationId}/${leaveType}`,
      );
    }
    return bal;
  }

  /** Deduct days from HCM (called on request approval) */
  @Post('balances/deduct')
  @HttpCode(HttpStatus.OK)
  async deduct(
    @Body()
    body: {
      employeeId: string;
      locationId: string;
      leaveType: string;
      days: number;
      transactionId: string;
    },
  ) {
    await this.svc.simulateLatency();
    return this.svc.deduct(
      body.employeeId,
      body.locationId,
      body.leaveType,
      body.days,
      body.transactionId,
    );
  }

  /** Reverse a deduction (called on approved request cancellation) */
  @Post('balances/reverse')
  @HttpCode(HttpStatus.OK)
  async reverse(
    @Body()
    body: {
      employeeId: string;
      locationId: string;
      leaveType: string;
      days: number;
      transactionId: string;
    },
  ) {
    await this.svc.simulateLatency();
    return this.svc.reverse(
      body.employeeId,
      body.locationId,
      body.leaveType,
      body.days,
      body.transactionId,
    );
  }

  /** Full batch payload — returns all current HCM balances */
  @Get('batch')
  async getBatch() {
    return { balances: this.svc.getAllBalances() };
  }

  // ─── Simulation Endpoints (for testing) ──────────────────────────────────

  /** Simulate work anniversary bonus */
  @Post('simulate/anniversary-bonus')
  @HttpCode(HttpStatus.OK)
  async anniversaryBonus(
    @Body()
    body: {
      employeeId: string;
      locationId: string;
      leaveType: string;
      bonusDays: number;
    },
  ) {
    return this.svc.applyAnniversaryBonus(
      body.employeeId,
      body.locationId,
      body.leaveType,
      body.bonusDays,
    );
  }

  /** Reset all balances to seed state */
  @Post('simulate/reset')
  @HttpCode(HttpStatus.OK)
  async reset() {
    this.svc.reset();
    return { message: 'HCM Mock reset to seed state' };
  }
}
