import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsOptional,
  ValidateNested,
  IsArray,
  ArrayNotEmpty,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class BatchBalanceItemDto {
  @ApiProperty({ example: 'emp-001' })
  @IsString()
  @IsNotEmpty()
  employeeId: string;

  @ApiProperty({ example: 'loc-us-east' })
  @IsString()
  @IsNotEmpty()
  locationId: string;

  @ApiProperty({ example: 'ANNUAL' })
  @IsString()
  @IsNotEmpty()
  leaveType: string;

  @ApiProperty({ description: 'Total days granted by HCM', example: 20 })
  @IsNumber()
  @IsPositive()
  totalDays: number;

  @ApiProperty({ description: 'Days already used per HCM', example: 3 })
  @IsNumber()
  usedDays: number;
}

export class BatchSyncDto {
  @ApiProperty({ type: [BatchBalanceItemDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => BatchBalanceItemDto)
  balances: BatchBalanceItemDto[];
}

export class GetBalancesQueryDto {
  @ApiPropertyOptional({ example: 'emp-001' })
  @IsString()
  @IsOptional()
  employeeId?: string;

  @ApiPropertyOptional({ example: 'loc-us-east' })
  @IsString()
  @IsOptional()
  locationId?: string;

  @ApiPropertyOptional({ example: 'ANNUAL' })
  @IsString()
  @IsOptional()
  leaveType?: string;
}
