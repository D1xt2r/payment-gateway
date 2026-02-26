import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PaymentsModule } from './payments/payments.module';
import { RawBodyMiddleware } from './common/middleware/raw-body.middleware';
import { Transaction } from './payments/entities/transaction.entity';
import { TransactionAuditLog } from './payments/entities/transaction-audit-log.entity';
import { WebhookEvent } from './payments/entities/webhook-event.entity';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get('DB_HOST', 'localhost'),
        port: config.get<number>('DB_PORT', 5432),
        username: config.get('DB_USERNAME', 'postgres'),
        password: config.get('DB_PASSWORD', 'password'),
        database: config.get('DB_NAME', 'payment_gateway'),
        entities: [Transaction, TransactionAuditLog, WebhookEvent],
        synchronize: config.get('NODE_ENV') !== 'production',
        logging: config.get('NODE_ENV') === 'development',
      }),
      inject: [ConfigService],
    }),
    PaymentsModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Raw body middleware is scoped ONLY to webhook routes
    // so global json() parsing is not disrupted
    consumer
      .apply(RawBodyMiddleware)
      .forRoutes(
        { path: 'webhooks/stripe', method: RequestMethod.POST },
        { path: 'webhooks/paystack', method: RequestMethod.POST },
        { path: 'webhooks/paypal', method: RequestMethod.POST },
      );
  }
}
