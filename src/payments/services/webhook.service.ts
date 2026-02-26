import {
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { WebhookEvent, WebhookEventStatus } from '../entities/webhook-event.entity';
import { TransactionStatus, PaymentProvider } from '../entities/transaction.entity';
import { AuditActor } from '../entities/transaction-audit-log.entity';
import { PaymentService } from './payment.service';
import { PaymentStateMachineService } from './payment-state-machine.service';
import { StripeProvider } from '../providers/stripe.provider';
import { PaypalProvider } from '../providers/paypal.provider';
import { PaystackProvider } from '../providers/paystack.provider';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

@Injectable()
export class WebhookService {
  private readonly logger = new Logger(WebhookService.name);

  constructor(
    @InjectRepository(WebhookEvent)
    private readonly webhookEventRepo: Repository<WebhookEvent>,
    private readonly paymentService: PaymentService,
    private readonly stateMachine: PaymentStateMachineService,
    private readonly stripeProvider: StripeProvider,
    private readonly paypalProvider: PaypalProvider,
    private readonly paystackProvider: PaystackProvider,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async handleStripe(rawBody: Buffer, headers: Record<string, string>): Promise<void> {
    if (!await this.stripeProvider.verifyWebhookSignature(rawBody, headers)) {
      throw new UnauthorizedException('Invalid Stripe webhook signature');
    }

    const payload = JSON.parse(rawBody.toString());
    const eventId = payload.id;
    const eventType = payload.type;

    await this.processWebhook(PaymentProvider.STRIPE, eventId, eventType, payload, async () => {
      await this.handleStripeEvent(eventType, payload);
    });
  }

  async handlePaystack(rawBody: Buffer, headers: Record<string, string>): Promise<void> {
    if (!await this.paystackProvider.verifyWebhookSignature(rawBody, headers)) {
      throw new UnauthorizedException('Invalid Paystack webhook signature');
    }

    const payload = JSON.parse(rawBody.toString());
    const eventId = `${payload.event}-${payload.data?.reference ?? Date.now()}`;
    const eventType = payload.event;

    await this.processWebhook(PaymentProvider.PAYSTACK, eventId, eventType, payload, async () => {
      await this.handlePaystackEvent(eventType, payload);
    });
  }

  async handlePaypal(rawBody: Buffer, headers: Record<string, string>): Promise<void> {
    if (!await this.paypalProvider.verifyWebhookSignature(rawBody, headers)) {
      throw new UnauthorizedException('Invalid PayPal webhook signature');
    }

    const payload = JSON.parse(rawBody.toString());
    const eventId = payload.id;
    const eventType = payload.event_type;

    await this.processWebhook(PaymentProvider.PAYPAL, eventId, eventType, payload, async () => {
      await this.handlePaypalEvent(eventType, payload);
    });
  }

  private async processWebhook(
    provider: PaymentProvider,
    providerEventId: string,
    eventType: string,
    payload: Record<string, any>,
    handler: () => Promise<void>,
  ): Promise<void> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Idempotency check — insert with UNIQUE constraint on providerEventId
      const existing = await this.webhookEventRepo.findOne({ where: { providerEventId } });

      if (existing) {
        if (existing.status === WebhookEventStatus.PROCESSED) {
          this.logger.log({
            message: 'Duplicate webhook event ignored',
            provider,
            providerEventId,
            eventType,
            event: 'webhook.duplicate_ignored',
          });
          await queryRunner.rollbackTransaction();
          return;
        }
        // Allow re-processing of previously failed events
        existing.processingAttempts += 1;
        await this.webhookEventRepo.save(existing);
      } else {
        const webhookEvent = this.webhookEventRepo.create({
          providerEventId,
          provider,
          eventType,
          status: WebhookEventStatus.RECEIVED,
          payload,
          processingAttempts: 1,
        });
        await this.webhookEventRepo.save(webhookEvent);
      }

      await handler();

      await this.webhookEventRepo.update(
        { providerEventId },
        { status: WebhookEventStatus.PROCESSED },
      );

      await queryRunner.commitTransaction();

      this.logger.log({
        message: 'Webhook processed successfully',
        provider,
        providerEventId,
        eventType,
        event: 'webhook.processed',
      });
    } catch (err) {
      await queryRunner.rollbackTransaction();
      await this.webhookEventRepo.update(
        { providerEventId },
        { status: WebhookEventStatus.FAILED, errorMessage: err.message },
      );

      this.logger.error({
        message: 'Webhook processing failed',
        provider,
        providerEventId,
        eventType,
        error: err.message,
        event: 'webhook.failed',
      });

      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  private async handleStripeEvent(eventType: string, payload: Record<string, any>): Promise<void> {
    const object = payload.data?.object;
    const providerReference = object?.id;

    if (!providerReference) return;

    const transaction = await this.paymentService.findByProviderReference(providerReference);
    if (!transaction) {
      this.logger.warn(`No transaction found for Stripe reference: ${providerReference}`);
      return;
    }

    switch (eventType) {
      case 'payment_intent.succeeded':
        if (this.stateMachine.canTransition(transaction.status, TransactionStatus.SUCCESS)) {
          await this.paymentService.transitionStatus(transaction, TransactionStatus.SUCCESS, AuditActor.WEBHOOK, 'Stripe payment_intent.succeeded');
        }
        break;
      case 'payment_intent.payment_failed':
        if (this.stateMachine.canTransition(transaction.status, TransactionStatus.FAILED)) {
          await this.paymentService.transitionStatus(transaction, TransactionStatus.FAILED, AuditActor.WEBHOOK, 'Stripe payment_intent.payment_failed');
        }
        break;
      case 'charge.refunded':
        if (this.stateMachine.canTransition(transaction.status, TransactionStatus.REFUNDED)) {
          await this.paymentService.transitionStatus(transaction, TransactionStatus.REFUNDED, AuditActor.WEBHOOK, 'Stripe charge.refunded');
        }
        break;
      default:
        this.logger.log(`Unhandled Stripe event type: ${eventType}`);
    }
  }

  private async handlePaystackEvent(eventType: string, payload: Record<string, any>): Promise<void> {
    const reference = payload.data?.reference;
    if (!reference) return;

    const transaction = await this.paymentService.findByProviderReference(reference);
    if (!transaction) {
      this.logger.warn(`No transaction found for Paystack reference: ${reference}`);
      return;
    }

    switch (eventType) {
      case 'charge.success':
        if (this.stateMachine.canTransition(transaction.status, TransactionStatus.SUCCESS)) {
          await this.paymentService.transitionStatus(transaction, TransactionStatus.SUCCESS, AuditActor.WEBHOOK, 'Paystack charge.success');
        }
        break;
      case 'charge.failed':
        if (this.stateMachine.canTransition(transaction.status, TransactionStatus.FAILED)) {
          await this.paymentService.transitionStatus(transaction, TransactionStatus.FAILED, AuditActor.WEBHOOK, 'Paystack charge.failed');
        }
        break;
      case 'transfer.success':
      case 'refund.processed':
        if (this.stateMachine.canTransition(transaction.status, TransactionStatus.REFUNDED)) {
          await this.paymentService.transitionStatus(transaction, TransactionStatus.REFUNDED, AuditActor.WEBHOOK, 'Paystack refund.processed');
        }
        break;
      default:
        this.logger.log(`Unhandled Paystack event type: ${eventType}`);
    }
  }

  private async handlePaypalEvent(eventType: string, payload: Record<string, any>): Promise<void> {
    const orderId = payload.resource?.id ?? payload.resource?.supplementary_data?.related_ids?.order_id;
    if (!orderId) return;

    const transaction = await this.paymentService.findByProviderReference(orderId);
    if (!transaction) {
      this.logger.warn(`No transaction found for PayPal order: ${orderId}`);
      return;
    }

    switch (eventType) {
      case 'PAYMENT.CAPTURE.COMPLETED':
        if (this.stateMachine.canTransition(transaction.status, TransactionStatus.SUCCESS)) {
          await this.paymentService.transitionStatus(transaction, TransactionStatus.SUCCESS, AuditActor.WEBHOOK, 'PayPal PAYMENT.CAPTURE.COMPLETED');
        }
        break;
      case 'PAYMENT.CAPTURE.DENIED':
      case 'PAYMENT.CAPTURE.DECLINED':
        if (this.stateMachine.canTransition(transaction.status, TransactionStatus.FAILED)) {
          await this.paymentService.transitionStatus(transaction, TransactionStatus.FAILED, AuditActor.WEBHOOK, `PayPal ${eventType}`);
        }
        break;
      case 'PAYMENT.CAPTURE.REFUNDED':
        if (this.stateMachine.canTransition(transaction.status, TransactionStatus.REFUNDED)) {
          await this.paymentService.transitionStatus(transaction, TransactionStatus.REFUNDED, AuditActor.WEBHOOK, 'PayPal PAYMENT.CAPTURE.REFUNDED');
        }
        break;
      default:
        this.logger.log(`Unhandled PayPal event type: ${eventType}`);
    }
  }
}
