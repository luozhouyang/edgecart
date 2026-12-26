import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import { isFormDirty } from "@/lib/admin/form-dirty";
import {
  buildRules,
  newGroup,
  rulesToEditor,
  type EditorGroup,
} from "@/lib/admin/customer-segment-editor";
import type {
  CustomerSegmentDTO,
  CustomerSegmentPreviewCustomerDTO,
  CustomerSegmentRules,
} from "@edgecart/contract";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import { GroupEditor } from "@/components/admin/customers/segment-group-editor";

export function SegmentDialog({
  segment,
  onClose,
  onSaved,
}: {
  segment: CustomerSegmentDTO | null;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const confirm = useConfirm();
  const { api } = useAdminApi();
  const previewRequestId = useRef(0);
  const titleId = useId();
  const [initialValues] = useState(() => ({
    name: segment?.name ?? "",
    description: segment?.description ?? "",
    root: segment ? rulesToEditor(segment.rules) : newGroup(),
  }));
  const [name, setName] = useState(initialValues.name);
  const [description, setDescription] = useState(initialValues.description);
  const [root, setRoot] = useState<EditorGroup>(initialValues.root);
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const [previewSample, setPreviewSample] = useState<
    CustomerSegmentPreviewCustomerDTO[]
  >([]);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = isFormDirty(initialValues, { name, description, root });

  useEffect(() => {
    return () => {
      previewRequestId.current += 1;
    };
  }, []);

  const preview = useMemo(() => {
    try {
      return {
        json: JSON.stringify(buildRules(root), null, 2),
        error: null as string | null,
      };
    } catch (cause) {
      return {
        json: "",
        error:
          cause instanceof Error ? cause.message : "Invalid segment rules.",
      };
    }
  }, [root]);

  function updateRoot(next: EditorGroup) {
    previewRequestId.current += 1;
    setRoot(next);
    setPreviewCount(null);
    setPreviewSample([]);
    setPreviewError(null);
    setPreviewing(false);
  }

  async function requestClose() {
    if (saving) {
      return;
    }
    if (dirty) {
      const confirmed = await confirm({
        title: "Discard unsaved changes and close the segment editor?",
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
    }
    onClose();
  }

  async function handlePreview() {
    const requestId = previewRequestId.current + 1;
    previewRequestId.current = requestId;
    let rules: CustomerSegmentRules;
    try {
      rules = buildRules(root);
    } catch (cause) {
      setPreviewing(false);
      setPreviewError(
        cause instanceof Error ? cause.message : "Invalid segment rules."
      );
      setPreviewCount(null);
      setPreviewSample([]);
      return;
    }
    setPreviewError(null);
    setPreviewing(true);
    try {
      if (!api) throw new Error("Select a store first.");
      const result = await api.customerSegments.preview(rules);
      if (requestId !== previewRequestId.current) return;
      setPreviewCount(result.count);
      setPreviewSample(result.sample ?? []);
    } catch (cause) {
      if (requestId !== previewRequestId.current) return;
      setPreviewCount(null);
      setPreviewSample([]);
      setPreviewError(adminErrorMessage(cause));
    } finally {
      if (requestId === previewRequestId.current) {
        setPreviewing(false);
      }
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Segment name is required.");
      return;
    }
    let rules: CustomerSegmentRules;
    try {
      rules = buildRules(root);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Invalid segment rules."
      );
      return;
    }

    setError(null);
    setSaving(true);
    try {
      const body = {
        name: trimmedName,
        description:
          description.trim().length > 0 ? description.trim() : null,
        rules,
      };
      if (!api) throw new Error("Select a store first.");
      if (segment) {
        await api.customerSegments.update(segment.id, body);
      } else {
        await api.customerSegments.create(body);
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
            "--drawer-content-width": "min(56rem, 100vw)",
          } as CSSProperties
        }
      >
      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <DrawerHeader className="space-y-1 border-b p-5 text-left">
          <DrawerTitle className="text-lg font-semibold">
            {segment ? "Edit customer segment" : "New customer segment"}
          </DrawerTitle>
          <DrawerDescription className="text-sm text-muted-foreground">
            Compose nested AND/OR rule groups. Rules are validated locally and
            again on the server.
          </DrawerDescription>
        </DrawerHeader>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="space-y-4">
              <div className="flex flex-col gap-1.5">
                <Label
                  htmlFor={`${titleId}-name`}
                  className="text-muted-foreground"
                >
                  Name
                </Label>
                <Input
                  id={`${titleId}-name`}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  required
                  maxLength={120}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label
                  htmlFor={`${titleId}-description`}
                  className="text-muted-foreground"
                >
                  Description
                </Label>
                <Textarea
                  id={`${titleId}-description`}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  maxLength={2000}
                  rows={2}
                />
              </div>

              <div className="space-y-2">
                <div className="text-sm font-medium">Rules</div>
                <GroupEditor
                  group={root}
                  depth={0}
                  onChange={updateRoot}
                />
              </div>
            </div>

            <aside className="space-y-4">
              <Card size="sm" className="gap-2 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">JSON preview</span>
                </div>
                {preview.error ? (
                  <p className="text-xs text-destructive">{preview.error}</p>
                ) : (
                  <pre className="max-h-64 overflow-auto rounded bg-muted/50 p-2 text-xs">
                    {preview.json}
                  </pre>
                )}
              </Card>

              <Card size="sm" className="gap-2 p-3">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() => void handlePreview()}
                  disabled={previewing || preview.error !== null}
                >
                  {previewing ? "Previewing…" : "Preview matching count"}
                </Button>
                {previewError ? (
                  <p className="text-xs text-destructive">{previewError}</p>
                ) : previewCount !== null ? (
                  <div className="space-y-2">
                    <p className="text-sm">
                      <span className="font-semibold">{previewCount}</span>{" "}
                      matching customer{previewCount === 1 ? "" : "s"}
                    </p>
                    {previewSample.length > 0 ? (
                      <ul className="space-y-1 text-xs text-muted-foreground">
                        {previewSample.map((customer) => {
                          const name = [customer.firstName, customer.lastName]
                            .filter(Boolean)
                            .join(" ");
                          return (
                            <li key={customer.id} className="truncate">
                              <span className="text-foreground">
                                {name || customer.email || customer.id}
                              </span>
                              {name && customer.email
                                ? ` · ${customer.email}`
                                : ""}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    {previewCount > previewSample.length ? (
                      <p className="text-xs text-muted-foreground">
                        Showing first {previewSample.length} of {previewCount}.
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Count customers and show a sample of the first 10 matches.
                  </p>
                )}
              </Card>
            </aside>
          </div>
        </div>

        {error ? (
          <div className="mx-5 mb-3">
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        <DrawerFooter className="mx-0 mb-0 flex-row items-center justify-end rounded-none border-t bg-transparent p-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => void requestClose()}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={saving || preview.error !== null}>
            {saving ? "Saving…" : segment ? "Save changes" : "Create segment"}
          </Button>
        </DrawerFooter>
      </form>
      </DrawerContent>
    </Drawer>
  );
}
