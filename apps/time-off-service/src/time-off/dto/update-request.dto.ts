import { IsString, IsNotEmpty, IsOptional } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ApproveRequestDto {
  @ApiProperty({ description: 'Manager ID approving the request', example: 'mgr-001' })
  @IsString()
  @IsNotEmpty()
  managerId: string;
}

export class RejectRequestDto {
  @ApiProperty({ description: 'Manager ID rejecting the request', example: 'mgr-001' })
  @IsString()
  @IsNotEmpty()
  managerId: string;

  @ApiPropertyOptional({ description: 'Reason for rejection' })
  @IsString()
  @IsOptional()
  reason?: string;
}

export class CancelRequestDto {
  @ApiPropertyOptional({ description: 'Optional cancellation reason' })
  @IsString()
  @IsOptional()
  reason?: string;
}
