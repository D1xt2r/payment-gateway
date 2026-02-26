import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';

// In production replace with Redis (ioredis) for distributed deployments.
// This in-memory cache is suitable for single-instance demo/portfolio use.
const idempotencyCache = new Map<string, { response: any; expiresAt: number }>();
const TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    const idempotencyKey: string | undefined = request.headers['idempotency-key'];

    if (!idempotencyKey) {
      return next.handle();
    }

    const cached = idempotencyCache.get(idempotencyKey);
    if (cached && cached.expiresAt > Date.now()) {
      const response = context.switchToHttp().getResponse();
      response.setHeader('X-Idempotency-Replayed', 'true');
      return new Observable((observer) => {
        observer.next(cached.response);
        observer.complete();
      });
    }

    return next.handle().pipe(
      tap((responseBody) => {
        idempotencyCache.set(idempotencyKey, {
          response: responseBody,
          expiresAt: Date.now() + TTL_MS,
        });
      }),
    );
  }
}
