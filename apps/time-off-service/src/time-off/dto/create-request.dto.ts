import {
  IsString,
  IsNotEmpty,
  IsDateString,
  IsNumber,
  IsPositive,
  IsOptional,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateTimeOffRequestDto {
  @ApiProperty({ description: 'Employee ID', example: 'emp-001' })
  @IsString()
  @IsNotEmpty()
  employeeId: string;

  @ApiProperty({ description: 'Location ID', example: 'loc-us-east' })
  @IsString()
  @IsNotEmpty()
  locationId: string;

  @ApiProperty({ description: 'Leave type (e.g. ANNUAL, SICK)', example: 'ANNUAL' })
  @IsString()
  @IsNotEmpty()
  leaveType: string;

  @ApiProperty({ description: 'Start date (YYYY-MM-DD)', example: '2025-06-01' })
  @IsDateString()
  startDate: string;

  @ApiProperty({ description: 'End date (YYYY-MM-DD)', example: '2025-06-05' })
  @IsDateString()
  endDate: string;

  @ApiProperty({ description: 'Number of days requested', example: 5 })
  @IsNumber()
  @IsPositive()
  @Min(0.5)
  daysRequested: number;

  @ApiPropertyOptional({ description: 'Optional reason for the request' })
  @IsString()
  @IsOptional()
  reason?: string;
}
