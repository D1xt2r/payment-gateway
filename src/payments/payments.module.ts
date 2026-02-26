import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Transaction } from './entities/transaction.entity';
import { TransactionAuditLog } from './entities/transaction-audit-log.entity';
import { WebhookEvent } from './entities/webhook-event.entity';
import { StripeProvider } from './providers/stripe.provider';
import { PaypalProvider } from './providers/paypal.provider';
import { PaystackProvider } from './providers/paystack.provider';
import { PaymentService } from './services/payment.service';
import { WebhookService } from './services/webhook.service';
import { PaymentStateMachineService } from './services/payment-state-machine.service';
import { PaymentController } from './controllers/payment.controller';
import { WebhookController } from './controllers/webhook.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([Transaction, TransactionAuditLog, WebhookEvent]),
  ],
  providers: [
    StripeProvider,
    PaypalProvider,
    PaystackProvider,
    PaymentStateMachineService,
    PaymentService,
    WebhookService,
  ],
  controllers: [PaymentController, WebhookController],
  exports: [PaymentService],
})
export class PaymentsModule {}
