export function AddressCard({
  title,
  address,
}: {
  title: string;
  address: {
    firstName: string | null;
    lastName: string | null;
    company: string | null;
    address1: string | null;
    address2: string | null;
    city: string | null;
    province: string | null;
    postalCode: string | null;
    countryCode: string | null;
  };
}) {
  return (
    <div className="rounded-lg border p-4 text-sm">
      <h2 className="mb-2 font-semibold">{title}</h2>
      <p className="text-muted-foreground">
        {[address.firstName, address.lastName]
          .filter(Boolean)
          .join(" ") || "—"}
        {address.company ? `, ${address.company}` : ""}
        <br />
        {address.address1}
        {address.address2 ? `, ${address.address2}` : ""}
        <br />
        {[address.city, address.province, address.postalCode]
          .filter(Boolean)
          .join(", ")}
        <br />
        {address.countryCode}
      </p>
    </div>
  );
}
