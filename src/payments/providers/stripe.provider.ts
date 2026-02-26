import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import {
  InitiatePaymentPayload,
  InitiatePaymentResult,
  PaymentProvider,
  PaymentProviderType,
  RefundPayload,
  RefundResult,
  VerifyPaymentResult,
} from './payment-provider.interface';

@Injectable()
export class StripeProvider implements PaymentProvider {
  readonly type = PaymentProviderType.STRIPE;
  private readonly stripe: Stripe;
  private readonly webhookSecret: string;
  private readonly logger = new Logger(StripeProvider.name);

  constructor(private readonly config: ConfigService) {
    this.stripe = new Stripe(this.config.getOrThrow<string>('STRIPE_SECRET_KEY'), {
      apiVersion: '2023-10-16',
    });
    this.webhookSecret = this.config.getOrThrow<string>('STRIPE_WEBHOOK_SECRET');
  }

  async initiatePayment(payload: InitiatePaymentPayload): Promise<InitiatePaymentResult> {
    const intent = await this.stripe.paymentIntents.create(
      {
        amount: Math.round(payload.amount * 100),
        currency: payload.currency.toLowerCase(),
        receipt_email: payload.email,
        metadata: payload.metadata ?? {},
      },
      payload.idempotencyKey ? { idempotencyKey: payload.idempotencyKey } : undefined,
    );

    return {
      providerReference: intent.id,
      clientSecret: intent.client_secret ?? undefined,
      status: intent.status,
      raw: intent as unknown as Record<string, any>,
    };
  }

  async verifyPayment(providerReference: string): Promise<VerifyPaymentResult> {
    const intent = await this.stripe.paymentIntents.retrieve(providerReference);

    const statusMap: Record<string, 'success' | 'failed' | 'pending'> = {
      succeeded: 'success',
      canceled: 'failed',
      requires_payment_method: 'failed',
      processing: 'pending',
      requires_confirmation: 'pending',
      requires_action: 'pending',
    };

    return {
      providerReference: intent.id,
      status: statusMap[intent.status] ?? 'pending',
      amount: intent.amount / 100,
      currency: intent.currency.toUpperCase(),
      raw: intent as unknown as Record<string, any>,
    };
  }

  async refund(payload: RefundPayload): Promise<RefundResult> {
    const refund = await this.stripe.refunds.create({
      payment_intent: payload.providerReference,
      ...(payload.amount ? { amount: Math.round(payload.amount * 100) } : {}),
      ...(payload.reason ? { reason: payload.reason as Stripe.RefundCreateParams.Reason } : {}),
    });

    return {
      refundReference: refund.id,
      status: refund.status ?? 'unknown',
      raw: refund as unknown as Record<string, any>,
    };
  }

  verifyWebhookSignature(rawBody: Buffer, headers: Record<string, string>): boolean {
    try {
      const signature = headers['stripe-signature'];
      this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
      return true;
    } catch (err) {
      this.logger.warn(`Stripe webhook signature verification failed: ${err.message}`);
      return false;
    }
  }
}
