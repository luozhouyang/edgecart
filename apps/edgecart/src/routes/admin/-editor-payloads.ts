import type {
  CustomerAddressDTO,
  CustomerDTO,
  Metadata,
  MetadataValue,
  ProductCategoryDTO,
  ProductCollectionDTO,
  UpdateCategoryRequest,
  UpdateCollectionRequest,
  UpdateCustomerRequest,
} from "@edgecart/contract";

export function parseMetadataJson(value: string): Metadata {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (cause) {
    throw new Error(
      `Metadata must be valid JSON: ${
        cause instanceof Error ? cause.message : "parse failed"
      }`
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Metadata must be a JSON object.");
  }
  return parsed as Metadata;
}

function metadataValuesEqual(
  left: MetadataValue,
  right: MetadataValue
): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) {
      return false;
    }
    return (
      left.length === right.length &&
      left.every((value, index) =>
        metadataValuesEqual(value, right[index] as MetadataValue)
      )
    );
  }
  if (
    left !== null &&
    right !== null &&
    typeof left === "object" &&
    typeof right === "object"
  ) {
    const leftRecord = left as Metadata;
    const rightRecord = right as Metadata;
    const leftKeys = Object.keys(leftRecord);
    const rightKeys = Object.keys(rightRecord);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(rightRecord, key) &&
          metadataValuesEqual(
            leftRecord[key] as MetadataValue,
            rightRecord[key] as MetadataValue
          )
      )
    );
  }
  return false;
}

/**
 * Builds a merge patch for a metadata editor: unchanged keys are omitted so a
 * concurrent edit is not reverted, and keys the editor removed become `""`
 * so the API's merge deletes them. An existing empty-string value survives
 * when the field is left untouched.
 */
export function buildMetadataPatch(
  original: Metadata | null | undefined,
  edited: Metadata
): Metadata {
  const current = original ?? {};
  const patch: Metadata = {};

  for (const [key, value] of Object.entries(edited)) {
    if (
      !Object.prototype.hasOwnProperty.call(current, key) ||
      !metadataValuesEqual(current[key] as MetadataValue, value)
    ) {
      patch[key] = value;
    }
  }

  for (const key of Object.keys(current)) {
    if (!Object.prototype.hasOwnProperty.call(edited, key)) {
      patch[key] = "";
    }
  }

  return patch;
}

export interface CustomerEditDraft {
  email: string;
  firstName: string;
  lastName: string;
  companyName: string;
  phone: string;
  metadata: Metadata;
}

export interface DefaultAddressSelection {
  shippingId: string;
  billingId: string;
}

export interface CustomerAddressDefaultUpdate {
  addressId: string;
  body: {
    isDefaultShipping?: boolean;
    isDefaultBilling?: boolean;
  };
}

export interface CustomerSavePlan {
  customer: UpdateCustomerRequest;
  addresses: CustomerAddressDefaultUpdate[];
}

/**
 * Builds only the customer fields the editor changed. Setting a default
 * address to a concrete id sends only `true`: the service atomically unsets
 * the previous default. An explicit `false` is sent only for "No default".
 */
export function buildCustomerSavePlan(
  customer: CustomerDTO,
  draft: CustomerEditDraft,
  defaults: DefaultAddressSelection
): CustomerSavePlan {
  const payload: UpdateCustomerRequest = {};
  const email = draft.email.trim();

  if (email !== (customer.email ?? "")) {
    payload.email = email;
  }
  if (draft.firstName.trim() !== (customer.firstName ?? "")) {
    payload.firstName = draft.firstName.trim();
  }
  if (draft.lastName.trim() !== (customer.lastName ?? "")) {
    payload.lastName = draft.lastName.trim();
  }
  if (draft.companyName.trim() !== (customer.companyName ?? "")) {
    payload.companyName = draft.companyName.trim();
  }
  if (draft.phone.trim() !== (customer.phone ?? "")) {
    payload.phone = draft.phone.trim();
  }

  const metadata = buildMetadataPatch(customer.metadata, draft.metadata);
  if (Object.keys(metadata).length > 0) {
    payload.metadata = metadata;
  }

  return {
    customer: payload,
    addresses: buildDefaultAddressUpdates(customer.addresses, defaults),
  };
}

export function buildDefaultAddressUpdates(
  addresses: CustomerAddressDTO[],
  defaults: DefaultAddressSelection
): CustomerAddressDefaultUpdate[] {
  const currentShippingId =
    addresses.find((address) => address.isDefaultShipping)?.id ?? "";
  const currentBillingId =
    addresses.find((address) => address.isDefaultBilling)?.id ?? "";
  const updates = new Map<string, CustomerAddressDefaultUpdate["body"]>();

  function add(
    addressId: string,
    body: CustomerAddressDefaultUpdate["body"]
  ): void {
    updates.set(addressId, { ...updates.get(addressId), ...body });
  }

  if (defaults.shippingId !== currentShippingId) {
    if (defaults.shippingId) {
      add(defaults.shippingId, { isDefaultShipping: true });
    } else if (currentShippingId) {
      add(currentShippingId, { isDefaultShipping: false });
    }
  }

  if (defaults.billingId !== currentBillingId) {
    if (defaults.billingId) {
      add(defaults.billingId, { isDefaultBilling: true });
    } else if (currentBillingId) {
      add(currentBillingId, { isDefaultBilling: false });
    }
  }

  return Array.from(updates, ([addressId, body]) => ({ addressId, body }));
}

export interface CategoryEditDraft {
  name: string;
  handle: string;
  description: string;
  parentCategoryId: string;
  rank: string;
  isActive: boolean;
  isInternal: boolean;
  metadata: Metadata;
}

export function buildCategoryUpdatePayload(
  category: ProductCategoryDTO,
  draft: CategoryEditDraft
): UpdateCategoryRequest {
  const payload: UpdateCategoryRequest = {};
  const name = draft.name.trim();

  if (name !== category.name) {
    payload.name = name;
  }

  const handle = draft.handle.trim();
  if (handle && handle !== category.handle) {
    payload.handle = handle;
  }

  const description = draft.description.trim();
  if (description !== (category.description ?? "")) {
    payload.description = description || null;
  }

  const parentCategoryId = draft.parentCategoryId || null;
  if (parentCategoryId !== (category.parentCategoryId ?? null)) {
    payload.parentCategoryId = parentCategoryId;
  }

  const rank = Number(draft.rank) || 0;
  if (rank !== category.rank) {
    payload.rank = rank;
  }
  if (draft.isActive !== category.isActive) {
    payload.isActive = draft.isActive;
  }
  if (draft.isInternal !== category.isInternal) {
    payload.isInternal = draft.isInternal;
  }

  const metadata = buildMetadataPatch(category.metadata, draft.metadata);
  if (Object.keys(metadata).length > 0) {
    payload.metadata = metadata;
  }

  return payload;
}

export interface CollectionEditDraft {
  title: string;
  handle: string;
  externalId: string;
  metadata: Metadata;
}

export function buildCollectionUpdatePayload(
  collection: ProductCollectionDTO,
  draft: CollectionEditDraft
): UpdateCollectionRequest {
  const payload: UpdateCollectionRequest = {};
  const title = draft.title.trim();

  if (title !== collection.title) {
    payload.title = title;
  }

  const handle = draft.handle.trim();
  if (handle && handle !== collection.handle) {
    payload.handle = handle;
  }

  const externalId = draft.externalId.trim() || null;
  if (externalId !== (collection.externalId ?? null)) {
    payload.externalId = externalId;
  }

  const metadata = buildMetadataPatch(collection.metadata, draft.metadata);
  if (Object.keys(metadata).length > 0) {
    payload.metadata = metadata;
  }

  return payload;
}
