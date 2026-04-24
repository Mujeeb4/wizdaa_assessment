import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MockBalanceService } from './balance/mock-balance.service';
import { MockBalanceController } from './balance/mock-balance.controller';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true })],
  controllers: [MockBalanceController],
  providers: [MockBalanceService],
})
export class AppModule {}
