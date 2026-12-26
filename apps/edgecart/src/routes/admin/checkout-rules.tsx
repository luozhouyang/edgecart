import { CommerceRuleSetPage } from "@/components/admin/commerce-rule-set-page";
import { createFileRoute } from "@tanstack/react-router";

function CheckoutRulesPage() {
  return <CommerceRuleSetPage kind="checkout" showSettingsBackLink />;
}

export const Route = createFileRoute("/admin/checkout-rules")({
  head: () => ({ meta: [{ title: "Checkout rules — EdgeCart" }] }),
  component: CheckoutRulesPage,
});
