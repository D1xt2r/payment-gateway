import {
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import { WebhookService } from '../services/webhook.service';

@Controller('webhooks')
export class WebhookController {
  constructor(private readonly webhookService: WebhookService) {}

  @Post('stripe')
  @HttpCode(HttpStatus.OK)
  handleStripe(@Req() req: Request) {
    const rawBody: Buffer = (req as any).rawBody;
    return this.webhookService.handleStripe(rawBody, req.headers as Record<string, string>);
  }

  @Post('paystack')
  @HttpCode(HttpStatus.OK)
  handlePaystack(@Req() req: Request) {
    const rawBody: Buffer = (req as any).rawBody;
    return this.webhookService.handlePaystack(rawBody, req.headers as Record<string, string>);
  }

  @Post('paypal')
  @HttpCode(HttpStatus.OK)
  handlePaypal(@Req() req: Request) {
    const rawBody: Buffer = (req as any).rawBody;
    return this.webhookService.handlePaypal(rawBody, req.headers as Record<string, string>);
  }
}
