# Payment Gateway

A production-ready multi-provider payment gateway built with **NestJS** and **TypeScript**, supporting **Stripe**, **PayPal**, and **Paystack** through a unified API.

---

## Table of Contents

- [Features](#features)
- [Tech Stack](#tech-stack)
- [Architecture](#architecture)
- [Database Schema](#database-schema)
- [Transaction State Machine](#transaction-state-machine)
- [Setup](#setup)
- [API Reference](#api-reference)
- [Webhooks](#webhooks)
- [Known Limitations](#known-limitations)

---

## Features

- **Unified API** — initiate, verify, and refund payments across Stripe, PayPal, and Paystack with one consistent interface
- **Transaction state machine** — enforces valid status transitions with a full audit trail on every change
- **Webhook processing** — verifies signatures and handles events from all three providers with idempotency protection
- **Idempotency** — duplicate payment requests return the cached result; duplicate webhook events are ignored
- **Audit logging** — every status change records who made it (user, system, or webhook), when, and why
- **Raw body middleware** — webhook routes capture the raw request body required for signature verification

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | NestJS 10 |
| Language | TypeScript 5 |
| Database | PostgreSQL 14+ via TypeORM |
| HTTP Client | Axios |
| Stripe SDK | `stripe` npm package |
| PayPal | REST API (OAuth2) |
| Paystack | REST API |
| Validation | `class-validator` + `class-transformer` |

---

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                        HTTP Layer                        │
│   PaymentController         WebhookController           │
│   POST /payments/initiate   POST /webhooks/stripe        │
│   POST /payments/verify     POST /webhooks/paypal        │
│   POST /payments/refund     POST /webhooks/paystack      │
│   GET  /payments/:id                                     │
└────────────────────┬────────────────┬────────────────────┘
                     │                │
          ┌──────────▼──────┐ ┌───────▼────────┐
          │  PaymentService │ │ WebhookService │
          │  (orchestration)│ │ (event handler)│
          └──────┬──────────┘ └───────┬────────┘
                 │                    │
     ┌───────────▼────────────────────▼───────────┐
     │           PaymentStateMachineService        │
     │   PENDING → PROCESSING → SUCCESS/FAILED     │
     │   SUCCESS → REFUND_INITIATED → REFUNDED     │
     └───────────────────────┬─────────────────────┘
                             │
     ┌───────────────────────▼─────────────────────┐
     │              Provider Abstraction            │
     │  ┌─────────────┐ ┌──────────┐ ┌──────────┐ │
     │  │StripeProvider│ │ PayPal  │ │Paystack  │ │
     │  │             │ │Provider │ │Provider  │ │
     │  └─────────────┘ └──────────┘ └──────────┘ │
     └───────────────────────┬─────────────────────┘
                             │
     ┌───────────────────────▼─────────────────────┐
     │                  PostgreSQL                  │
     │  transactions  audit_logs  webhook_events    │
     └─────────────────────────────────────────────┘
```

### Module Structure

```
src/
├── main.ts                            # Bootstrap, global pipes
├── app.module.ts                      # Root module, DB config, middleware
│
├── common/
│   ├── interceptors/
│   │   └── idempotency.interceptor.ts # Caches responses by Idempotency-Key header
│   └── middleware/
│       └── raw-body.middleware.ts     # Captures raw Buffer for webhook sig verification
│
└── payments/
    ├── payments.module.ts
    ├── controllers/
    │   ├── payment.controller.ts      # /payments/* endpoints
    │   └── webhook.controller.ts      # /webhooks/* endpoints
    ├── dto/
    │   └── payment.dto.ts             # Request validation with class-validator
    ├── entities/
    │   ├── transaction.entity.ts      # Core payment record
    │   ├── transaction-audit-log.entity.ts  # Immutable status change history
    │   └── webhook-event.entity.ts    # Idempotency store for webhook events
    ├── providers/
    │   ├── payment-provider.interface.ts    # Shared contract for all providers
    │   ├── stripe.provider.ts
    │   ├── paypal.provider.ts
    │   └── paystack.provider.ts
    └── services/
        ├── payment.service.ts               # Orchestrates payment lifecycle
        ├── payment-state-machine.service.ts # Validates status transitions
        └── webhook.service.ts               # Processes incoming webhook events
```

---

## Database Schema

### `transactions`
| Column | Type | Description |
|---|---|---|
| `id` | UUID | Primary key |
| `provider` | enum | `stripe` / `paypal` / `paystack` |
| `status` | enum | Current transaction status |
| `amount` | decimal(18,2) | Payment amount |
| `currency` | varchar | ISO currency code (e.g. `USD`) |
| `email` | varchar | Customer email |
| `idempotency_key` | varchar (unique) | Prevents duplicate payments |
| `provider_reference` | varchar (unique) | Provider's own transaction ID |
| `checkout_url` | varchar | Redirect URL (PayPal / Paystack) |
| `client_secret` | varchar | Stripe client secret for frontend |
| `provider_raw` | jsonb | Full raw response from provider |
| `retry_count` | int | Number of retry attempts |
| `created_at` | timestamp | |
| `updated_at` | timestamp | |

### `transaction_audit_logs`
| Column | Type | Description |
|---|---|---|
| `id` | UUID | Primary key |
| `transaction_id` | UUID (FK) | Parent transaction |
| `from_status` | enum | Previous status (null on creation) |
| `to_status` | enum | New status |
| `actor` | enum | `USER` / `SYSTEM` / `WEBHOOK` |
| `note` | varchar | Human-readable reason |
| `created_at` | timestamp | |

### `webhook_events`
| Column | Type | Description |
|---|---|---|
| `id` | UUID | Primary key |
| `provider_event_id` | varchar (unique) | Provider's event ID for deduplication |
| `provider` | enum | Which provider sent the event |
| `event_type` | varchar | e.g. `payment_intent.succeeded` |
| `status` | enum | `RECEIVED` / `PROCESSED` / `FAILED` / `IGNORED` |
| `payload` | jsonb | Full event payload |
| `processing_attempts` | int | Retry counter |
| `error_message` | varchar | Last error if status is `FAILED` |

---

## Transaction State Machine

```
                    ┌─────────┐
             ───────► PENDING │
             │      └────┬────┘
             │           │ initiatePayment()
             │      ┌────▼──────┐
             │      │ PROCESSING│
             │      └────┬──────┘
             │           │
             │    ┌──────┴───────┐
             │    │              │
             │  ┌─▼──────┐  ┌───▼──┐
             └──┤ FAILED │  │SUCCESS│
    (retry)     └────────┘  └───┬───┘
                                │ refundPayment()
                    ┌───────────▼────────┐
                    │  REFUND_INITIATED  │
                    └───────────┬────────┘
                                │
                          ┌─────▼────┐
                          │ REFUNDED │
                          └──────────┘
```

---

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Create the database

```sql
CREATE DATABASE payment_gateway;
```

### 3. Configure environment

Copy `.env.example` to `.env` and fill in your credentials:

```bash
cp .env.example .env
```

| Variable | Description |
|---|---|
| `DB_HOST` | Postgres host (default: `localhost`) |
| `DB_PORT` | Postgres port (default: `5432`) |
| `DB_USERNAME` | Postgres username |
| `DB_PASSWORD` | Postgres password |
| `DB_NAME` | Database name (default: `payment_gateway`) |
| `STRIPE_SECRET_KEY` | Stripe secret key (`sk_test_...`) |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret (`whsec_...`) |
| `PAYPAL_CLIENT_ID` | PayPal app client ID |
| `PAYPAL_CLIENT_SECRET` | PayPal app client secret |
| `PAYPAL_WEBHOOK_ID` | PayPal webhook ID (from developer dashboard) |
| `PAYPAL_ENV` | `sandbox` or `production` |
| `PAYSTACK_SECRET_KEY` | Paystack secret key (`sk_test_...`) |

### 4. Run the server

```bash
# Development (auto-reload, DB tables auto-created)
npm run start:dev

# Production build
npm run build
npm run start:prod
```

The API will be available at `http://localhost:3000`.

> **Note:** In development (`NODE_ENV=development`) TypeORM uses `synchronize: true` to auto-create tables. Never use this in production — use migrations instead.

---

## API Reference

### Initiate Payment

```
POST /payments/initiate
```

**Headers:**
```
Idempotency-Key: <unique-string>   (optional but strongly recommended)
```

**Request body:**
```json
{
  "amount": 50.00,
  "currency": "USD",
  "email": "user@example.com",
  "provider": "stripe",
  "metadata": {
    "returnUrl": "https://yourapp.com/success",
    "cancelUrl": "https://yourapp.com/cancel"
  }
}
```

`provider` — one of: `stripe` | `paypal` | `paystack`

**Response:**
```json
{
  "id": "uuid",
  "provider": "stripe",
  "status": "PROCESSING",
  "amount": 50.00,
  "currency": "USD",
  "clientSecret": "pi_xxx_secret_xxx",
  "checkoutUrl": null
}
```

> Stripe returns `clientSecret` for frontend confirmation. PayPal and Paystack return `checkoutUrl` to redirect the customer.

---

### Verify Payment

```
POST /payments/verify/:transactionId
```

Polls the provider API and syncs the transaction status.

---

### Refund Payment

```
POST /payments/refund
```

**Request body:**
```json
{
  "transactionId": "uuid",
  "amount": 25.00,
  "reason": "Customer request"
}
```

`amount` is optional — omit for a full refund. Transaction must be in `SUCCESS` status.

---

### Get Transaction

```
GET /payments/:transactionId
```

Returns the transaction with its full audit log history.

**Response:**
```json
{
  "id": "uuid",
  "status": "SUCCESS",
  "amount": 50.00,
  "currency": "USD",
  "auditLogs": [
    { "fromStatus": null, "toStatus": "PENDING", "actor": "USER", "note": "Transaction initiated" },
    { "fromStatus": "PENDING", "toStatus": "PROCESSING", "actor": "SYSTEM", "note": null },
    { "fromStatus": "PROCESSING", "toStatus": "SUCCESS", "actor": "WEBHOOK", "note": "Stripe payment_intent.succeeded" }
  ]
}
```

---

## Webhooks

Configure these URLs in each provider's dashboard:

| Provider | Endpoint | Signature Header |
|---|---|---|
| Stripe | `POST /webhooks/stripe` | `stripe-signature` |
| PayPal | `POST /webhooks/paypal` | `paypal-transmission-sig` |
| Paystack | `POST /webhooks/paystack` | `x-paystack-signature` |

All endpoints verify the request signature before processing. Duplicate events are automatically ignored.

### Handled Events

| Provider | Event | Action |
|---|---|---|
| Stripe | `payment_intent.succeeded` | → `SUCCESS` |
| Stripe | `payment_intent.payment_failed` | → `FAILED` |
| Stripe | `charge.refunded` | → `REFUNDED` |
| PayPal | `PAYMENT.CAPTURE.COMPLETED` | → `SUCCESS` |
| PayPal | `PAYMENT.CAPTURE.DENIED/DECLINED` | → `FAILED` |
| PayPal | `PAYMENT.CAPTURE.REFUNDED` | → `REFUNDED` |
| Paystack | `charge.success` | → `SUCCESS` |
| Paystack | `charge.failed` | → `FAILED` |
| Paystack | `refund.processed` | → `REFUNDED` |

---

## Known Limitations

- **Idempotency cache is in-memory** — works only for a single server instance. Use Redis in a distributed deployment.
- **`synchronize: true` in development** — TypeORM auto-migrates the schema. Switch to explicit migrations before going to production.
- **No rate limiting** — add `@nestjs/throttler` before exposing to the public internet.
- **No Swagger docs** — add `@nestjs/swagger` for interactive API documentation.
