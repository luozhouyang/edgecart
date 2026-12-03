import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  like,
  ne,
  or,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  inChunks,
  CommerceError,
  isUniqueViolation,
  ID_PREFIX,
  newId,
  mergeMetadata,
  expectObject,
  optionalBoolean,
  optionalMetadata,
  optionalString,
  toCustomerAddressDTO,
  toCustomerDTO,
  customer,
  customerAddress,
} from "@edgecart/commerce-core";
import type {
  Metadata,
  ListParams,
  CommerceDatabase,
  CustomerAddressDTO,
  CustomerAddressRow,
  CustomerDTO,
} from "@edgecart/commerce-core";

export interface CustomerListResult {
  customers: CustomerDTO[];
  count: number;
}

/**
 * Resolves the buyer record linked to a Better Auth user inside one store.
 * Used by storefront middleware to derive cart/order ownership from the
 * session instead of trusting client-supplied customer ids.
 */
export async function getCustomerIdByAuthUserForStore(
  db: CommerceDatabase,
  storeId: string,
  authUserId: string
): Promise<string | null> {
  const [row] = await db
    .select({ id: customer.id })
    .from(customer)
    .where(
      and(
        eq(customer.storeId, storeId),
        eq(customer.authUserId, authUserId),
        isNull(customer.deletedAt)
      )
    )
    .limit(1);

  return row?.id ?? null;
}

/**
 * Resolve or create the buyer record for a signed-in Better Auth user.
 *
 * A customer created by an admin before the buyer signed up is linked by
 * email when it has no auth user yet. An existing link to another auth user
 * is never overwritten.
 */
export async function ensureCustomerForAuthUser(
  db: CommerceDatabase,
  storeId: string,
  input: {
    authUserId: string;
    email?: string | null;
    firstName?: string | null;
    lastName?: string | null;
  }
): Promise<CustomerDTO> {
  const existingId = await getCustomerIdByAuthUserForStore(
    db,
    storeId,
    input.authUserId
  );
  if (existingId) {
    return await getCustomerById(db, storeId, existingId);
  }

  const email = normalizeEmail(input.email ?? undefined);
  if (email) {
    const [byEmail] = await db
      .select({ id: customer.id, authUserId: customer.authUserId })
      .from(customer)
      .where(
        and(
          eq(customer.storeId, storeId),
          eq(customer.email, email),
          isNull(customer.deletedAt)
        )
      )
      .limit(1);

    if (byEmail) {
      if (byEmail.authUserId && byEmail.authUserId !== input.authUserId) {
        throw new CommerceError(
          "conflict",
          "This email is linked to another account",
          "customer_email_linked"
        );
      }
      return await updateCustomerForStore(db, storeId, byEmail.id, {
        auth_user_id: input.authUserId,
        has_account: true,
        ...(input.firstName ? { first_name: input.firstName } : {}),
        ...(input.lastName ? { last_name: input.lastName } : {}),
      });
    }
  }

  try {
    return await createCustomerForStore(
      db,
      storeId,
      {
        email,
        has_account: true,
        auth_user_id: input.authUserId,
        ...(input.firstName ? { first_name: input.firstName } : {}),
        ...(input.lastName ? { last_name: input.lastName } : {}),
      },
      input.authUserId
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      // A concurrent request created the same buyer link first.
      const racedId = await getCustomerIdByAuthUserForStore(
        db,
        storeId,
        input.authUserId
      );
      if (racedId) {
        return await getCustomerById(db, storeId, racedId);
      }
    }
    throw error;
  }
}

export async function listCustomersForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { hasAccount?: boolean } = {}
): Promise<CustomerListResult> {
  const conditions: SQL[] = [
    eq(customer.storeId, storeId),
    isNull(customer.deletedAt),
  ];

  if (params.q) {
    const pattern = `%${params.q}%`;
    const filter = or(
      like(customer.email, pattern),
      like(customer.firstName, pattern),
      like(customer.lastName, pattern),
      like(customer.companyName, pattern)
    );
    if (filter) {
      conditions.push(filter);
    }
  }

  if (filters.hasAccount !== undefined) {
    conditions.push(eq(customer.hasAccount, filters.hasAccount));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(customer)
    .where(where);

  const orderColumn =
    params.order?.field === "email"
      ? customer.email
      : params.order?.field === "first_name"
        ? customer.firstName
        : params.order?.field === "last_name"
          ? customer.lastName
          : params.order?.field === "updated_at"
            ? customer.updatedAt
            : customer.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(customer)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const addresses = await loadAddresses(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  return {
    customers: rows.map((row) =>
      toCustomerDTO(row, addresses.get(row.id) ?? [])
    ),
    count: Number(value),
  };
}

export async function getCustomerById(
  db: CommerceDatabase,
  storeId: string,
  customerId: string
): Promise<CustomerDTO> {
  const [row] = await db
    .select()
    .from(customer)
    .where(
      and(
        eq(customer.id, customerId),
        eq(customer.storeId, storeId),
        isNull(customer.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Customer not found");
  }

  return toCustomerDTO(row, await getAddressRows(db, storeId, customerId));
}

export async function createCustomerForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown,
  createdBy?: string
): Promise<CustomerDTO> {
  const input = parseCreateCustomerInput(body, createdBy);
  const email = normalizeEmail(input.email);

  if (email) {
    await assertEmailAvailable(db, storeId, email);
  }

  assertDefaultFlags(input.addresses);

  const customerId = newId(ID_PREFIX.customer);

  try {
    const statements: unknown[] = [
      db.insert(customer).values({
        id: customerId,
        storeId,
        companyName: input.companyName ?? null,
        firstName: input.firstName ?? null,
        lastName: input.lastName ?? null,
        email,
        phone: input.phone ?? null,
        hasAccount: input.hasAccount,
        createdBy: input.createdBy ?? null,
        authUserId: input.authUserId ?? null,
        metadata: input.metadata ?? null,
      }),
    ];

    for (const address of input.addresses) {
      statements.push(
        db.insert(customerAddress).values({
          id: newId(ID_PREFIX.customerAddress),
          storeId,
          customerId,
          addressName: address.addressName ?? null,
          isDefaultShipping: address.isDefaultShipping ?? false,
          isDefaultBilling: address.isDefaultBilling ?? false,
          company: address.company ?? null,
          firstName: address.firstName ?? null,
          lastName: address.lastName ?? null,
          address1: address.address1 ?? null,
          address2: address.address2 ?? null,
          city: address.city ?? null,
          countryCode: address.countryCode ?? null,
          province: address.province ?? null,
          postalCode: address.postalCode ?? null,
          phone: address.phone ?? null,
          metadata: address.metadata ?? null,
        })
      );
    }

    await db.batch(statements as never);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A customer with this email or auth user already exists"
      );
    }
    throw error;
  }

  return await getCustomerById(db, storeId, customerId);
}

export async function updateCustomerForStore(
  db: CommerceDatabase,
  storeId: string,
  customerId: string,
  body: unknown
): Promise<CustomerDTO> {
  const current = await getCustomerById(db, storeId, customerId);
  const input = parseUpdateCustomerInput(body);
  const set: Record<string, unknown> = {};

  if (input.email !== undefined) {
    const email = normalizeEmail(input.email);
    if (email && email !== current.email) {
      await assertEmailAvailable(db, storeId, email, customerId);
    }
    set.email = email;
  }
  if (input.companyName !== undefined)
    set.companyName = input.companyName;
  if (input.firstName !== undefined) set.firstName = input.firstName;
  if (input.lastName !== undefined) set.lastName = input.lastName;
  if (input.phone !== undefined) set.phone = input.phone;
  if (input.hasAccount !== undefined) set.hasAccount = input.hasAccount;
  if (input.authUserId !== undefined) set.authUserId = input.authUserId;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  if (Object.keys(set).length > 0) {
    try {
      await db
        .update(customer)
        .set(set as never)
        .where(
          and(eq(customer.id, customerId), eq(customer.storeId, storeId))
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CommerceError(
          "duplicate_error",
          "A customer with this email or auth user already exists"
        );
      }
      throw error;
    }
  }

  return await getCustomerById(db, storeId, customerId);
}

export async function deleteCustomerForStore(
  db: CommerceDatabase,
  storeId: string,
  customerId: string
): Promise<string> {
  await getCustomerById(db, storeId, customerId);
  const now = new Date();

  await db.batch([
    db
      .update(customerAddress)
      .set({ deletedAt: now })
      .where(
        and(
          eq(customerAddress.customerId, customerId),
          isNull(customerAddress.deletedAt)
        )
      ),
    db
      .update(customer)
      .set({ deletedAt: now })
      .where(and(eq(customer.id, customerId), eq(customer.storeId, storeId))),
  ] as never);

  return customerId;
}

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

export async function createCustomerAddress(
  db: CommerceDatabase,
  storeId: string,
  customerId: string,
  body: unknown
): Promise<CustomerAddressDTO> {
  await getCustomerById(db, storeId, customerId);
  const input = parseAddressInput(body, true);

  const addressId = newId(ID_PREFIX.customerAddress);
  const statements: unknown[] = [];

  if (input.isDefaultShipping) {
    statements.push(
      db
        .update(customerAddress)
        .set({ isDefaultShipping: false })
        .where(
          and(
            eq(customerAddress.customerId, customerId),
            eq(customerAddress.isDefaultShipping, true),
            isNull(customerAddress.deletedAt)
          )
        )
    );
  }
  if (input.isDefaultBilling) {
    statements.push(
      db
        .update(customerAddress)
        .set({ isDefaultBilling: false })
        .where(
          and(
            eq(customerAddress.customerId, customerId),
            eq(customerAddress.isDefaultBilling, true),
            isNull(customerAddress.deletedAt)
          )
        )
    );
  }

  statements.push(
    db.insert(customerAddress).values({
      id: addressId,
      storeId,
      customerId,
      ...(input as object),
    } as never)
  );

  await db.batch(statements as never);

  return await getCustomerAddressById(
    db,
    storeId,
    customerId,
    addressId
  );
}

export async function updateCustomerAddress(
  db: CommerceDatabase,
  storeId: string,
  customerId: string,
  addressId: string,
  body: unknown
): Promise<CustomerAddressDTO> {
  await getCustomerAddressById(db, storeId, customerId, addressId);
  const input = parseAddressInput(body, false);

  const statements: unknown[] = [];

  if (input.isDefaultShipping === true) {
    statements.push(
      db
        .update(customerAddress)
        .set({ isDefaultShipping: false })
        .where(
          and(
            eq(customerAddress.customerId, customerId),
            eq(customerAddress.isDefaultShipping, true),
            ne(customerAddress.id, addressId),
            isNull(customerAddress.deletedAt)
          )
        )
    );
  }
  if (input.isDefaultBilling === true) {
    statements.push(
      db
        .update(customerAddress)
        .set({ isDefaultBilling: false })
        .where(
          and(
            eq(customerAddress.customerId, customerId),
            eq(customerAddress.isDefaultBilling, true),
            ne(customerAddress.id, addressId),
            isNull(customerAddress.deletedAt)
          )
        )
    );
  }

  if (Object.keys(input).length > 0) {
    statements.push(
      db
        .update(customerAddress)
        .set(input as never)
        .where(
          and(
            eq(customerAddress.id, addressId),
            eq(customerAddress.storeId, storeId),
            eq(customerAddress.customerId, customerId)
          )
        )
    );
  }

  if (statements.length > 0) {
    await db.batch(statements as never);
  }

  return await getCustomerAddressById(db, storeId, customerId, addressId);
}

export async function deleteCustomerAddress(
  db: CommerceDatabase,
  storeId: string,
  customerId: string,
  addressId: string
): Promise<string> {
  await getCustomerAddressById(db, storeId, customerId, addressId);

  await db
    .update(customerAddress)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(customerAddress.id, addressId),
        eq(customerAddress.storeId, storeId),
        eq(customerAddress.customerId, customerId)
      )
    );

  return addressId;
}

export async function getCustomerAddressById(
  db: CommerceDatabase,
  storeId: string,
  customerId: string,
  addressId: string
): Promise<CustomerAddressDTO> {
  const [row] = await db
    .select()
    .from(customerAddress)
    .where(
      and(
        eq(customerAddress.id, addressId),
        eq(customerAddress.storeId, storeId),
        eq(customerAddress.customerId, customerId),
        isNull(customerAddress.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Customer address not found");
  }

  return toCustomerAddressDTO(row);
}

async function getAddressRows(
  db: CommerceDatabase,
  storeId: string,
  customerId: string
): Promise<CustomerAddressRow[]> {
  return await db
    .select()
    .from(customerAddress)
    .where(
      and(
        eq(customerAddress.storeId, storeId),
        eq(customerAddress.customerId, customerId),
        isNull(customerAddress.deletedAt)
      )
    )
    .orderBy(asc(customerAddress.createdAt));
}

async function loadAddresses(
  db: CommerceDatabase,
  storeId: string,
  customerIds: string[]
): Promise<Map<string, CustomerAddressRow[]>> {
  const result = new Map<string, CustomerAddressRow[]>();
  if (customerIds.length === 0) {
    return result;
  }

  const rows = await inChunks(customerIds, (part) =>
    db
      .select()
      .from(customerAddress)
      .where(
        and(
          eq(customerAddress.storeId, storeId),
          inArray(customerAddress.customerId, part),
          isNull(customerAddress.deletedAt)
        )
      )
      .orderBy(asc(customerAddress.createdAt))
  );

  for (const row of rows) {
    const list = result.get(row.customerId) ?? [];
    list.push(row);
    result.set(row.customerId, list);
  }

  return result;
}

async function assertEmailAvailable(
  db: CommerceDatabase,
  storeId: string,
  email: string,
  excludeCustomerId?: string
): Promise<void> {
  const conditions: SQL[] = [
    eq(customer.storeId, storeId),
    eq(customer.email, email),
    isNull(customer.deletedAt),
  ];
  if (excludeCustomerId) {
    conditions.push(ne(customer.id, excludeCustomerId));
  }

  const [existing] = await db
    .select({ id: customer.id })
    .from(customer)
    .where(and(...conditions))
    .limit(1);

  if (existing) {
    throw new CommerceError(
      "duplicate_error",
      `A customer with email "${email}" already exists`
    );
  }
}

// ---------------------------------------------------------------------------
// parsers
// ---------------------------------------------------------------------------

interface ParsedAddress {
  addressName?: string | null;
  isDefaultShipping?: boolean;
  isDefaultBilling?: boolean;
  company?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  countryCode?: string | null;
  province?: string | null;
  postalCode?: string | null;
  phone?: string | null;
  metadata?: Metadata;
}

interface CreateCustomerInput {
  companyName?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  hasAccount: boolean;
  createdBy?: string;
  authUserId?: string;
  metadata?: Metadata;
  addresses: ParsedAddress[];
}

interface UpdateCustomerInput {
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  hasAccount?: boolean;
  authUserId?: string | null;
  metadata?: Metadata;
}

function parseCreateCustomerInput(
  input: unknown,
  createdBy?: string
): CreateCustomerInput {
  const body = expectObject(input);
  const email = optionalString(body, "email", { maxLength: 320 });
  const metadata = optionalMetadata(body);
  const hasAccount = optionalBoolean(body, "has_account") ?? false;

  return {
    ...(optionalString(body, "company_name", { maxLength: 200 }) !== undefined
      ? {
          companyName: optionalString(body, "company_name", { maxLength: 200 }),
        }
      : {}),
    ...(optionalString(body, "first_name", { maxLength: 100 }) !== undefined
      ? { firstName: optionalString(body, "first_name", { maxLength: 100 }) }
      : {}),
    ...(optionalString(body, "last_name", { maxLength: 100 }) !== undefined
      ? { lastName: optionalString(body, "last_name", { maxLength: 100 }) }
      : {}),
    ...(email !== undefined ? { email } : {}),
    ...(optionalString(body, "phone", { maxLength: 32 }) !== undefined
      ? { phone: optionalString(body, "phone", { maxLength: 32 }) }
      : {}),
    hasAccount,
    ...(optionalString(body, "created_by", { maxLength: 64 }) !== undefined
      ? { createdBy: optionalString(body, "created_by", { maxLength: 64 }) }
      : createdBy !== undefined
        ? { createdBy }
        : {}),
    ...(optionalString(body, "auth_user_id", { maxLength: 64 }) !== undefined
      ? {
          authUserId: optionalString(body, "auth_user_id", { maxLength: 64 }),
        }
      : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    addresses: parseAddresses(body.addresses),
  };
}

function parseUpdateCustomerInput(input: unknown): UpdateCustomerInput {
  const body = expectObject(input);
  const result: UpdateCustomerInput = {};

  assignNullable(result, "companyName", body, "company_name", 200);
  assignNullable(result, "firstName", body, "first_name", 100);
  assignNullable(result, "lastName", body, "last_name", 100);
  assignNullable(result, "email", body, "email", 320);
  assignNullable(result, "phone", body, "phone", 32);
  assignNullable(result, "authUserId", body, "auth_user_id", 64);

  if (body.has_account !== undefined) {
    result.hasAccount = optionalBoolean(body, "has_account");
  }

  if (body.metadata !== undefined) {
    const metadata = optionalMetadata(body);
    if (metadata !== undefined) result.metadata = metadata;
  }

  return result;
}

function parseAddresses(value: unknown): ParsedAddress[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new CommerceError("invalid_data", "addresses must be an array");
  }
  return value.map((item) => parseAddressInput(item, true));
}

function parseAddressInput(value: unknown, create: boolean): ParsedAddress {
  const body = expectObject(value, "address");
  const result: ParsedAddress = {};

  if (create || body.is_default_shipping !== undefined) {
    result.isDefaultShipping =
      optionalBoolean(body, "is_default_shipping") ?? false;
  }
  if (create || body.is_default_billing !== undefined) {
    result.isDefaultBilling =
      optionalBoolean(body, "is_default_billing") ?? false;
  }

  const nullable = (
    key: keyof ParsedAddress,
    field: string,
    maxLength?: number
  ) => {
    if (!create && body[field] === undefined) {
      return;
    }
    if (body[field] === null || body[field] === "") {
      (result as Record<string, unknown>)[key] = null;
      return;
    }
    const parsed = optionalString(body, field, { maxLength });
    if (parsed !== undefined) {
      (result as Record<string, unknown>)[key] = parsed;
    }
  };

  nullable("addressName", "address_name", 200);
  nullable("company", "company", 200);
  nullable("firstName", "first_name", 100);
  nullable("lastName", "last_name", 100);
  nullable("address1", "address_1", 500);
  nullable("address2", "address_2", 500);
  nullable("city", "city", 100);
  nullable("countryCode", "country_code", 2);
  nullable("province", "province", 100);
  nullable("postalCode", "postal_code", 32);
  nullable("phone", "phone", 32);

  if (typeof result.countryCode === "string") {
    result.countryCode = result.countryCode.toUpperCase();
  }

  if (body.metadata !== undefined) {
    const metadata = optionalMetadata(body);
    if (metadata !== undefined) result.metadata = metadata;
  }

  return result;
}

function assertDefaultFlags(addresses: ParsedAddress[]): void {
  if (addresses.filter((address) => address.isDefaultShipping).length > 1) {
    throw new CommerceError(
      "invalid_data",
      "At most one address can be the default shipping address"
    );
  }
  if (addresses.filter((address) => address.isDefaultBilling).length > 1) {
    throw new CommerceError(
      "invalid_data",
      "At most one address can be the default billing address"
    );
  }
}

function normalizeEmail(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const email = value.trim().toLowerCase();
  if (!email) {
    return null;
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new CommerceError("invalid_data", "email must be a valid address");
  }
  return email;
}

function assignNullable(
  target: object,
  key: string,
  body: Record<string, unknown>,
  field: string,
  maxLength?: number
): void {
  if (body[field] === undefined) {
    return;
  }
  const store = target as Record<string, unknown>;
  if (body[field] === null || body[field] === "") {
    store[key] = null;
    return;
  }
  store[key] = optionalString(body, field, { maxLength }) ?? null;
}
