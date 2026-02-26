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
export class PaypalProvider implements PaymentProvider {
  readonly type = PaymentProviderType.PAYPAL;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly webhookId: string;
  private readonly baseUrl: string;
  private readonly logger = new Logger(PaypalProvider.name);
  private accessToken: string | null = null;
  private tokenExpiresAt = 0;

  constructor(private readonly config: ConfigService) {
    this.clientId = this.config.getOrThrow<string>('PAYPAL_CLIENT_ID');
    this.clientSecret = this.config.getOrThrow<string>('PAYPAL_CLIENT_SECRET');
    this.webhookId = this.config.getOrThrow<string>('PAYPAL_WEBHOOK_ID');
    const isSandbox = this.config.get<string>('PAYPAL_ENV', 'sandbox') === 'sandbox';
    this.baseUrl = isSandbox
      ? 'https://api-m.sandbox.paypal.com'
      : 'https://api-m.paypal.com';
  }

  private async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.accessToken && now < this.tokenExpiresAt) {
      return this.accessToken;
    }

    const credentials = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');
    const response = await axios.post(
      `${this.baseUrl}/v1/oauth2/token`,
      'grant_type=client_credentials',
      {
        headers: {
          Authorization: `Basic ${credentials}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      },
    );

    this.accessToken = response.data.access_token;
    this.tokenExpiresAt = now + response.data.expires_in * 1000 - 60000;
    return this.accessToken!;
  }

  private async client(): Promise<AxiosInstance> {
    const token = await this.getAccessToken();
    return axios.create({
      baseURL: this.baseUrl,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });
  }

  async initiatePayment(payload: InitiatePaymentPayload): Promise<InitiatePaymentResult> {
    const http = await this.client();
    const response = await http.post('/v2/checkout/orders', {
      intent: 'CAPTURE',
      purchase_units: [
        {
          amount: {
            currency_code: payload.currency.toUpperCase(),
            value: payload.amount.toFixed(2),
          },
          custom_id: payload.metadata?.transactionId,
          description: payload.metadata?.description,
        },
      ],
      application_context: {
        return_url: payload.metadata?.returnUrl ?? 'https://example.com/success',
        cancel_url: payload.metadata?.cancelUrl ?? 'https://example.com/cancel',
      },
    });

    const data = response.data;
    const approveLink = data.links?.find((l: any) => l.rel === 'approve')?.href;

    return {
      providerReference: data.id,
      checkoutUrl: approveLink,
      status: data.status,
      raw: data,
    };
  }

  async verifyPayment(providerReference: string): Promise<VerifyPaymentResult> {
    const http = await this.client();
    const response = await http.get(`/v2/checkout/orders/${providerReference}`);
    const data = response.data;

    const statusMap: Record<string, 'success' | 'failed' | 'pending'> = {
      COMPLETED: 'success',
      CAPTURED: 'success',
      VOIDED: 'failed',
      CREATED: 'pending',
      SAVED: 'pending',
      APPROVED: 'pending',
      PAYER_ACTION_REQUIRED: 'pending',
    };

    const unit = data.purchase_units?.[0];
    const amount = parseFloat(unit?.amount?.value ?? '0');
    const currency = unit?.amount?.currency_code ?? 'USD';

    return {
      providerReference: data.id,
      status: statusMap[data.status] ?? 'pending',
      amount,
      currency,
      raw: data,
    };
  }

  async refund(payload: RefundPayload): Promise<RefundResult> {
    const http = await this.client();

    // For PayPal we refund at the capture level — providerReference should be the capture ID
    const body: Record<string, any> = {};
    if (payload.amount) {
      body.amount = { value: payload.amount.toFixed(2), currency_code: (payload.currency ?? 'USD').toUpperCase() };
    }
    if (payload.reason) {
      body.note_to_payer = payload.reason;
    }

    const response = await http.post(`/v2/payments/captures/${payload.providerReference}/refund`, body);
    const data = response.data;

    return {
      refundReference: data.id,
      status: data.status,
      raw: data,
    };
  }

  async verifyWebhookSignature(rawBody: Buffer, headers: Record<string, string>): Promise<boolean> {
    try {
      const http = await this.client();
      const response = await http.post('/v1/notifications/verify-webhook-signature', {
        transmission_id: headers['paypal-transmission-id'],
        transmission_time: headers['paypal-transmission-time'],
        cert_url: headers['paypal-cert-url'],
        auth_algo: headers['paypal-auth-algo'],
        transmission_sig: headers['paypal-transmission-sig'],
        webhook_id: this.webhookId,
        webhook_event: JSON.parse(rawBody.toString()),
      });
      return response.data.verification_status === 'SUCCESS';
    } catch (err) {
      this.logger.warn(`PayPal webhook signature verification failed: ${err.message}`);
      return false;
    }
  }
}
