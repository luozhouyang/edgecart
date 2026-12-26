import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { formatMoney } from "@/lib/storefront/money";
import type { CartLineItemDTO } from "@edgecart/contract";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

export function DraftLineRow({
  item,
  currencyCode,
  busy,
  onQuantity,
  onRemove,
}: {
  item: CartLineItemDTO;
  currencyCode: string;
  busy: boolean;
  onQuantity: (quantity: number) => Promise<unknown>;
  onRemove: () => Promise<unknown>;
}) {
  const [quantity, setQuantity] = useState(String(item.quantity));

  useEffect(() => {
    setQuantity(String(item.quantity));
  }, [item.quantity]);

  const parsed = Number(quantity);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 10_000;

  return (
    <TableRow>
      <TableCell className="px-4 py-2.5">
        <span className="block">{item.title}</span>
        {item.variantTitle && (
          <span className="text-xs text-muted-foreground">
            {item.variantTitle}
          </span>
        )}
      </TableCell>
      <TableCell className="px-4 py-2.5 text-right">
        {formatMoney(item.unitPrice, currencyCode)}
      </TableCell>
      <TableCell className="px-4 py-2.5 text-right">
        <div className="flex items-center justify-end gap-1.5">
          <Input
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            inputMode="numeric"
            disabled={busy}
            className="w-16 text-right text-sm"
          />
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void onQuantity(parsed)}
            disabled={busy || !valid || parsed === item.quantity}
          >
            Update
          </Button>
        </div>
      </TableCell>
      <TableCell className="px-4 py-2.5 text-right">
        {formatMoney(item.total, currencyCode)}
      </TableCell>
      <TableCell className="px-4 py-2.5 text-right">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => void onRemove()}
          disabled={busy}
          aria-label={`Remove ${item.title}`}
          className="text-muted-foreground hover:text-destructive"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </TableCell>
    </TableRow>
  );
}
