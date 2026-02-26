import {
  IsEmail,
  IsEnum,
  IsNumber,
  IsObject,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Length,
  Min,
} from 'class-validator';
import { PaymentProvider } from '../entities/transaction.entity';

export class InitiatePaymentDto {
  @IsNumber()
  @IsPositive()
  @Min(0.01)
  amount: number;

  @IsString()
  @Length(3, 3)
  currency: string;

  @IsEmail()
  email: string;

  @IsEnum(PaymentProvider)
  provider: PaymentProvider;

  @IsObject()
  @IsOptional()
  metadata?: Record<string, any>;
}

export class RefundPaymentDto {
  @IsUUID()
  transactionId: string;

  @IsNumber()
  @IsPositive()
  @IsOptional()
  amount?: number;

  @IsString()
  @IsOptional()
  reason?: string;
}

export class VerifyPaymentDto {
  @IsUUID()
  transactionId: string;
}
