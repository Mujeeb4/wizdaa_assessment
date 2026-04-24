import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiSecurity } from '@nestjs/swagger';
import { BalanceService } from './balance.service';
import { BatchSyncDto, GetBalancesQueryDto } from './dto/batch-sync.dto';
import { ApiKeyGuard } from '../common/guards/api-key.guard';

@ApiTags('Balances')
@ApiSecurity('X-API-Key')
@UseGuards(ApiKeyGuard)
@Controller('balances')
export class BalanceController {
  constructor(private readonly balanceService: BalanceService) {}

  @Get()
  @ApiOperation({ summary: 'List leave balances (filter by employee/location/type)' })
  @ApiResponse({ status: 200, description: 'Array of leave balance records' })
  async getBalances(@Query() query: GetBalancesQueryDto) {
    return this.balanceService.findBalances(query);
  }

  @Post('sync/:employeeId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Trigger real-time HCM sync for a single employee' })
  @ApiResponse({ status: 200, description: 'Synced balance record' })
  @ApiResponse({ status: 503, description: 'HCM unavailable' })
  async syncEmployee(
    @Param('employeeId') employeeId: string,
    @Query('locationId') locationId: string,
    @Query('leaveType') leaveType: string,
  ) {
    const result = await this.balanceService.syncFromHcm(employeeId, locationId, leaveType);
    if (!result) {
      return {
        message: 'HCM unavailable — sync failed. Local data unchanged.',
        employeeId,
      };
    }
    return result;
  }

  @Post('batch-sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ingest full HCM batch payload to update all balances',
    description:
      'Accepts the full corpus of time-off balances from HCM. Uses upsert to prevent duplicates. Detects and flags balance drift.',
  })
  @ApiResponse({ status: 200, description: 'Sync summary with drift warnings' })
  async batchSync(@Body() dto: BatchSyncDto) {
    return this.balanceService.processBatchSync(dto);
  }
}
