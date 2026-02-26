import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import axios, { AxiosInstance } from 'axios';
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
export class PaystackProvider implements PaymentProvider {
  readonly type = PaymentProviderType.PAYSTACK;
  private readonly client: AxiosInstance;
  private readonly secretKey: string;
  private readonly logger = new Logger(PaystackProvider.name);

  constructor(private readonly config: ConfigService) {
    this.secretKey = this.config.getOrThrow<string>('PAYSTACK_SECRET_KEY');
    this.client = axios.create({
      baseURL: 'https://api.paystack.co',
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        'Content-Type': 'application/json',
      },
    });
  }

  async initiatePayment(payload: InitiatePaymentPayload): Promise<InitiatePaymentResult> {
    const response = await this.client.post('/transaction/initialize', {
      email: payload.email,
      amount: Math.round(payload.amount * 100),
      currency: payload.currency.toUpperCase(),
      metadata: payload.metadata ?? {},
      reference: payload.idempotencyKey,
    });

    const data = response.data.data;

    return {
      providerReference: data.reference,
      checkoutUrl: data.authorization_url,
      status: 'pending',
      raw: data,
    };
  }

  async verifyPayment(providerReference: string): Promise<VerifyPaymentResult> {
    const response = await this.client.get(`/transaction/verify/${providerReference}`);
    const data = response.data.data;

    const statusMap: Record<string, 'success' | 'failed' | 'pending'> = {
      success: 'success',
      failed: 'failed',
      abandoned: 'failed',
      pending: 'pending',
      ongoing: 'pending',
      processing: 'pending',
    };

    return {
      providerReference: data.reference,
      status: statusMap[data.status] ?? 'pending',
      amount: data.amount / 100,
      currency: data.currency,
      raw: data,
    };
  }

  async refund(payload: RefundPayload): Promise<RefundResult> {
    const body: Record<string, any> = {
      transaction: payload.providerReference,
    };
    if (payload.amount) {
      body.amount = Math.round(payload.amount * 100);
    }

    const response = await this.client.post('/refund', body);
    const data = response.data.data;

    return {
      refundReference: data.id?.toString() ?? payload.providerReference,
      status: data.status,
      raw: data,
    };
  }

  verifyWebhookSignature(rawBody: Buffer, headers: Record<string, string>): boolean {
    try {
      const signature = headers['x-paystack-signature'];
      const hash = crypto
        .createHmac('sha512', this.secretKey)
        .update(rawBody)
        .digest('hex');

      return hash === signature;
    } catch (err) {
      this.logger.warn(`Paystack webhook signature verification failed: ${err.message}`);
      return false;
    }
  }
}
