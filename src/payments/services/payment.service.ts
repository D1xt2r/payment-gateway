import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';
import {
  Transaction,
  TransactionStatus,
  PaymentProvider as PaymentProviderEnum,
} from '../entities/transaction.entity';
import {
  TransactionAuditLog,
  AuditActor,
} from '../entities/transaction-audit-log.entity';
import { PaymentStateMachineService } from './payment-state-machine.service';
import { InitiatePaymentDto, RefundPaymentDto } from '../dto/payment.dto';
import { PaymentProvider, PaymentProviderType } from '../providers/payment-provider.interface';
import { StripeProvider } from '../providers/stripe.provider';
import { PaypalProvider } from '../providers/paypal.provider';
import { PaystackProvider } from '../providers/paystack.provider';

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);
  private readonly providers: Map<PaymentProviderType, PaymentProvider>;

  constructor(
    @InjectRepository(Transaction)
    private readonly transactionRepo: Repository<Transaction>,
    @InjectRepository(TransactionAuditLog)
    private readonly auditRepo: Repository<TransactionAuditLog>,
    private readonly stateMachine: PaymentStateMachineService,
    private readonly dataSource: DataSource,
    private readonly stripeProvider: StripeProvider,
    private readonly paypalProvider: PaypalProvider,
    private readonly paystackProvider: PaystackProvider,
  ) {
    this.providers = new Map<PaymentProviderType, PaymentProvider>([
      [PaymentProviderType.STRIPE, this.stripeProvider],
      [PaymentProviderType.PAYPAL, this.paypalProvider],
      [PaymentProviderType.PAYSTACK, this.paystackProvider],
    ]);
  }

  private getProvider(type: PaymentProviderType): PaymentProvider {
    const provider = this.providers.get(type);
    if (!provider) {
      throw new BadRequestException(`Unsupported payment provider: ${type}`);
    }
    return provider;
  }

  async initiatePayment(dto: InitiatePaymentDto, idempotencyKey?: string): Promise<Transaction> {
    // Check idempotency — return cached result if key was already used
    if (idempotencyKey) {
      const existing = await this.transactionRepo.findOne({
        where: { idempotencyKey },
      });
      if (existing) {
        this.logger.log(`Idempotency hit for key: ${idempotencyKey}, returning cached transaction ${existing.id}`);
        return existing;
      }
    }

    const provider = this.getProvider(dto.provider as unknown as PaymentProviderType);
    const transactionId = uuidv4();
    const effectiveIdempotencyKey = idempotencyKey ?? transactionId;

    // Create transaction record as PENDING
    const transaction = this.transactionRepo.create({
      id: transactionId,
      provider: dto.provider,
      status: TransactionStatus.PENDING,
      amount: dto.amount,
      currency: dto.currency.toUpperCase(),
      email: dto.email,
      idempotencyKey: effectiveIdempotencyKey,
      metadata: dto.metadata ?? null,
    });

    await this.transactionRepo.save(transaction);
    await this.writeAuditLog({
      transactionId,
      fromStatus: null,
      toStatus: TransactionStatus.PENDING,
      actor: AuditActor.USER,
      note: 'Transaction initiated',
    });

    try {
      // Transition to PROCESSING
      await this.transitionStatus(transaction, TransactionStatus.PROCESSING, AuditActor.SYSTEM);

      const result = await provider.initiatePayment({
        amount: dto.amount,
        currency: dto.currency,
        email: dto.email,
        metadata: { ...dto.metadata, transactionId },
        idempotencyKey: effectiveIdempotencyKey,
      });

      // Update with provider response
      await this.transactionRepo.update(transactionId, {
        providerReference: result.providerReference,
        checkoutUrl: result.checkoutUrl ?? null,
        clientSecret: result.clientSecret ?? null,
        providerRaw: result.raw,
      });

      this.logger.log({
        message: 'Payment initiated',
        transactionId,
        provider: dto.provider,
        providerReference: result.providerReference,
        amount: dto.amount,
        currency: dto.currency,
        event: 'payment.initiated',
      });

      return this.transactionRepo.findOneOrFail({ where: { id: transactionId } });
    } catch (err) {
      await this.transitionStatus(transaction, TransactionStatus.FAILED, AuditActor.SYSTEM, err.message);
      this.logger.error({
        message: 'Payment initiation failed',
        transactionId,
        provider: dto.provider,
        error: err.message,
        event: 'payment.initiation_failed',
      });
      throw err;
    }
  }

  async verifyPayment(transactionId: string): Promise<Transaction> {
    const transaction = await this.transactionRepo.findOne({ where: { id: transactionId } });
    if (!transaction) throw new NotFoundException(`Transaction ${transactionId} not found`);
    if (!transaction.providerReference) throw new BadRequestException('Transaction has no provider reference');

    const provider = this.getProvider(transaction.provider as unknown as PaymentProviderType);
    const result = await provider.verifyPayment(transaction.providerReference);

    const targetStatus =
      result.status === 'success'
        ? TransactionStatus.SUCCESS
        : result.status === 'failed'
        ? TransactionStatus.FAILED
        : transaction.status;

    if (targetStatus !== transaction.status && this.stateMachine.canTransition(transaction.status, targetStatus)) {
      await this.transitionStatus(transaction, targetStatus, AuditActor.SYSTEM, 'Verified via provider API');
      await this.transactionRepo.update(transactionId, { providerRaw: result.raw });
    }

    this.logger.log({
      message: 'Payment verified',
      transactionId,
      provider: transaction.provider,
      status: result.status,
      event: 'payment.verified',
    });

    return this.transactionRepo.findOneOrFail({ where: { id: transactionId } });
  }

  async refundPayment(dto: RefundPaymentDto): Promise<Transaction> {
    const transaction = await this.transactionRepo.findOne({ where: { id: dto.transactionId } });
    if (!transaction) throw new NotFoundException(`Transaction ${dto.transactionId} not found`);
    if (!transaction.providerReference) throw new BadRequestException('No provider reference on transaction');

    this.stateMachine.assertTransition(transaction.status, TransactionStatus.REFUND_INITIATED);

    const provider = this.getProvider(transaction.provider as unknown as PaymentProviderType);
    await this.transitionStatus(transaction, TransactionStatus.REFUND_INITIATED, AuditActor.USER, dto.reason);

    const result = await provider.refund({
      providerReference: transaction.providerReference,
      amount: dto.amount,
      currency: transaction.currency,
      reason: dto.reason,
    });

    await this.transitionStatus(
      { ...transaction, status: TransactionStatus.REFUND_INITIATED },
      TransactionStatus.REFUNDED,
      AuditActor.SYSTEM,
      `Refund ref: ${result.refundReference}`,
    );

    this.logger.log({
      message: 'Payment refunded',
      transactionId: dto.transactionId,
      refundReference: result.refundReference,
      amount: dto.amount,
      event: 'payment.refunded',
    });

    return this.transactionRepo.findOneOrFail({ where: { id: dto.transactionId } });
  }

  async findByProviderReference(providerReference: string): Promise<Transaction | null> {
    return this.transactionRepo.findOne({ where: { providerReference } });
  }

  async getTransaction(transactionId: string): Promise<Transaction> {
    const transaction = await this.transactionRepo.findOne({
      where: { id: transactionId },
      relations: ['auditLogs'],
    });
    if (!transaction) throw new NotFoundException(`Transaction ${transactionId} not found`);
    return transaction;
  }

  async transitionStatus(
    transaction: Transaction | { id: string; status: TransactionStatus },
    toStatus: TransactionStatus,
    actor: AuditActor,
    note?: string,
  ): Promise<void> {
    this.stateMachine.assertTransition(transaction.status, toStatus);
    await this.transactionRepo.update(transaction.id, { status: toStatus });
    await this.writeAuditLog({
      transactionId: transaction.id,
      fromStatus: transaction.status,
      toStatus,
      actor,
      note: note ?? null,
    });
  }

  private async writeAuditLog(params: {
    transactionId: string;
    fromStatus: TransactionStatus | null;
    toStatus: TransactionStatus;
    actor: AuditActor;
    providerReference?: string;
    note?: string | null;
    metadata?: Record<string, any>;
  }): Promise<void> {
    const log = this.auditRepo.create({
      transactionId: params.transactionId,
      transaction: { id: params.transactionId } as Transaction,
      fromStatus: params.fromStatus,
      toStatus: params.toStatus,
      actor: params.actor,
      providerReference: params.providerReference ?? null,
      note: params.note ?? null,
      metadata: params.metadata ?? null,
    });
    await this.auditRepo.save(log);

    this.logger.log({
      message: 'Transaction status transitioned',
      transactionId: params.transactionId,
      fromStatus: params.fromStatus,
      toStatus: params.toStatus,
      actor: params.actor,
      event: 'transaction.status_changed',
    });
  }
}
