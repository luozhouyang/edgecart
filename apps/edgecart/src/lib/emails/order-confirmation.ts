import type { GiftCardDTO, OrderDTO } from "@edgecart/contract";
import { currencyDecimalDigits } from "@edgecart/commerce/currency";

export interface OrderConfirmationEmailInput {
  storeName: string;
  /** Human-facing order number (`display_id`). */
  orderNumber: string;
  /** Public order page, optionally with a guest token fragment. */
  orderUrl: string | null;
  order: OrderDTO;
  /**
   * Cards issued for gift-card products on this order. Codes are never put in
   * email; the order page reveals them to the buyer behind the guest token.
   */
  giftCards?: GiftCardDTO[];
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Formats integer minor units for display. The exponent comes from the shared
 * commerce table, so JPY (0 digits) and KWD (3 digits) render correctly.
 */
function formatAmount(minor: number, currencyCode: string): string {
  const digits = currencyDecimalDigits(currencyCode);
  const major = minor / 10 ** digits;
  let value: string;
  try {
    value = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(major);
  } catch {
    value = major.toFixed(digits);
  }
  return `${value} ${currencyCode.toUpperCase()}`;
}

function paymentLabel(order: OrderDTO): string {
  switch (order.paymentStatus) {
    case "captured":
      return "Payment received";
    case "partially_captured":
      return "Partially paid — the remainder is charged when the rest ships";
    case "authorized":
      return "Payment authorized — you are charged when your order ships";
    case "partially_authorized":
      return "Payment partially authorized";
    case "refunded":
      return "Refunded";
    case "partially_refunded":
      return "Partially refunded";
    case "canceled":
      return "Payment canceled";
    case "requires_action":
      return "Payment requires action";
    default:
      return "Awaiting payment";
  }
}

function formatAddress(order: OrderDTO): string[] {
  const address = order.shippingAddress;
  if (!address) {
    return [];
  }
  const name = [address.firstName, address.lastName]
    .filter((part): part is string => Boolean(part))
    .join(" ");
  const lines = [
    name,
    address.company ?? "",
    address.address1 ?? "",
    address.address2 ?? "",
    [address.postalCode, address.city].filter(Boolean).join(" "),
    [address.province, address.countryCode].filter(Boolean).join(", "),
  ];
  return lines.map((line) => line.trim()).filter((line) => line.length > 0);
}

/**
 * Renders the order confirmation in both HTML and plain text. All
 * user-controlled values are escaped for HTML; the text version is built from
 * the raw values.
 */
export function renderOrderConfirmationEmail(
  input: OrderConfirmationEmailInput
): RenderedEmail {
  const { order, storeName } = input;
  const currency = order.currencyCode;
  const subject = `Order #${input.orderNumber} confirmed — ${storeName}`;

  const items = order.items.map((item) => ({
    title: item.title,
    variant: item.variantTitle,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    total: item.total,
  }));

  const totals: { label: string; amount: number; strong?: boolean }[] = [
    { label: "Subtotal", amount: order.itemSubtotal },
  ];
  if (order.discountTotal > 0) {
    totals.push({ label: "Discount", amount: -order.discountTotal });
  }
  if (order.shippingTotal > 0) {
    totals.push({ label: "Shipping", amount: order.shippingTotal });
  }
  if (order.taxTotal > 0) {
    totals.push({ label: "Tax", amount: order.taxTotal });
  }
  totals.push({ label: "Total", amount: order.total, strong: true });

  const addressLines = formatAddress(order);

  const itemRowsHtml = items
    .map(
      (item) => `
        <tr>
          <td style="padding:8px 0;border-bottom:1px solid #e5e7eb;">
            <div style="font-weight:600;">${escapeHtml(item.title)}</div>
            ${
              item.variant
                ? `<div style="color:#6b7280;font-size:13px;">${escapeHtml(item.variant)}</div>`
                : ""
            }
            <div style="color:#6b7280;font-size:13px;">${item.quantity} × ${escapeHtml(formatAmount(item.unitPrice, currency))}</div>
          </td>
          <td style="padding:8px 0;border-bottom:1px solid #e5e7eb;text-align:right;white-space:nowrap;">
            ${escapeHtml(formatAmount(item.total, currency))}
          </td>
        </tr>`
    )
    .join("");

  const totalsRowsHtml = totals
    .map(
      (row) => `
        <tr>
          <td style="padding:4px 0;${row.strong ? "font-weight:700;" : "color:#4b5563;"}">${escapeHtml(row.label)}</td>
          <td style="padding:4px 0;text-align:right;${row.strong ? "font-weight:700;" : ""}">${escapeHtml(formatAmount(row.amount, currency))}</td>
        </tr>`
    )
    .join("");

  const addressHtml =
    addressLines.length > 0
      ? `<h2 style="font-size:15px;margin:24px 0 8px;">Shipping address</h2>
         <p style="margin:0;color:#4b5563;font-size:14px;line-height:1.5;">
           ${addressLines.map((line) => escapeHtml(line)).join("<br />")}
         </p>`
      : "";

  // Disabled cards (refunded/canceled units) stay out of the confirmation
  // email; the order page already shows their labelled state.
  const giftCards = (input.giftCards ?? []).filter(
    (card) => card.status === "active"
  );
  const giftCardNoteHtml = input.orderUrl
    ? `<p style="margin:8px 0 0;color:#6b7280;font-size:13px;line-height:1.5;">
           View your order to see the full card codes.
         </p>`
    : "";
  const giftCardHtml =
    giftCards.length > 0
      ? `<h2 style="font-size:15px;margin:24px 0 8px;">Gift cards</h2>
         <ul style="margin:0;padding-left:18px;color:#4b5563;font-size:14px;line-height:1.6;">
           ${giftCards
             .map(
               (card) =>
                 `<li>${escapeHtml(formatAmount(card.initialAmount, card.currencyCode))} — ending in ${escapeHtml(card.codeLast4)}</li>`
             )
             .join("")}
         </ul>
         ${giftCardNoteHtml}`
      : "";

  const linkHtml = input.orderUrl
    ? `<p style="margin:24px 0;">
         <a href="${escapeHtml(input.orderUrl)}" style="display:inline-block;padding:10px 18px;background:#111827;color:#ffffff;text-decoration:none;border-radius:8px;font-size:14px;">View your order</a>
       </p>`
    : "";

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
    <div style="max-width:560px;margin:0 auto;padding:32px 20px;">
      <div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;padding:24px;">
        <p style="margin:0 0 4px;color:#6b7280;font-size:13px;">${escapeHtml(storeName)}</p>
        <h1 style="margin:0 0 8px;font-size:20px;">Order #${escapeHtml(input.orderNumber)} confirmed</h1>
        <p style="margin:0 0 16px;color:#4b5563;font-size:14px;line-height:1.5;">
          Thank you for your order. ${escapeHtml(paymentLabel(order))}.
        </p>
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <tbody>${itemRowsHtml}</tbody>
        </table>
        <table style="width:100%;border-collapse:collapse;font-size:14px;margin-top:12px;">
          <tbody>${totalsRowsHtml}</tbody>
        </table>
        ${addressHtml}
        ${giftCardHtml}
        ${linkHtml}
        <p style="margin:24px 0 0;color:#6b7280;font-size:12px;line-height:1.5;">
          You received this email because an order was placed with this address at ${escapeHtml(storeName)}.
          If this was not you, contact the store.
        </p>
      </div>
    </div>
  </body>
</html>`;

  const textLines = [
    `${storeName}`,
    `Order #${input.orderNumber} confirmed`,
    "",
    `Thank you for your order. ${paymentLabel(order)}.`,
    "",
    "Items:",
    ...items.map(
      (item) =>
        `- ${item.title}${item.variant ? ` (${item.variant})` : ""}: ${item.quantity} x ${formatAmount(item.unitPrice, currency)} = ${formatAmount(item.total, currency)}`
    ),
    "",
    ...totals.map((row) => `${row.label}: ${formatAmount(row.amount, currency)}`),
  ];

  if (addressLines.length > 0) {
    textLines.push("", "Shipping address:", ...addressLines);
  }
  if (giftCards.length > 0) {
    textLines.push(
      "",
      "Gift cards:",
      ...giftCards.map(
        (card) =>
          `- ${formatAmount(card.initialAmount, card.currencyCode)} ending in ${card.codeLast4}`
      ),
      ...(input.orderUrl
        ? ["View your order to see the full card codes."]
        : [])
    );
  }
  if (input.orderUrl) {
    textLines.push("", "View your order:", input.orderUrl);
  }
  textLines.push(
    "",
    `You received this email because an order was placed with this address at ${storeName}.`
  );

  return { subject, html, text: textLines.join("\n") };
}
