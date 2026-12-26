import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/storefront/money";
import {
  Elements,
  PaymentElement,
  useElements,
  useStripe,
} from "@stripe/react-stripe-js";
import type { Stripe } from "@stripe/stripe-js";
import { useState } from "react";

export interface ConfirmResult {
  /** PaymentIntent status after confirmation, or "redirecting". */
  status: string;
}

/**
 * Payment Element wrapper. Confirmation runs with `redirect: "if_required"`:
 * card payments stay on the page (manual capture lands on
 * `requires_capture`), while redirect-based methods send the browser to the
 * provider and back to `returnUrl` with the intent id appended.
 */
export function StripePaymentForm({
  stripePromise,
  clientSecret,
  amount,
  currencyCode,
  locale,
  returnUrl,
  onConfirmed,
}: {
  stripePromise: Promise<Stripe | null>;
  clientSecret: string;
  amount: number;
  currencyCode: string;
  locale?: string;
  returnUrl: string;
  onConfirmed: (result: ConfirmResult) => void;
}) {
  return (
    <Elements
      stripe={stripePromise}
      options={{
        clientSecret,
        appearance: { theme: "stripe", labels: "floating" },
      }}
    >
      <PaymentFormInner
        amount={amount}
        currencyCode={currencyCode}
        locale={locale}
        returnUrl={returnUrl}
        onConfirmed={onConfirmed}
      />
    </Elements>
  );
}

function PaymentFormInner({
  amount,
  currencyCode,
  locale,
  returnUrl,
  onConfirmed,
}: {
  amount: number;
  currencyCode: string;
  locale?: string;
  returnUrl: string;
  onConfirmed: (result: ConfirmResult) => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!stripe || !elements || submitting) {
      return;
    }

    setSubmitting(true);
    setError("");

    const result = await stripe.confirmPayment({
      elements,
      confirmParams: { return_url: returnUrl },
      redirect: "if_required",
    });

    if (result.error) {
      setError(
        result.error.message ??
          "The payment could not be confirmed. Please check your details."
      );
      setSubmitting(false);
      return;
    }

    onConfirmed({
      status: result.paymentIntent?.status ?? "processing",
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <PaymentElement />

      {error && (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <Button
        type="submit"
        size="lg"
        disabled={!stripe || !elements || submitting}
        className="h-10 w-full"
      >
        {submitting
          ? "Confirming payment..."
          : `Pay ${formatMoney(amount, currencyCode, locale)}`}
      </Button>

      <p className="text-center text-xs text-muted-foreground">
        Payments are processed securely by Stripe. Your card is authorized now
        and charged when the order ships.
      </p>
    </form>
  );
}
