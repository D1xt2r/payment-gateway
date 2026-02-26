export enum PaymentProviderType {
  STRIPE = 'stripe',
  PAYPAL = 'paypal',
  PAYSTACK = 'paystack',
}

export interface InitiatePaymentPayload {
  amount: number;
  currency: string;
  email: string;
  metadata?: Record<string, any>;
  idempotencyKey?: string;
}

export interface InitiatePaymentResult {
  providerReference: string;
  checkoutUrl?: string;
  clientSecret?: string;
  status: string;
  raw: Record<string, any>;
}

export interface VerifyPaymentResult {
  providerReference: string;
  status: 'success' | 'failed' | 'pending';
  amount: number;
  currency: string;
  raw: Record<string, any>;
}

export interface RefundPayload {
  providerReference: string;
  amount?: number;
  currency?: string;
  reason?: string;
}

export interface RefundResult {
  refundReference: string;
  status: string;
  raw: Record<string, any>;
}

export interface PaymentProvider {
  readonly type: PaymentProviderType;
  initiatePayment(payload: InitiatePaymentPayload): Promise<InitiatePaymentResult>;
  verifyPayment(providerReference: string): Promise<VerifyPaymentResult>;
  refund(payload: RefundPayload): Promise<RefundResult>;
  verifyWebhookSignature(rawBody: Buffer, headers: Record<string, string>): boolean | Promise<boolean>;
}
