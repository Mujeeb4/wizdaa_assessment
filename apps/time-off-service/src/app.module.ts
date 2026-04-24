import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { BalanceModule } from './balance/balance.module';
import { TimeOffModule } from './time-off/time-off.module';
import { HcmModule } from './hcm/hcm.module';
import { LeaveBalance } from './balance/entities/leave-balance.entity';
import { SyncLog } from './balance/entities/sync-log.entity';
import { TimeOffRequest } from './time-off/entities/time-off-request.entity';

@Module({
  imports: [
    // Config: reads .env and process.env
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),

    // Schedule: enables @Cron decorators
    ScheduleModule.forRoot(),

    // SQLite via TypeORM
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'sqlite',
        database: config.get<string>('DB_PATH', './data/time_off.sqlite'),
        entities: [LeaveBalance, SyncLog, TimeOffRequest],
        synchronize: true, // OK for SQLite dev/test; use migrations in prod
        logging: false,
      }),
    }),

    BalanceModule,
    TimeOffModule,
    HcmModule,
  ],
})
export class AppModule {}
