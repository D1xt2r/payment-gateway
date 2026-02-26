# Payment Gateway

A multi-provider payment gateway built with NestJS supporting **Stripe**, **PayPal**, and **Paystack**.

## Features

- Initiate, verify, and refund payments across three providers
- Transaction state machine with full audit trail
- Webhook signature verification for all providers
- Idempotency support for payment initiation and webhook processing
- PostgreSQL persistence via TypeORM

## Prerequisites

- Node.js 18+
- PostgreSQL 14+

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
| `PAYPAL_WEBHOOK_ID` | PayPal webhook ID (from dashboard) |
| `PAYPAL_ENV` | `sandbox` or `production` |
| `PAYSTACK_SECRET_KEY` | Paystack secret key (`sk_test_...`) |

### 4. Run the server

```bash
# Development (auto-reload, DB tables auto-created)
npm run start:dev

# Production
npm run build
npm run start:prod
```

The API will be available at `http://localhost:3000`.

> **Note:** In development (`NODE_ENV=development`) TypeORM will automatically create/update database tables via `synchronize: true`. In production, use migrations.

## API Reference

### Initiate Payment

```
POST /payments/initiate
```

**Headers:** `Idempotency-Key: <unique-key>` (optional but recommended)

**Body:**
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

`provider` must be one of: `stripe`, `paypal`, `paystack`

**Response:** Transaction object with `checkoutUrl` (PayPal/Paystack) or `clientSecret` (Stripe).

---

### Verify Payment

```
POST /payments/verify/:transactionId
```

Polls the provider API and updates the transaction status.

---

### Refund Payment

```
POST /payments/refund
```

**Body:**
```json
{
  "transactionId": "uuid",
  "amount": 25.00,
  "reason": "Customer request"
}
```

`amount` is optional (omit for full refund). Only transactions with status `SUCCESS` can be refunded.

---

### Get Transaction

```
GET /payments/:transactionId
```

Returns the transaction with full audit log history.

---

### Webhooks

| Provider | Endpoint |
|---|---|
| Stripe | `POST /webhooks/stripe` |
| PayPal | `POST /webhooks/paypal` |
| Paystack | `POST /webhooks/paystack` |

Configure these URLs in each provider's dashboard. All webhook endpoints verify the request signature before processing.

## Transaction Status Flow

```
PENDING → PROCESSING → SUCCESS → REFUND_INITIATED → REFUNDED
                     ↘ FAILED → PENDING (retry)
```

## Architecture

```
src/
├── common/
│   ├── interceptors/   # Idempotency key caching
│   └── middleware/     # Raw body capture for webhook signatures
└── payments/
    ├── controllers/    # HTTP endpoints
    ├── dto/            # Request validation
    ├── entities/       # TypeORM entities (Transaction, AuditLog, WebhookEvent)
    ├── providers/      # Stripe, PayPal, Paystack integrations
    └── services/       # Business logic, state machine, webhook processing
```

## Known Limitations

- Idempotency cache is in-memory — not suitable for multiple server instances (use Redis in production)
- Database uses `synchronize: true` in development — switch to migrations for production
