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
import type { BatchItem } from "drizzle-orm/batch";
import {
  inChunks,
  CommerceError,
  isUniqueViolation,
  ID_PREFIX,
  newId,
  mergeMetadata,
  toCustomerAddressDTO,
  toCustomerDTO,
  customer,
  customerAddress,
  outboxEvent,
} from "@edgecart/commerce-core";
import {
  abortIfPreviousUpdateMissed,
  assertUpdatedAtFresh,
  nextUpdatedAt,
  rethrowUpdateCasError,
} from "./_cas";
import type { ListParams, CommerceDatabase, CustomerAddressRow } from "@edgecart/commerce-core";
import type { CustomerAddressDTO, CustomerDTO } from "@edgecart/contract";
import type {
  CreateCustomerInput,
  CustomerAddressInput,
  UpdateCustomerInput,
} from "@edgecart/api-schemas";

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
        authUserId: input.authUserId,
        hasAccount: true,
        ...(input.firstName ? { firstName: input.firstName } : {}),
        ...(input.lastName ? { lastName: input.lastName } : {}),
      });
    }
  }

  try {
    return await createCustomerForStore(
      db,
      storeId,
      {
        email: email ?? undefined,
        hasAccount: true,
        authUserId: input.authUserId,
        addresses: [],
        ...(input.firstName ? { firstName: input.firstName } : {}),
        ...(input.lastName ? { lastName: input.lastName } : {}),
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
  input: CreateCustomerInput,
  createdBy?: string
): Promise<CustomerDTO> {
  const email = normalizeEmail(input.email);

  if (email) {
    await assertEmailAvailable(db, storeId, email);
  }

  const customerId = newId(ID_PREFIX.customer);

  try {
    const statements: BatchItem<"sqlite">[] = [
      db.insert(customer).values({
        id: customerId,
        storeId,
        companyName: input.companyName ?? null,
        firstName: input.firstName ?? null,
        lastName: input.lastName ?? null,
        email,
        phone: input.phone ?? null,
        hasAccount: input.hasAccount,
        createdBy: input.createdBy ?? createdBy ?? null,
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

    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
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

type UpdateCustomerInternalInput = UpdateCustomerInput & {
  /** Internal auth-linking helper only; admin API schema never accepts it. */
  authUserId?: string | null;
};

export async function updateCustomerForStore(
  db: CommerceDatabase,
  storeId: string,
  customerId: string,
  input: UpdateCustomerInternalInput
): Promise<CustomerDTO> {
  const current = await getCustomerById(db, storeId, customerId);
  assertUpdatedAtFresh(
    input.updatedAt,
    current.updatedAt,
    "Customer changed concurrently; refresh and retry"
  );
  const set: Partial<typeof customer.$inferInsert> = {};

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
  // Only internal auth-link helpers pass this; the admin update schema omits
  // authUserId so the HTTP endpoint cannot relink an account.
  if (input.authUserId !== undefined) set.authUserId = input.authUserId;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  if (Object.keys(set).length > 0) {
    set.updatedAt = nextUpdatedAt(current.updatedAt);
    try {
      await db.batch([
        db
          .update(customer)
          .set(set)
          .where(
            and(
              eq(customer.id, customerId),
              eq(customer.storeId, storeId),
              eq(customer.updatedAt, new Date(current.updatedAt))
            )
          ),
        abortIfPreviousUpdateMissed(db),
        db.insert(outboxEvent).values({
          id: newId(ID_PREFIX.outboxEvent),
          storeId,
          eventType: "customer.updated",
          aggregateType: "customer",
          aggregateId: customerId,
          payload: {
            id: customerId,
            email: set.email !== undefined ? set.email : current.email,
            first_name:
              set.firstName !== undefined
                ? set.firstName
                : current.firstName,
            last_name:
              set.lastName !== undefined ? set.lastName : current.lastName,
            has_account:
              set.hasAccount !== undefined
                ? set.hasAccount
                : current.hasAccount,
          },
        }),
      ]);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CommerceError(
          "duplicate_error",
          "A customer with this email or auth user already exists"
        );
      }
      rethrowUpdateCasError(
        error,
        "Customer changed concurrently; refresh and retry"
      );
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
  ]);

  return customerId;
}

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

export async function createCustomerAddress(
  db: CommerceDatabase,
  storeId: string,
  customerId: string,
  input: CustomerAddressInput
): Promise<CustomerAddressDTO> {
  await getCustomerById(db, storeId, customerId);

  const addressId = newId(ID_PREFIX.customerAddress);
  const statements: BatchItem<"sqlite">[] = [];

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
      addressName: input.addressName ?? null,
      isDefaultShipping: input.isDefaultShipping ?? false,
      isDefaultBilling: input.isDefaultBilling ?? false,
      company: input.company ?? null,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      address1: input.address1 ?? null,
      address2: input.address2 ?? null,
      city: input.city ?? null,
      countryCode: input.countryCode ?? null,
      province: input.province ?? null,
      postalCode: input.postalCode ?? null,
      phone: input.phone ?? null,
      metadata: input.metadata ?? null,
    })
  );

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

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
  input: CustomerAddressInput
): Promise<CustomerAddressDTO> {
  await getCustomerAddressById(db, storeId, customerId, addressId);

  const statements: BatchItem<"sqlite">[] = [];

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
        .set(input)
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
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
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
