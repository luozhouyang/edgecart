import { describe, expect, test } from "vitest";
import type {
  CustomerAddressDTO,
  CustomerDTO,
  ProductCategoryDTO,
  ProductCollectionDTO,
} from "@edgecart/contract";
import {
  buildCategoryUpdatePayload,
  buildCollectionUpdatePayload,
  buildCustomerSavePlan,
  buildMetadataPatch,
  parseMetadataJson,
  type CustomerEditDraft,
} from "../../apps/edgecart/src/routes/admin/-editor-payloads.ts";

function makeAddress(
  overrides: Partial<CustomerAddressDTO> = {}
): CustomerAddressDTO {
  return {
    id: "addr_1",
    customerId: "cus_1",
    addressName: "Home",
    isDefaultShipping: false,
    isDefaultBilling: false,
    company: null,
    firstName: null,
    lastName: null,
    address1: "1 Main St",
    address2: null,
    city: "Springfield",
    countryCode: "US",
    province: null,
    postalCode: "12345",
    phone: null,
    metadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeCustomer(overrides: Partial<CustomerDTO> = {}): CustomerDTO {
  return {
    id: "cus_1",
    companyName: "Analytical Engines",
    firstName: "Ada",
    lastName: "Lovelace",
    email: "ada@example.com",
    phone: "555-0100",
    hasAccount: true,
    createdBy: null,
    authUserId: "user_1",
    metadata: {},
    addresses: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeCategory(
  overrides: Partial<ProductCategoryDTO> = {}
): ProductCategoryDTO {
  return {
    id: "pcat_1",
    name: "Root",
    description: "Old description",
    handle: "root",
    mpath: "pcat_1",
    isActive: true,
    isInternal: false,
    rank: 0,
    externalId: null,
    parentCategoryId: null,
    metadata: {},
    metafields: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeCollection(
  overrides: Partial<ProductCollectionDTO> = {}
): ProductCollectionDTO {
  return {
    id: "pcol_1",
    title: "Summer",
    handle: "summer",
    externalId: null,
    metadata: {},
    metafields: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function customerDraft(
  customer: CustomerDTO,
  metadata = customer.metadata
): CustomerEditDraft {
  return {
    email: customer.email ?? "",
    firstName: customer.firstName ?? "",
    lastName: customer.lastName ?? "",
    companyName: customer.companyName ?? "",
    phone: customer.phone ?? "",
    metadata,
  };
}

describe("admin editor payloads", () => {
  test("metadata-only save sends only changed keys and keeps untouched empty strings", () => {
    const customer = makeCustomer({ metadata: { keep: "yes", blank: "" } });
    const plan = buildCustomerSavePlan(
      customer,
      customerDraft(customer, { keep: "yes", blank: "", added: 1 }),
      { shippingId: "", billingId: "" }
    );

    expect(plan.customer).toEqual({ metadata: { added: 1 } });
    expect(plan.addresses).toEqual([]);
  });

  test("sends only dirty customer fields and clears an emptied field", () => {
    const customer = makeCustomer({ phone: "555-0100" });
    const plan = buildCustomerSavePlan(
      customer,
      { ...customerDraft(customer), firstName: " Grace ", phone: "" },
      { shippingId: "", billingId: "" }
    );

    expect(plan.customer).toEqual({ firstName: "Grace", phone: "" });
  });

  test("removed metadata keys become empty strings", () => {
    expect(
      buildMetadataPatch(
        { keep: "yes", remove: "now" },
        { keep: "yes", nested: { b: 2, a: 1 } }
      )
    ).toEqual({ remove: "", nested: { b: 2, a: 1 } });

    expect(
      buildMetadataPatch(
        { nested: { a: 1, b: 2 } },
        { nested: { b: 2, a: 1 } }
      )
    ).toEqual({});
  });

  test("switching defaults sends only the set request for the new address", () => {
    const home = makeAddress({
      id: "addr_home",
      isDefaultShipping: true,
      isDefaultBilling: true,
    });
    const work = makeAddress({ id: "addr_work", addressName: "Work" });
    const customer = makeCustomer({ addresses: [home, work] });
    const plan = buildCustomerSavePlan(customer, customerDraft(customer), {
      shippingId: "addr_work",
      billingId: "addr_home",
    });

    expect(plan.customer).toEqual({});
    expect(plan.addresses).toEqual([
      { addressId: "addr_work", body: { isDefaultShipping: true } },
    ]);
  });

  test("selecting No default sends explicit unset flags", () => {
    const home = makeAddress({
      id: "addr_home",
      isDefaultShipping: true,
      isDefaultBilling: true,
    });
    const customer = makeCustomer({ addresses: [home] });
    const plan = buildCustomerSavePlan(customer, customerDraft(customer), {
      shippingId: "",
      billingId: "",
    });

    expect(plan.addresses).toEqual([
      {
        addressId: "addr_home",
        body: { isDefaultShipping: false, isDefaultBilling: false },
      },
    ]);
  });

  test("category save omits unchanged fields and patches metadata", () => {
    const category = makeCategory({
      metadata: { keep: "yes", blank: "" },
    });
    const draft = {
      name: category.name,
      handle: category.handle,
      description: category.description ?? "",
      parentCategoryId: category.parentCategoryId ?? "",
      rank: String(category.rank),
      isActive: category.isActive,
      isInternal: category.isInternal,
      metadata: { keep: "yes", blank: "", added: "x" },
    };

    expect(buildCategoryUpdatePayload(category, draft)).toEqual({
      metadata: { added: "x" },
    });
    expect(
      buildCategoryUpdatePayload(category, {
        ...draft,
        description: "",
        rank: "2",
        metadata: category.metadata,
      })
    ).toEqual({ description: null, rank: 2 });
  });

  test("collection saves emit externalId only when it changes", () => {
    const withoutExternalId = makeCollection({
      externalId: null,
      metadata: { keep: "yes" },
    });
    const metadataOnly = buildCollectionUpdatePayload(withoutExternalId, {
      title: withoutExternalId.title,
      handle: withoutExternalId.handle,
      externalId: "",
      metadata: { keep: "yes", featured: true },
    });

    expect(metadataOnly).toEqual({ metadata: { featured: true } });

    const withExternalId = makeCollection({
      externalId: "external-1",
      metadata: { keep: "yes" },
    });
    const cleared = buildCollectionUpdatePayload(withExternalId, {
      title: withExternalId.title,
      handle: withExternalId.handle,
      externalId: "",
      metadata: withExternalId.metadata,
    });

    expect(cleared).toEqual({ externalId: null });
  });

  test("metadata JSON must parse to an object", () => {
    expect(parseMetadataJson('{"tier":"gold"}')).toEqual({ tier: "gold" });
    expect(() => parseMetadataJson("[1]")).toThrow(/JSON object/);
    expect(() => parseMetadataJson("{")).toThrow(/valid JSON/);
  });
});
