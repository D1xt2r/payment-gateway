import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { InitiatePaymentDto, RefundPaymentDto } from '../dto/payment.dto';
import { PaymentService } from '../services/payment.service';

@Controller('payments')
export class PaymentController {
  constructor(private readonly paymentService: PaymentService) {}

  @Post('initiate')
  @UseInterceptors(IdempotencyInterceptor)
  initiatePayment(
    @Body() dto: InitiatePaymentDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.paymentService.initiatePayment(dto, idempotencyKey);
  }

  @Post('verify/:transactionId')
  verifyPayment(@Param('transactionId', ParseUUIDPipe) transactionId: string) {
    return this.paymentService.verifyPayment(transactionId);
  }

  @Post('refund')
  refundPayment(@Body() dto: RefundPaymentDto) {
    return this.paymentService.refundPayment(dto);
  }

  @Get(':transactionId')
  getTransaction(@Param('transactionId', ParseUUIDPipe) transactionId: string) {
    return this.paymentService.getTransaction(transactionId);
  }
}
