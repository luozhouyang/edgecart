import { describe, expect, test } from "vitest";
import type { CustomerAddressDTO, CustomerDTO } from "@edgecart/contract";
import {
  CUSTOMER_ADDRESS_FIELD_CONFIG,
  buildCustomerAddressPayload,
  clampListOffset,
  customerAddressToDraft,
  customerDisplayName,
  emptyCustomerAddressDraft,
  findDefaultAddressId,
  formatCustomerAddressLabel,
  listPageInfo,
  validateCustomerAddressDraft,
  type CustomerAddressDraft,
} from "../../apps/edgecart/src/routes/admin/customers/-customer-helpers.ts";

function makeAddress(
  overrides: Partial<CustomerAddressDTO> = {}
): CustomerAddressDTO {
  return {
    id: "cuaddr_1",
    customerId: "cus_1",
    addressName: "Home",
    isDefaultShipping: false,
    isDefaultBilling: false,
    company: null,
    firstName: "Ada",
    lastName: "Lovelace",
    address1: "1 Main St",
    address2: null,
    city: "London",
    countryCode: "GB",
    province: null,
    postalCode: "SW1A",
    phone: null,
    metadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function validDraft(
  overrides: Partial<CustomerAddressDraft> = {}
): CustomerAddressDraft {
  return {
    ...emptyCustomerAddressDraft(),
    firstName: "Ada",
    lastName: "Lovelace",
    address1: "1 Main St",
    city: "London",
    countryCode: "gb",
    ...overrides,
  };
}

describe("customer address helpers", () => {
  test("converts an address DTO to a draft and back to a request payload", () => {
    const address = makeAddress({
      addressName: "Home",
      company: "Analytical Engines",
      address2: "Apt 2",
      province: "LDN",
      phone: "555-0100",
      isDefaultShipping: true,
      isDefaultBilling: true,
    });
    const draft = customerAddressToDraft(address);
    expect(draft).toMatchObject({
      addressName: "Home",
      firstName: "Ada",
      lastName: "Lovelace",
      company: "Analytical Engines",
      address1: "1 Main St",
      address2: "Apt 2",
      city: "London",
      province: "LDN",
      postalCode: "SW1A",
      countryCode: "GB",
      phone: "555-0100",
      isDefaultShipping: true,
      isDefaultBilling: true,
    });
    expect(validateCustomerAddressDraft(draft)).toEqual({});
    expect(buildCustomerAddressPayload(draft)).toEqual({
      addressName: "Home",
      isDefaultShipping: true,
      isDefaultBilling: true,
      company: "Analytical Engines",
      firstName: "Ada",
      lastName: "Lovelace",
      address1: "1 Main St",
      address2: "Apt 2",
      city: "London",
      province: "LDN",
      postalCode: "SW1A",
      countryCode: "GB",
      phone: "555-0100",
    });
  });

  test("uses empty strings for missing optional DTO fields", () => {
    const draft = customerAddressToDraft(
      makeAddress({
        addressName: null,
        company: null,
        firstName: null,
        lastName: null,
        address1: null,
        address2: null,
        city: null,
        province: null,
        postalCode: null,
        countryCode: null,
        phone: null,
      })
    );
    expect(draft).toEqual(emptyCustomerAddressDraft());
  });

  test("requires core address fields and trims whitespace", () => {
    const errors = validateCustomerAddressDraft(emptyCustomerAddressDraft());
    expect(Object.keys(errors).sort()).toEqual(
      ["address1", "city", "countryCode", "firstName", "lastName"].sort()
    );

    const whitespace = validateCustomerAddressDraft({
      ...validDraft(),
      firstName: "   ",
      address1: " ",
    });
    expect(whitespace.firstName).toMatch(/required/);
    expect(whitespace.address1).toMatch(/required/);
  });

  test("validates max length for every editable address field", () => {
    for (const field of CUSTOMER_ADDRESS_FIELD_CONFIG) {
      const errors = validateCustomerAddressDraft(
        validDraft({
          [field.field]: "x".repeat(field.maxLength + 1),
        })
      );
      expect(errors[field.field], field.field).toMatch(/characters or fewer/);
    }
  });

  test("validates country code format and phone characters", () => {
    expect(
      validateCustomerAddressDraft(validDraft({ countryCode: "U1" }))
        .countryCode
    ).toMatch(/two-letter/);
    expect(
      validateCustomerAddressDraft(validDraft({ countryCode: "USA" }))
        .countryCode
    ).toMatch(/2 characters or fewer/);
    expect(
      validateCustomerAddressDraft(validDraft({ phone: "call-me" })).phone
    ).toMatch(/digits/);
    expect(
      validateCustomerAddressDraft(validDraft({ phone: "+44 20 7946 0958" }))
    ).toEqual({});
    expect(
      validateCustomerAddressDraft(validDraft({ phone: "" }))
    ).toEqual({});
  });

  test("builds nulls and uppercased country codes, omitting metadata", () => {
    const payload = buildCustomerAddressPayload(
      validDraft({
        addressName: "  ",
        firstName: " Ada ",
        countryCode: " us ",
        company: "",
        phone: "",
      })
    );
    expect(payload).toMatchObject({
      addressName: null,
      firstName: "Ada",
      lastName: "Lovelace",
      company: null,
      address2: null,
      province: null,
      postalCode: null,
      countryCode: "US",
      phone: null,
      isDefaultShipping: false,
      isDefaultBilling: false,
    });
    expect(payload).not.toHaveProperty("metadata");
  });

  test("formats labels and finds defaults", () => {
    expect(formatCustomerAddressLabel(makeAddress(), 0)).toBe(
      "Home — 1 Main St, London, SW1A, GB"
    );
    expect(
      formatCustomerAddressLabel(
        makeAddress({
          addressName: null,
          address1: null,
          city: null,
          province: null,
          postalCode: null,
          countryCode: null,
        }),
        2
      )
    ).toBe("Address 3");

    const shipping = makeAddress({ id: "a1", isDefaultShipping: true });
    const billing = makeAddress({ id: "a2", isDefaultBilling: true });
    expect(findDefaultAddressId([shipping, billing], "shipping")).toBe("a1");
    expect(findDefaultAddressId([shipping, billing], "billing")).toBe("a2");
    expect(findDefaultAddressId([], "billing")).toBe("");
  });

  test("derives a customer display name with fallbacks", () => {
    const base: Pick<CustomerDTO, "firstName" | "lastName" | "email" | "id"> = {
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      id: "cus_1",
    };
    expect(customerDisplayName(base)).toBe("Ada Lovelace");
    expect(
      customerDisplayName({ ...base, firstName: null, lastName: null })
    ).toBe("ada@example.com");
    expect(
      customerDisplayName({
        ...base,
        firstName: null,
        lastName: null,
        email: null,
      })
    ).toBe("cus_1");
  });

  test("clamps list offsets and computes page ranges", () => {
    expect(clampListOffset(40, 20, 45)).toBe(40);
    expect(clampListOffset(60, 20, 45)).toBe(40);
    expect(clampListOffset(20, 20, 0)).toBe(0);

    expect(listPageInfo(0, 20, 45)).toEqual({
      count: 45,
      offset: 0,
      limit: 20,
      start: 1,
      end: 20,
      hasPrevious: false,
      hasNext: true,
    });
    expect(listPageInfo(40, 20, 45)).toEqual({
      count: 45,
      offset: 40,
      limit: 20,
      start: 41,
      end: 45,
      hasPrevious: true,
      hasNext: false,
    });
    expect(listPageInfo(100, 20, 3)).toMatchObject({
      offset: 0,
      start: 1,
      end: 3,
      hasPrevious: false,
      hasNext: false,
    });
    expect(listPageInfo(0, 20, 0)).toMatchObject({
      start: 0,
      end: 0,
      hasPrevious: false,
      hasNext: false,
    });
  });
});
