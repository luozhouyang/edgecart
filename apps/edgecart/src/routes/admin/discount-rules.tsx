import { CommerceRuleSetPage } from "@/components/admin/commerce-rule-set-page";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/discount-rules")({
  head: () => ({ meta: [{ title: "Discount rules — EdgeCart" }] }),
  component: DiscountRulesRoute,
});

function DiscountRulesRoute() {
  return <CommerceRuleSetPage kind="discount" />;
}
