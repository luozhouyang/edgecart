import { CommerceRuleSetPage } from "@/components/admin/commerce-rule-set-page";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/checkout-rules")({
  head: () => ({ meta: [{ title: "Checkout rules — EdgeCart" }] }),
  component: CheckoutRulesRoute,
});

function CheckoutRulesRoute() {
  return <CommerceRuleSetPage kind="checkout" showSettingsBackLink />;
}
