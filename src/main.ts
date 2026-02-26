import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    // Disable built-in body parser so raw body middleware can read the stream
    // Express json() is applied globally AFTER raw body middleware runs on webhook routes
    bodyParser: false,
  });

  app.use(require('express').json());
  app.use(require('express').urlencoded({ extended: true }));

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  console.log(`Payment Gateway running on port ${port}`);
}

bootstrap();
