-- Preserve legacy Stripe identifiers while adding Razorpay identifiers.
ALTER TABLE "subscriptions"
    ADD COLUMN "razorpay_customer_id" TEXT,
    ADD COLUMN "razorpay_subscription_id" TEXT;

CREATE UNIQUE INDEX "subscriptions_razorpay_customer_id_key" ON "subscriptions"("razorpay_customer_id");
CREATE UNIQUE INDEX "subscriptions_razorpay_subscription_id_key" ON "subscriptions"("razorpay_subscription_id");

CREATE TABLE "razorpay_webhook_events" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "processed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "razorpay_webhook_events_pkey" PRIMARY KEY ("id")
);
