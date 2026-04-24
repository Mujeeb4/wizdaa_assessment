import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiSecurity, ApiQuery } from '@nestjs/swagger';
import { TimeOffService } from './time-off.service';
import { CreateTimeOffRequestDto } from './dto/create-request.dto';
import { ApproveRequestDto, RejectRequestDto, CancelRequestDto } from './dto/update-request.dto';
import { RequestStatus } from './entities/time-off-request.entity';
import { ApiKeyGuard } from '../common/guards/api-key.guard';

@ApiTags('Time-Off Requests')
@ApiSecurity('X-API-Key')
@UseGuards(ApiKeyGuard)
@Controller('time-off/requests')
export class TimeOffController {
  constructor(private readonly timeOffService: TimeOffService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Submit a new time-off request' })
  @ApiResponse({ status: 201, description: 'Request created in PENDING status' })
  @ApiResponse({ status: 400, description: 'Validation error or insufficient balance' })
  async create(@Body() dto: CreateTimeOffRequestDto) {
    return this.timeOffService.create(dto);
  }

  @Get()
  @ApiOperation({ summary: 'List time-off requests with optional filters' })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'status', required: false, enum: RequestStatus })
  async findAll(
    @Query('employeeId') employeeId?: string,
    @Query('status') status?: RequestStatus,
  ) {
    return this.timeOffService.findAll({ employeeId, status });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single time-off request by ID' })
  @ApiResponse({ status: 200, description: 'The request' })
  @ApiResponse({ status: 404, description: 'Request not found' })
  async findOne(@Param('id') id: string) {
    return this.timeOffService.findOne(id);
  }

  @Patch(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Approve a pending time-off request',
    description:
      'Validates balance with HCM real-time API, then deducts. Falls back to local balance if HCM is unreachable.',
  })
  @ApiResponse({ status: 200, description: 'Request approved or rejected (with HCM error reason)' })
  async approve(@Param('id') id: string, @Body() dto: ApproveRequestDto) {
    return this.timeOffService.approve(id, dto);
  }

  @Patch(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject a pending time-off request' })
  @ApiResponse({ status: 200, description: 'Request rejected' })
  async reject(@Param('id') id: string, @Body() dto: RejectRequestDto) {
    return this.timeOffService.reject(id, dto);
  }

  @Patch(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel a pending or approved time-off request',
    description: 'If APPROVED, triggers HCM reversal of the deduction.',
  })
  @ApiResponse({ status: 200, description: 'Request cancelled' })
  async cancel(@Param('id') id: string, @Body() dto: CancelRequestDto) {
    return this.timeOffService.cancel(id, dto);
  }
}
