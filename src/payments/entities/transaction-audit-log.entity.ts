import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Transaction, TransactionStatus } from './transaction.entity';

export enum AuditActor {
  SYSTEM = 'system',
  USER = 'user',
  WEBHOOK = 'webhook',
}

@Entity('transaction_audit_logs')
export class TransactionAuditLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Transaction, (tx) => tx.auditLogs, { onDelete: 'CASCADE' })
  transaction: Transaction;

  @Column({ type: 'varchar' })
  transactionId: string;

  @Column({ type: 'enum', enum: TransactionStatus, nullable: true })
  fromStatus: TransactionStatus | null;

  @Column({ type: 'enum', enum: TransactionStatus })
  toStatus: TransactionStatus;

  @Column({ type: 'enum', enum: AuditActor, default: AuditActor.SYSTEM })
  actor: AuditActor;

  @Column({ type: 'varchar', nullable: true })
  providerReference: string | null;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, any> | null;

  @CreateDateColumn()
  createdAt: Date;
}
