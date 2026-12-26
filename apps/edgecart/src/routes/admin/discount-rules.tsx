import { CommerceRuleSetPage } from "@/components/admin/commerce-rule-set-page";
import { createFileRoute } from "@tanstack/react-router";

function DiscountRulesPage() {
  return <CommerceRuleSetPage kind="discount" />;
}

export const Route = createFileRoute("/admin/discount-rules")({
  head: () => ({ meta: [{ title: "Discount rules — EdgeCart" }] }),
  component: DiscountRulesPage,
});
