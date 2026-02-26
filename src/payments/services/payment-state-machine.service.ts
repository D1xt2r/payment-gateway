import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TransactionStatus } from '../entities/transaction.entity';

type Transition = {
  from: TransactionStatus[];
  to: TransactionStatus;
};

const VALID_TRANSITIONS: Transition[] = [
  { from: [TransactionStatus.PENDING], to: TransactionStatus.PROCESSING },
  { from: [TransactionStatus.PROCESSING], to: TransactionStatus.SUCCESS },
  { from: [TransactionStatus.PROCESSING], to: TransactionStatus.FAILED },
  { from: [TransactionStatus.FAILED], to: TransactionStatus.PENDING },
  { from: [TransactionStatus.SUCCESS], to: TransactionStatus.REFUND_INITIATED },
  { from: [TransactionStatus.REFUND_INITIATED], to: TransactionStatus.REFUNDED },
];

@Injectable()
export class PaymentStateMachineService {
  private readonly logger = new Logger(PaymentStateMachineService.name);

  canTransition(from: TransactionStatus, to: TransactionStatus): boolean {
    return VALID_TRANSITIONS.some(
      (t) => t.to === to && t.from.includes(from),
    );
  }

  assertTransition(from: TransactionStatus, to: TransactionStatus): void {
    if (!this.canTransition(from, to)) {
      const message = `Invalid payment status transition: ${from} -> ${to}`;
      this.logger.warn(message);
      throw new BadRequestException(message);
    }
  }

  getValidNextStatuses(current: TransactionStatus): TransactionStatus[] {
    return VALID_TRANSITIONS
      .filter((t) => t.from.includes(current))
      .map((t) => t.to);
  }
}
