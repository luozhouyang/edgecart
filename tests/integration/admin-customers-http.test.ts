import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import app from "../../apps/edgecart/src/server/app.ts";
import { store, type CommerceDatabase } from "../../packages/commerce/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const OWNER_EMAIL = "customers-owner@example.com";

let db: CommerceDatabase;
let storeId = "";
let cookie = "";

async function adminRequest(
  path: string,
  init: RequestInit = {},
  options: { store?: string; cookie?: string } = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", options.cookie ?? cookie);
  headers.set("x-store-id", options.store ?? storeId);
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return await app.request(
    `http://localhost/api${path}`,
    { ...init, headers },
    env
  );
}

async function postJson(
  path: string,
  body: unknown,
  options: { store?: string; cookie?: string } = {}
): Promise<Response> {
  return await adminRequest(
    path,
    { method: "POST", body: JSON.stringify(body) },
    options
  );
}

async function createCustomer(body: Record<string, unknown>) {
  const response = await postJson("/customers", body);
  expect(response.status).toBe(201);
  const parsed = (await response.json()) as {
    customer: {
      id: string;
      email?: string | null;
      authUserId?: string | null;
      updatedAt?: string;
    };
  };
  return parsed.customer;
}

async function createGroup(name: string) {
  const response = await postJson("/customer-groups", { name });
  expect(response.status).toBe(201);
  const parsed = (await response.json()) as {
    customerGroup: { id: string; name: string; customersCount: number };
  };
  return parsed.customerGroup;
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  cookie = await signUpAndSignIn(OWNER_EMAIL);
  await addStoreMember(storeId, OWNER_EMAIL, "owner");
});

describe("admin customer HTTP API", () => {
  test("creates, updates, paginates and deletes customers and their addresses", async () => {
    const ada = await createCustomer({
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      companyName: "Analytical Engines",
      phone: "555-0100",
    });
    await createCustomer({ email: "grace@example.com", firstName: "Grace" });
    await createCustomer({ email: "linus@example.com", lastName: "Torvalds" });

    const firstPage = await adminRequest("/customers?limit=2&offset=0");
    expect(firstPage.status).toBe(200);
    const firstPageBody = (await firstPage.json()) as {
      customers: { id: string }[];
      count: number;
      offset: number;
      limit: number;
    };
    expect(firstPageBody.count).toBe(3);
    expect(firstPageBody.offset).toBe(0);
    expect(firstPageBody.limit).toBe(2);
    expect(firstPageBody.customers).toHaveLength(2);

    const secondPage = await adminRequest("/customers?limit=2&offset=2");
    expect(secondPage.status).toBe(200);
    const secondPageBody = (await secondPage.json()) as {
      customers: { id: string }[];
      count: number;
    };
    expect(secondPageBody.count).toBe(3);
    expect(secondPageBody.customers).toHaveLength(1);

    const searched = await adminRequest("/customers?q=ada");
    expect(searched.status).toBe(200);
    const searchedBody = (await searched.json()) as {
      customers: { id: string; email: string }[];
      count: number;
    };
    expect(searchedBody.count).toBe(1);
    expect(searchedBody.customers.map((row) => row.email)).toEqual([
      "ada@example.com",
    ]);

    const updatedCustomer = await postJson(`/customers/${ada.id}`, {
      lastName: "Byron",
    });
    expect(updatedCustomer.status).toBe(200);
    const updatedCustomerBody = (await updatedCustomer.json()) as {
      customer: { firstName: string; lastName: string };
    };
    expect(updatedCustomerBody.customer).toMatchObject({
      firstName: "Ada",
      lastName: "Byron",
    });

    const linked = await createCustomer({
      email: "linked@example.com",
      authUserId: "auth_original",
    });
    const relink = await postJson(`/customers/${linked.id}`, {
      firstName: "Linked",
      authUserId: "auth_attacker",
    });
    expect(relink.status).toBe(200);
    const relinkedBody = (await relink.json()) as {
      customer: { firstName: string; authUserId: string | null };
    };
    expect(relinkedBody.customer).toMatchObject({
      firstName: "Linked",
      authUserId: "auth_original",
    });

    const createdAddress = await postJson(
      `/customers/${ada.id}/addresses`,
      {
        addressName: "Home",
        firstName: "Ada",
        lastName: "Lovelace",
        company: "Analytical Engines",
        address1: "1 Main St",
        address2: "Apt 2",
        city: "London",
        province: "LDN",
        postalCode: "SW1A",
        countryCode: "gb",
        phone: "555-0100",
        isDefaultBilling: true,
      }
    );
    expect(createdAddress.status).toBe(201);
    const createdAddressBody = (await createdAddress.json()) as {
      address: {
        id: string;
        addressName: string;
        countryCode: string;
        isDefaultShipping: boolean;
        isDefaultBilling: boolean;
      };
    };
    const home = createdAddressBody.address;
    expect(home).toMatchObject({
      addressName: "Home",
      countryCode: "GB",
      isDefaultShipping: false,
      isDefaultBilling: true,
    });
    expect(home.id).toMatch(/^cuaddr_/);

    const createdSecond = await postJson(
      `/customers/${ada.id}/addresses`,
      {
        addressName: "Work",
        firstName: "Ada",
        lastName: "Lovelace",
        address1: "2 Main St",
        city: "London",
        countryCode: "US",
        isDefaultShipping: true,
      }
    );
    expect(createdSecond.status).toBe(201);
    const second = ((await createdSecond.json()) as {
      address: { id: string };
    }).address;

    const customerWithAddresses = await adminRequest(`/customers/${ada.id}`);
    expect(customerWithAddresses.status).toBe(200);
    const customerBody = (await customerWithAddresses.json()) as {
      customer: {
        addresses: {
          id: string;
          isDefaultShipping: boolean;
          isDefaultBilling: boolean;
        }[];
      };
    };
    expect(customerBody.customer.addresses).toHaveLength(2);
    expect(
      customerBody.customer.addresses.find((entry) => entry.id === home.id)
    ).toMatchObject({ isDefaultShipping: false, isDefaultBilling: true });
    expect(
      customerBody.customer.addresses.find((entry) => entry.id === second.id)
    ).toMatchObject({ isDefaultShipping: true, isDefaultBilling: false });

    const fetchedAddress = await adminRequest(
      `/customers/${ada.id}/addresses/${home.id}`
    );
    expect(fetchedAddress.status).toBe(200);
    expect(await fetchedAddress.json()).toMatchObject({
      address: { id: home.id, addressName: "Home", countryCode: "GB" },
    });

    const updatedAddress = await postJson(
      `/customers/${ada.id}/addresses/${home.id}`,
      {
        addressName: "Home updated",
        address1: "3 Main St",
        city: "London",
        countryCode: "us",
        isDefaultShipping: true,
        isDefaultBilling: true,
      }
    );
    expect(updatedAddress.status).toBe(200);
    const updatedAddressBody = (await updatedAddress.json()) as {
      address: {
        addressName: string;
        address1: string;
        countryCode: string;
        isDefaultShipping: boolean;
        isDefaultBilling: boolean;
      };
    };
    expect(updatedAddressBody.address).toMatchObject({
      addressName: "Home updated",
      address1: "3 Main St",
      countryCode: "US",
      isDefaultShipping: true,
      isDefaultBilling: true,
    });

    const secondAfterSwitch = await adminRequest(
      `/customers/${ada.id}/addresses/${second.id}`
    );
    const secondAfterSwitchBody = (await secondAfterSwitch.json()) as {
      address: { isDefaultShipping: boolean; isDefaultBilling: boolean };
    };
    expect(secondAfterSwitchBody.address).toMatchObject({
      isDefaultShipping: false,
      isDefaultBilling: false,
    });

    const tooLongAddress = await postJson(
      `/customers/${ada.id}/addresses`,
      { address1: "x".repeat(501) }
    );
    expect(tooLongAddress.status).toBe(400);
    expect(((await tooLongAddress.json()) as { type: string }).type).toBe(
      "invalid_data"
    );

    const invalidCountry = await postJson(
      `/customers/${ada.id}/addresses`,
      { countryCode: "USA" }
    );
    expect(invalidCountry.status).toBe(400);

    const deletedAddress = await adminRequest(
      `/customers/${ada.id}/addresses/${second.id}`,
      { method: "DELETE" }
    );
    expect(deletedAddress.status).toBe(200);
    expect(await deletedAddress.json()).toMatchObject({
      id: second.id,
      object: "address",
      deleted: true,
    });

    const missingAddress = await adminRequest(
      `/customers/${ada.id}/addresses/${second.id}`
    );
    expect(missingAddress.status).toBe(404);

    const customerAfterDelete = await adminRequest(`/customers/${ada.id}`);
    const customerAfterDeleteBody = (await customerAfterDelete.json()) as {
      customer: { addresses: { id: string }[] };
    };
    expect(
      customerAfterDeleteBody.customer.addresses.map((entry) => entry.id)
    ).toEqual([home.id]);

    const deletedCustomer = await adminRequest(`/customers/${ada.id}`, {
      method: "DELETE",
    });
    expect(deletedCustomer.status).toBe(200);
    expect(await deletedCustomer.json()).toMatchObject({
      id: ada.id,
      object: "customer",
      deleted: true,
    });
    expect((await adminRequest(`/customers/${ada.id}`)).status).toBe(404);
  });

  test("paginates customer groups and manages membership over HTTP", async () => {
    const wholesale = await createGroup("Wholesale");
    const vip = await createGroup("VIP");
    const beta = await createGroup("Beta");

    const firstPage = await adminRequest(
      "/customer-groups?limit=2&offset=0&order=name"
    );
    expect(firstPage.status).toBe(200);
    const firstPageBody = (await firstPage.json()) as {
      customerGroups: { id: string; name: string }[];
      count: number;
      offset: number;
      limit: number;
    };
    expect(firstPageBody).toMatchObject({
      count: 3,
      offset: 0,
      limit: 2,
    });
    expect(firstPageBody.customerGroups.map((group) => group.name)).toEqual([
      "Beta",
      "VIP",
    ]);

    const secondPage = await adminRequest(
      "/customer-groups?limit=2&offset=2&order=name"
    );
    expect(secondPage.status).toBe(200);
    const secondPageBody = (await secondPage.json()) as {
      customerGroups: { id: string; name: string }[];
      count: number;
    };
    expect(secondPageBody.count).toBe(3);
    expect(secondPageBody.customerGroups.map((group) => group.name)).toEqual([
      "Wholesale",
    ]);
    expect(secondPageBody.customerGroups[0]!.id).toBe(wholesale.id);

    const searched = await adminRequest("/customer-groups?q=Whole");
    expect(searched.status).toBe(200);
    const searchedBody = (await searched.json()) as {
      customerGroups: { id: string }[];
      count: number;
    };
    expect(searchedBody.count).toBe(1);
    expect(searchedBody.customerGroups.map((group) => group.id)).toEqual([
      wholesale.id,
    ]);

    const ada = await createCustomer({
      email: "ada@example.com",
      firstName: "Ada",
    });
    const grace = await createCustomer({
      email: "grace@example.com",
      firstName: "Grace",
    });

    const added = await postJson(
      `/customer-groups/${wholesale.id}/customers`,
      { add: [ada.id, grace.id, ada.id] }
    );
    expect(added.status).toBe(200);
    expect(await added.json()).toMatchObject({
      customerGroup: { id: wholesale.id, customersCount: 2 },
    });

    const members = await adminRequest(
      `/customer-groups/${wholesale.id}/customers`
    );
    expect(members.status).toBe(200);
    expect(await members.json()).toEqual({
      customerIds: [ada.id, grace.id],
      count: 2,
    });

    const adaGroups = await adminRequest(`/customers/${ada.id}/groups`);
    expect(adaGroups.status).toBe(200);
    expect(await adaGroups.json()).toMatchObject({
      customerGroups: [
        { id: wholesale.id, name: "Wholesale", customersCount: 2 },
      ],
    });

    const idempotent = await postJson(
      `/customer-groups/${wholesale.id}/customers`,
      { add: [ada.id] }
    );
    expect(idempotent.status).toBe(200);
    expect(await idempotent.json()).toMatchObject({
      customerGroup: { customersCount: 2 },
    });

    const removed = await postJson(
      `/customer-groups/${wholesale.id}/customers`,
      { remove: [ada.id] }
    );
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({
      customerGroup: { customersCount: 1 },
    });

    const membersAfterRemove = await adminRequest(
      `/customer-groups/${wholesale.id}/customers`
    );
    expect(await membersAfterRemove.json()).toEqual({
      customerIds: [grace.id],
      count: 1,
    });

    expect(
      await (await adminRequest(`/customers/${ada.id}/groups`)).json()
    ).toEqual({ customerGroups: [] });

    const missingMember = await postJson(
      `/customer-groups/${wholesale.id}/customers`,
      { add: ["cus_missing"] }
    );
    expect(missingMember.status).toBe(404);

    const renamed = await postJson(`/customer-groups/${vip.id}`, {
      name: "VIP updated",
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({
      customerGroup: { id: vip.id, name: "VIP updated" },
    });

    const fetched = await adminRequest(`/customer-groups/${beta.id}`);
    expect(fetched.status).toBe(200);
    expect(await fetched.json()).toMatchObject({
      customerGroup: { id: beta.id, name: "Beta" },
    });

    const deleted = await adminRequest(`/customer-groups/${beta.id}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({
      id: beta.id,
      object: "customer_group",
      deleted: true,
    });
    expect(
      (await adminRequest(`/customer-groups/${beta.id}`)).status
    ).toBe(404);
    expect(
      (
        await adminRequest(`/customer-groups/${beta.id}/customers`)
      ).status
    ).toBe(404);

    const listAfterDelete = await adminRequest(
      "/customer-groups?limit=2&offset=2&order=name"
    );
    expect(
      ((await listAfterDelete.json()) as { count: number }).count
    ).toBe(2);
  });

  test("requires admin role for mutations and scopes customers to the store", async () => {
    const anonymous = await app.request(
      `http://localhost/api/customers`,
      { headers: { "x-store-id": storeId } },
      env
    );
    expect(anonymous.status).toBe(401);

    const viewerEmail = "customers-viewer@example.com";
    const viewerCookie = await signUpAndSignIn(viewerEmail);
    await addStoreMember(storeId, viewerEmail, "viewer");

    const viewerList = await adminRequest(
      "/customers",
      {},
      { cookie: viewerCookie }
    );
    expect(viewerList.status).toBe(200);
    const viewerCreate = await postJson(
      "/customers",
      { email: "blocked@example.com" },
      { cookie: viewerCookie }
    );
    expect(viewerCreate.status).toBe(404);

    const customer = await createCustomer({
      email: "scoped@example.com",
      firstName: "Scoped",
    });
    const group = await createGroup("Scoped group");
    const address = await postJson(`/customers/${customer.id}/addresses`, {
      firstName: "Scoped",
      lastName: "Buyer",
      address1: "1 Store St",
      city: "Testville",
      countryCode: "US",
    });
    expect(address.status).toBe(201);
    const membership = await postJson(
      `/customer-groups/${group.id}/customers`,
      { add: [customer.id] }
    );
    expect(membership.status).toBe(200);

    const otherStoreId = "str_customer_other";
    await db.insert(store).values({
      id: otherStoreId,
      name: "Other store",
      handle: "other-customer-store",
    });
    await addStoreMember(otherStoreId, OWNER_EMAIL, "owner");

    const otherList = await adminRequest(
      "/customers",
      {},
      { store: otherStoreId }
    );
    expect(otherList.status).toBe(200);
    const otherListBody = (await otherList.json()) as {
      customers: unknown[];
      count: number;
    };
    expect(otherListBody.count).toBe(0);
    expect(otherListBody.customers).toEqual([]);

    expect(
      (
        await adminRequest(
          `/customers/${customer.id}`,
          {},
          { store: otherStoreId }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await postJson(
          `/customers/${customer.id}/addresses`,
          { address1: "Elsewhere" },
          { store: otherStoreId }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await adminRequest(
          `/customer-groups/${group.id}/customers`,
          {},
          { store: otherStoreId }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await postJson(
          `/customer-groups/${group.id}/customers`,
          { remove: [customer.id] },
          { store: otherStoreId }
        )
      ).status
    ).toBe(404);
  });
});
