import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirm } from "@/components/common/confirm-dialog";
import { adminErrorMessage } from "@/lib/admin/api";
import type { CreateCustomerRequest } from "@edgecart/contract";
import { useId, useState, type FormEvent } from "react";

export function CustomerCreateDialog({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (input: CreateCustomerRequest) => Promise<void>;
}) {
  const confirm = useConfirm();
  const idPrefix = useId();
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty =
    email.length > 0 || firstName.length > 0 || lastName.length > 0;

  async function requestClose() {
    if (saving) return;
    if (dirty) {
      const confirmed = await confirm({
        title: "Discard unsaved changes and close?",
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
    if (saving) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Email is required.");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onCreate({
        email: trimmedEmail,
        ...(firstName.trim() ? { firstName: firstName.trim() } : {}),
        ...(lastName.trim() ? { lastName: lastName.trim() } : {}),
      });
      onClose();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          void requestClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="max-h-[min(40rem,calc(100dvh-2rem))] w-[min(28rem,calc(100vw-2rem))] max-w-[min(28rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0 sm:max-w-[min(28rem,calc(100vw-2rem))]"
      >
        <form onSubmit={handleSubmit} className="flex flex-col">
          <DialogHeader className="border-b p-5 text-left">
            <DialogTitle className="text-base font-semibold">
              New customer
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 p-5">
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor={`${idPrefix}-email`}
                className="text-muted-foreground"
              >
                Email
              </Label>
              <Input
                id={`${idPrefix}-email`}
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                autoFocus
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor={`${idPrefix}-first-name`}
                className="text-muted-foreground"
              >
                First name
              </Label>
              <Input
                id={`${idPrefix}-first-name`}
                value={firstName}
                onChange={(event) => setFirstName(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor={`${idPrefix}-last-name`}
                className="text-muted-foreground"
              >
                Last name
              </Label>
              <Input
                id={`${idPrefix}-last-name`}
                value={lastName}
                onChange={(event) => setLastName(event.target.value)}
              />
            </div>
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>
          <DialogFooter className="mx-0 mb-0 justify-end rounded-none border-t bg-transparent p-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => void requestClose()}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Creating…" : "Create customer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
