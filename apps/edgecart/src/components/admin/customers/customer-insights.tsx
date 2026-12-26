import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatMoney } from "@/lib/storefront/money";
import type {
  CustomerGroupDTO,
  CustomerSegmentDTO,
  GiftCardDTO,
  OrderDTO,
} from "@edgecart/contract";
import { Link } from "@tanstack/react-router";
import useSWR from "swr";

export function CustomerInsights({ customerId }: { customerId: string }) {
  const { api, storeId } = useAdminApi();
  const orders = useSWR<{ orders: OrderDTO[]; count: number }>(
    api && storeId
      ? ["admin-customer-orders", storeId, customerId]
      : null,
    () => api!.orders.list({ customerId, limit: 5 }),
    { revalidateOnFocus: false, revalidateOnMount: true, dedupingInterval: 0 }
  );
  const groups = useSWR<CustomerGroupDTO[]>(
    api && storeId
      ? ["admin-customer-groups-for-customer", storeId, customerId]
      : null,
    () => api!.customers.groups(customerId),
    { revalidateOnFocus: false, revalidateOnMount: true, dedupingInterval: 0 }
  );
  const segments = useSWR<CustomerSegmentDTO[]>(
    api && storeId
      ? ["admin-customer-segments", storeId, customerId]
      : null,
    () => api!.customers.segments(customerId),
    { revalidateOnFocus: false, revalidateOnMount: true, dedupingInterval: 0 }
  );
  const giftCards = useSWR<{ giftCards: GiftCardDTO[]; count: number }>(
    api && storeId
      ? ["admin-customer-gift-cards", storeId, customerId]
      : null,
    () => api!.giftCards.list({ customerId, limit: 5 }),
    { revalidateOnFocus: false, revalidateOnMount: true, dedupingInterval: 0 }
  );

  const orderRows = orders.data?.orders ?? [];
  const groupRows = groups.data ?? [];
  const segmentRows = segments.data ?? [];
  const cardRows = giftCards.data?.giftCards ?? [];

  return (
    <div className="space-y-3">
      <Card size="sm" className="gap-2 p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Groups</h3>
          <Link
            to="/admin/customers/groups"
            className="text-xs underline underline-offset-4"
          >
            Manage
          </Link>
        </div>
        {groups.error ? (
          <p role="alert" className="text-xs text-destructive">
            {adminErrorMessage(groups.error)}
          </p>
        ) : groups.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : groupRows.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            This customer is not in any static customer group.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {groupRows.map((group) => (
              <Badge key={group.id} variant="outline">
                {group.name}
              </Badge>
            ))}
          </div>
        )}
      </Card>

      <Card size="sm" className="gap-2 p-3">
        <h3 className="text-sm font-medium">Segments</h3>
        {segments.error ? (
          <p role="alert" className="text-xs text-destructive">
            {adminErrorMessage(segments.error)}
          </p>
        ) : segments.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : segmentRows.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            This customer does not match any dynamic segment.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {segmentRows.map((segment) => (
              <Badge key={segment.id} variant="outline">
                {segment.name}
              </Badge>
            ))}
          </div>
        )}
      </Card>

      <Card size="sm" className="gap-2 p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Recent orders</h3>
          {orders.data ? (
            <span className="text-xs text-muted-foreground">
              {orders.data.count} total
            </span>
          ) : null}
        </div>
        {orders.error ? (
          <p role="alert" className="text-xs text-destructive">
            {adminErrorMessage(orders.error)}
          </p>
        ) : orders.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : orderRows.length === 0 ? (
          <p className="text-xs text-muted-foreground">No orders yet.</p>
        ) : (
          <ul className="divide-y rounded-md border text-xs">
            {orderRows.map((order) => (
              <li key={order.id}>
                <Link
                  to="/admin/orders/$id"
                  params={{ id: order.id }}
                  className="flex items-center justify-between gap-2 px-2.5 py-2 hover:bg-muted/40"
                >
                  <span>
                    <span className="block font-medium">
                      #{order.displayId}
                    </span>
                    <span className="text-muted-foreground">
                      {order.status} · {order.paymentStatus}
                    </span>
                  </span>
                  <span className="font-medium">
                    {formatMoney(order.total, order.currencyCode)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card size="sm" className="gap-2 p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Gift cards</h3>
          <Link
            to="/admin/gift-cards"
            className="text-xs underline underline-offset-4"
          >
            Manage
          </Link>
        </div>
        {giftCards.error ? (
          <p role="alert" className="text-xs text-destructive">
            {adminErrorMessage(giftCards.error)}
          </p>
        ) : giftCards.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : cardRows.length === 0 ? (
          <p className="text-xs text-muted-foreground">No gift cards.</p>
        ) : (
          <ul className="divide-y rounded-md border text-xs">
            {cardRows.map((card) => (
              <li
                key={card.id}
                className="flex items-center justify-between gap-2 px-2.5 py-2"
              >
                <span className="font-medium">
                  •••• {card.codeLast4}
                </span>
                <span className="text-muted-foreground">
                  {card.status} · {formatMoney(card.balance, card.currencyCode)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
