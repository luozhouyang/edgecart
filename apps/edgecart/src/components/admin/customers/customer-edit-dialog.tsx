import { MetadataField } from "@/components/admin/metadata-field";
import { MetafieldsEditor } from "@/components/admin/metafields-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirm } from "@/components/common/confirm-dialog";
import { SelectField } from "@/components/common/select-field";
import { adminErrorMessage } from "@/lib/admin/api";
import { isFormDirty } from "@/lib/admin/form-dirty";
import type { AdminApi } from "@edgecart/admin-api";
import type {
  CustomerAddressDTO,
  CustomerAddressRequest,
  CustomerDTO,
  Metadata,
} from "@edgecart/contract";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useState, type CSSProperties, type FormEvent } from "react";
import { buildCustomerSavePlan, parseMetadataJson } from "@/lib/admin/editor-payloads";
import {
  CUSTOMER_ADDRESS_FIELD_CONFIG,
  buildCustomerAddressPayload,
  customerAddressToDraft,
  emptyCustomerAddressDraft,
  findDefaultAddressId,
  formatCustomerAddressLabel,
  validateCustomerAddressDraft,
  type CustomerAddressDraft,
  type CustomerAddressErrors,
  type CustomerAddressField,
} from "@/lib/admin/customer-helpers";
import { CustomerInsights } from "@/components/admin/customers/customer-insights";

type AddressEditorState =
  | { mode: "create" }
  | { mode: "edit"; addressId: string };

interface AddressMutationContext {
  addressId?: string;
  isDefaultShipping?: boolean;
  isDefaultBilling?: boolean;
}

export function CustomerEditDialog({
  customer,
  api,
  onClose,
  onSaved,
}: {
  customer: CustomerDTO;
  api: AdminApi;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const confirm = useConfirm();
  const titleId = useId();
  const formId = `${titleId}-customer-form`;
  const [currentCustomer, setCurrentCustomer] = useState(customer);
  const [form, setForm] = useState({
    email: customer.email ?? "",
    firstName: customer.firstName ?? "",
    lastName: customer.lastName ?? "",
    companyName: customer.companyName ?? "",
    phone: customer.phone ?? "",
    metadata: JSON.stringify(customer.metadata ?? {}, null, 2),
  });
  const [defaultShippingId, setDefaultShippingId] = useState(() =>
    findDefaultAddressId(customer.addresses, "shipping")
  );
  const [defaultBillingId, setDefaultBillingId] = useState(() =>
    findDefaultAddressId(customer.addresses, "billing")
  );
  const [saving, setSaving] = useState(false);
  const [metafieldDirty, setMetafieldDirty] = useState(false);
  const [metafieldSaving, setMetafieldSaving] = useState(false);
  const [addressEditor, setAddressEditor] =
    useState<AddressEditorState | null>(null);
  const [addressDraft, setAddressDraft] = useState<CustomerAddressDraft>(
    emptyCustomerAddressDraft
  );
  const [addressInitialDraft, setAddressInitialDraft] =
    useState<CustomerAddressDraft>(emptyCustomerAddressDraft);
  const [addressErrors, setAddressErrors] = useState<CustomerAddressErrors>(
    {}
  );
  const [addressSaving, setAddressSaving] = useState(false);
  const [deletingAddressId, setDeletingAddressId] = useState<string | null>(
    null
  );
  const [addressError, setAddressError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const addressDirty =
    addressEditor !== null && isFormDirty(addressInitialDraft, addressDraft);
  const addressBusy = addressSaving || deletingAddressId !== null;
  const addressLocked = addressEditor !== null || addressBusy;

  function updateField<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K]
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function applyRefreshedCustomer(
    fresh: CustomerDTO,
    context: AddressMutationContext = {}
  ) {
    setCurrentCustomer(fresh);
    const freshShipping = findDefaultAddressId(fresh.addresses, "shipping");
    const freshBilling = findDefaultAddressId(fresh.addresses, "billing");

    setDefaultShippingId((current) => {
      if (context.isDefaultShipping) return freshShipping;
      if (context.addressId && current === context.addressId) {
        return freshShipping;
      }
      if (
        current &&
        !fresh.addresses.some((address) => address.id === current)
      ) {
        return freshShipping;
      }
      return current;
    });
    setDefaultBillingId((current) => {
      if (context.isDefaultBilling) return freshBilling;
      if (context.addressId && current === context.addressId) {
        return freshBilling;
      }
      if (
        current &&
        !fresh.addresses.some((address) => address.id === current)
      ) {
        return freshBilling;
      }
      return current;
    });
  }

  async function requestClose() {
    if (saving) {
      return;
    }
    if (metafieldSaving) {
      setError(
        "Metafield changes are still saving. Wait for them to finish before closing."
      );
      return;
    }
    if (addressSaving) {
      setError(
        "Address changes are still saving. Wait for them to finish before closing."
      );
      return;
    }
    if (deletingAddressId) {
      setError(
        "The address deletion is still in progress. Wait for it to finish before closing."
      );
      return;
    }
    if (metafieldDirty) {
      const confirmed = await confirm({
        title:
          "Discard unsaved metafield changes and close the customer editor?",
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
    }
    if (addressDirty) {
      const confirmed = await confirm({
        title:
          "Discard unsaved address changes and close the customer editor?",
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
    }
    onClose();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) {
      return;
    }
    if (metafieldSaving) {
      setError(
        "Metafield changes are still saving. Wait for them to finish before saving the customer."
      );
      return;
    }
    if (addressSaving) {
      setError(
        "Address changes are still saving. Wait for them to finish before saving the customer."
      );
      return;
    }
    if (deletingAddressId) {
      setError(
        "An address deletion is still in progress. Wait for it to finish before saving the customer."
      );
      return;
    }
    if (metafieldDirty) {
      const confirmed = await confirm({
        title:
          "Unsaved metafield changes will be discarded if you save the customer now. Continue?",
        confirmLabel: "Continue",
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
    }
    if (addressDirty) {
      const confirmed = await confirm({
        title:
          "Unsaved address changes will be discarded if you save the customer now. Continue?",
        confirmLabel: "Continue",
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
    }

    let metadata: Metadata;
    try {
      metadata = parseMetadataJson(form.metadata);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Invalid metadata.");
      return;
    }

    const plan = buildCustomerSavePlan(
      currentCustomer,
      {
        email: form.email,
        firstName: form.firstName,
        lastName: form.lastName,
        companyName: form.companyName,
        phone: form.phone,
        metadata,
      },
      { shippingId: defaultShippingId, billingId: defaultBillingId }
    );

    setError(null);
    setSaving(true);

    try {
      if (Object.keys(plan.customer).length > 0) {
        await api.customers.update(currentCustomer.id, {
          ...plan.customer,
          updatedAt: currentCustomer.updatedAt,
        });
      }

      for (const update of plan.addresses) {
        await api.customers.addresses.update(
          currentCustomer.id,
          update.addressId,
          update.body
        );
      }

      await onSaved();
      onClose();
    } catch (cause) {
      try {
        await onSaved();
      } catch {
        // Keep the original save error when revalidation also fails.
      }
      setError(adminErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function beginAddressEdit(address?: CustomerAddressDTO) {
    if (addressLocked) {
      return;
    }
    if (addressDirty) {
      const confirmed = await confirm({
        title: "Discard unsaved address changes?",
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
    }
    const draft = customerAddressToDraft(address ?? null);
    setAddressDraft(draft);
    setAddressInitialDraft(draft);
    setAddressErrors({});
    setAddressError(null);
    setAddressEditor(
      address ? { mode: "edit", addressId: address.id } : { mode: "create" }
    );
  }

  async function cancelAddressEdit() {
    if (addressSaving) {
      return;
    }
    if (addressDirty) {
      const confirmed = await confirm({
        title: "Discard unsaved address changes?",
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
    }
    setAddressEditor(null);
    setAddressErrors({});
    setAddressError(null);
  }

  function updateAddressField<K extends keyof CustomerAddressDraft>(
    key: K,
    value: CustomerAddressDraft[K]
  ) {
    setAddressDraft((current) => ({ ...current, [key]: value }));
    const field = key as CustomerAddressField;
    setAddressErrors((current) => {
      if (!(field in current)) {
        return current;
      }
      const next = { ...current };
      delete next[field];
      return next;
    });
  }

  async function handleAddressSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!addressEditor || addressSaving) {
      return;
    }
    const errors = validateCustomerAddressDraft(addressDraft);
    setAddressErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }
    const payload: CustomerAddressRequest =
      buildCustomerAddressPayload(addressDraft);
    const addressId =
      addressEditor.mode === "edit" ? addressEditor.addressId : undefined;

    setAddressError(null);
    setAddressSaving(true);
    try {
      if (addressId) {
        await api.customers.addresses.update(
          currentCustomer.id,
          addressId,
          payload
        );
      } else {
        await api.customers.addresses.create(currentCustomer.id, payload);
      }
      const fresh = await api.customers.get(currentCustomer.id);
      applyRefreshedCustomer(fresh, {
        addressId,
        isDefaultShipping: payload.isDefaultShipping,
        isDefaultBilling: payload.isDefaultBilling,
      });
      setAddressEditor(null);
      setAddressErrors({});
      try {
        await onSaved();
      } catch {
        // The customer was refreshed; the list can revalidate later.
      }
    } catch (cause) {
      setAddressError(adminErrorMessage(cause));
    } finally {
      setAddressSaving(false);
    }
  }

  async function removeAddress(address: CustomerAddressDTO, index: number) {
    if (addressLocked) {
      return;
    }
    const label = formatCustomerAddressLabel(address, index);
    const confirmed = await confirm({
      title: `Delete ${label}?`,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) {
      return;
    }
    setAddressError(null);
    setDeletingAddressId(address.id);
    try {
      await api.customers.addresses.delete(currentCustomer.id, address.id);
      const fresh = await api.customers.get(currentCustomer.id);
      applyRefreshedCustomer(fresh, { addressId: address.id });
      try {
        await onSaved();
      } catch {
        // The customer was refreshed; the list can revalidate later.
      }
    } catch (cause) {
      setAddressError(adminErrorMessage(cause));
    } finally {
      setDeletingAddressId(null);
    }
  }

  return (
    <Drawer
      open
      onOpenChange={(open) => {
        if (!open) {
          void requestClose();
        }
      }}
      swipeDirection="right"
    >
      <DrawerContent
        style={
          {
            "--drawer-content-width": "min(28rem, 100vw)",
          } as CSSProperties
        }
      >
      <div className="flex min-h-0 flex-1 flex-col">
        <DrawerHeader className="space-y-1 border-b p-5 text-left">
          <DrawerTitle className="text-lg font-semibold">
            Edit customer
          </DrawerTitle>
          <DrawerDescription className="text-sm text-muted-foreground">
            Update the buyer record. Only changed fields are saved; empty
            fields are cleared.
          </DrawerDescription>
        </DrawerHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          <form id={formId} onSubmit={handleSubmit} className="space-y-4">
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor={`${titleId}-email`}
                className="text-muted-foreground"
              >
                Email
              </Label>
              <Input
                id={`${titleId}-email`}
                type="email"
                value={form.email}
                onChange={(event) => updateField("email", event.target.value)}
                maxLength={320}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor={`${titleId}-first-name`}
                className="text-muted-foreground"
              >
                First name
              </Label>
              <Input
                id={`${titleId}-first-name`}
                value={form.firstName}
                onChange={(event) =>
                  updateField("firstName", event.target.value)
                }
                maxLength={100}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor={`${titleId}-last-name`}
                className="text-muted-foreground"
              >
                Last name
              </Label>
              <Input
                id={`${titleId}-last-name`}
                value={form.lastName}
                onChange={(event) => updateField("lastName", event.target.value)}
                maxLength={100}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor={`${titleId}-company`}
                className="text-muted-foreground"
              >
                Company
              </Label>
              <Input
                id={`${titleId}-company`}
                value={form.companyName}
                onChange={(event) =>
                  updateField("companyName", event.target.value)
                }
                maxLength={200}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor={`${titleId}-phone`}
                className="text-muted-foreground"
              >
                Phone
              </Label>
              <Input
                id={`${titleId}-phone`}
                value={form.phone}
                onChange={(event) => updateField("phone", event.target.value)}
                maxLength={32}
              />
            </div>
            <MetadataField
              value={form.metadata}
              onChange={(value) => updateField("metadata", value)}
              disabled={saving}
            />
          </form>

          <MetafieldsEditor
            ownerType="customer"
            ownerId={customer.id}
            onDirtyChange={setMetafieldDirty}
            onSavingChange={setMetafieldSaving}
          />

          <section
            aria-labelledby={`${titleId}-addresses`}
            className="space-y-3 rounded-md border p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 id={`${titleId}-addresses`} className="text-sm font-medium">
                Addresses
              </h3>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void beginAddressEdit()}
                disabled={addressLocked}
              >
                <Plus className="h-3.5 w-3.5" /> Add address
              </Button>
            </div>

            {addressError ? (
              <p
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1.5 text-xs text-destructive"
              >
                {addressError}
              </p>
            ) : null}

            {currentCustomer.addresses.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No saved addresses yet. Add an address to use it as the
                customer&apos;s default shipping or billing address.
              </p>
            ) : (
              <ul className="divide-y rounded-md border">
                {currentCustomer.addresses.map((address, index) => {
                  const label = formatCustomerAddressLabel(address, index);
                  const deleting = deletingAddressId === address.id;
                  return (
                    <li
                      key={address.id}
                      className="flex items-start justify-between gap-2 px-3 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">{label}</p>
                        {(address.isDefaultShipping ||
                          address.isDefaultBilling) && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {address.isDefaultShipping ? (
                              <Badge
                                variant="secondary"
                                className="text-[10px] text-muted-foreground"
                              >
                                Default shipping
                              </Badge>
                            ) : null}
                            {address.isDefaultBilling ? (
                              <Badge
                                variant="secondary"
                                className="text-[10px] text-muted-foreground"
                              >
                                Default billing
                              </Badge>
                            ) : null}
                          </div>
                        )}
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => void beginAddressEdit(address)}
                          disabled={addressLocked}
                          className="text-muted-foreground hover:text-foreground disabled:opacity-40"
                          aria-label={`Edit ${label}`}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => void removeAddress(address, index)}
                          disabled={addressLocked}
                          className="text-muted-foreground hover:text-destructive disabled:opacity-40"
                          aria-label={`Delete ${label}`}
                        >
                          {deleting ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Trash2 className="h-4 w-4" />
                          )}
                        </Button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}

            {addressEditor ? (
              <form
                onSubmit={handleAddressSubmit}
                className="space-y-3 rounded-md border bg-muted/20 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-medium">
                    {addressEditor.mode === "create"
                      ? "New address"
                      : "Edit address"}
                  </h4>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {CUSTOMER_ADDRESS_FIELD_CONFIG.map((field) => {
                    const fieldId = `${formId}-${field.field}`;
                    return (
                      <div
                        key={field.field}
                        className={
                          field.field === "address1" ||
                          field.field === "address2"
                            ? "flex flex-col gap-1.5 text-sm sm:col-span-2"
                            : "flex flex-col gap-1.5 text-sm"
                        }
                      >
                        <Label
                          htmlFor={fieldId}
                          className="text-muted-foreground"
                        >
                          {field.label}
                          {field.required ? " *" : ""}
                        </Label>
                        <Input
                          id={fieldId}
                          value={addressDraft[field.field]}
                          onChange={(event) =>
                            updateAddressField(
                              field.field,
                              event.target.value
                            )
                          }
                          maxLength={field.maxLength}
                          disabled={addressSaving}
                          aria-invalid={
                            addressErrors[field.field] ? true : undefined
                          }
                          aria-describedby={
                            addressErrors[field.field]
                              ? `${formId}-${field.field}-error`
                              : undefined
                          }
                        />
                        {addressErrors[field.field] ? (
                          <span
                            id={`${formId}-${field.field}-error`}
                            role="alert"
                            className="text-xs text-destructive"
                          >
                            {addressErrors[field.field]}
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-4 text-sm">
                  <div className="inline-flex items-center gap-2">
                    <Checkbox
                      id={`${formId}-default-shipping`}
                      checked={addressDraft.isDefaultShipping}
                      onCheckedChange={(checked) =>
                        updateAddressField(
                          "isDefaultShipping",
                          checked === true
                        )
                      }
                      disabled={addressSaving}
                    />
                    <Label htmlFor={`${formId}-default-shipping`}>
                      Default shipping
                    </Label>
                  </div>
                  <div className="inline-flex items-center gap-2">
                    <Checkbox
                      id={`${formId}-default-billing`}
                      checked={addressDraft.isDefaultBilling}
                      onCheckedChange={(checked) =>
                        updateAddressField(
                          "isDefaultBilling",
                          checked === true
                        )
                      }
                      disabled={addressSaving}
                    />
                    <Label htmlFor={`${formId}-default-billing`}>
                      Default billing
                    </Label>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void cancelAddressEdit()}
                    disabled={addressSaving}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={
                      addressSaving ||
                      (addressEditor.mode === "edit" && !addressDirty)
                    }
                  >
                    {addressSaving
                      ? "Saving…"
                      : addressEditor.mode === "create"
                        ? "Add address"
                        : "Save address"}
                  </Button>
                </div>
              </form>
            ) : null}
          </section>

          <fieldset
            className="space-y-3 rounded-md border p-3"
            aria-describedby={`${titleId}-address-help`}
          >
            <legend className="px-1 text-sm font-medium">
              Default addresses
            </legend>
            <p
              id={`${titleId}-address-help`}
              className="text-xs text-muted-foreground"
            >
              {currentCustomer.addresses.length === 0
                ? "No saved addresses yet. Add an address above to select a default."
                : "Switching a default clears the previously selected address. New orders use these defaults."}
            </p>
            {currentCustomer.addresses.length > 0 ? (
              <div className="space-y-3">
                <div className="flex flex-col gap-1.5">
                  <Label
                    htmlFor={`${titleId}-default-shipping`}
                    className="text-muted-foreground"
                  >
                    Default shipping address
                  </Label>
                  <SelectField
                    id={`${titleId}-default-shipping`}
                    value={defaultShippingId}
                    onValueChange={setDefaultShippingId}
                    options={[
                      { value: "", label: "No default" },
                      ...currentCustomer.addresses.map((address, index) => ({
                        value: address.id,
                        label: formatCustomerAddressLabel(address, index),
                      })),
                    ]}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label
                    htmlFor={`${titleId}-default-billing`}
                    className="text-muted-foreground"
                  >
                    Default billing address
                  </Label>
                  <SelectField
                    id={`${titleId}-default-billing`}
                    value={defaultBillingId}
                    onValueChange={setDefaultBillingId}
                    options={[
                      { value: "", label: "No default" },
                      ...currentCustomer.addresses.map((address, index) => ({
                        value: address.id,
                        label: formatCustomerAddressLabel(address, index),
                      })),
                    ]}
                  />
                </div>
              </div>
            ) : null}
          </fieldset>

          <CustomerInsights customerId={customer.id} />

          <p className="text-sm">
            <span className="text-muted-foreground">
              Storefront account:{" "}
            </span>
            {currentCustomer.hasAccount ? "Yes" : "No"}
            <span className="ml-1 text-xs text-muted-foreground">
              (set by authentication, read-only here)
            </span>
          </p>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <DrawerFooter className="mx-0 mb-0 flex-row items-center justify-end rounded-none border-t bg-transparent p-5">
          <Button
            type="button"
            variant="outline"
            onClick={() => void requestClose()}
            disabled={
              saving ||
              metafieldSaving ||
              addressSaving ||
              deletingAddressId !== null
            }
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={
              saving ||
              metafieldSaving ||
              addressSaving ||
              deletingAddressId !== null
            }
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </DrawerFooter>
      </div>
      </DrawerContent>
    </Drawer>
  );
}
