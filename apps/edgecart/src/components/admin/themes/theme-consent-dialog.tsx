import { CapabilityList } from "@/components/admin/themes/theme-badges";
import { formatBytes } from "@/components/admin/themes/theme-format";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  readThemeManifest,
  useConsentTheme,
  type ThemeRelease,
} from "@/hooks/use-themes";
import { adminErrorMessage } from "@/lib/admin/api";
import type { ThemeValidationReport } from "@edgecart/theme-package";
import { Loader2 } from "lucide-react";
import { useId, useState } from "react";

export function ConsentDialog({
  release,
  installationId,
  summary,
  onClose,
}: {
  release: ThemeRelease;
  installationId: string;
  summary?: ThemeValidationReport["summary"] | null;
  onClose: () => void;
}) {
  const [accepted, setAccepted] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const { consentTheme, isConsenting } = useConsentTheme();
  const manifest = readThemeManifest(release);
  const consentId = useId();

  const capabilities = manifest?.capabilities ?? [];
  const slots = manifest?.slots ?? [];

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accepted || isConsenting) {
      return;
    }
    setFormError(null);
    try {
      await consentTheme(installationId);
      onClose();
    } catch (error) {
      setFormError(adminErrorMessage(error));
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isConsenting) {
          onClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="max-w-[calc(100vw-2rem)] p-6 sm:max-w-[34rem]"
      >
      <form onSubmit={onSubmit} className="space-y-4">
        <DialogHeader className="space-y-1">
          <DialogTitle className="text-lg font-semibold">
            Install {manifest?.name ?? release.themeId}
          </DialogTitle>
          <DialogDescription>
            Version {release.version} · confirm the theme contract before
            activating it.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1">
          <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Publisher</dt>
            <dd>{manifest?.publisher?.name ?? "Unknown publisher"}</dd>
            <dt className="text-muted-foreground">Version</dt>
            <dd>{release.version}</dd>
            <dt className="text-muted-foreground">Runtime</dt>
            <dd>{manifest?.runtime ?? "unknown"}</dd>
            <dt className="text-muted-foreground">License</dt>
            <dd>{manifest?.license ?? "Not declared"}</dd>
            <dt className="text-muted-foreground">Theme id</dt>
            <dd className="font-mono text-xs">{release.themeId}</dd>
          </dl>

          {summary ? (
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Package
              </h3>
              <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-muted-foreground">Files</dt>
                <dd>{summary.files}</dd>
                <dt className="text-muted-foreground">Size</dt>
                <dd>{formatBytes(summary.bytes)}</dd>
                <dt className="text-muted-foreground">Templates</dt>
                <dd>{summary.templates}</dd>
                <dt className="text-muted-foreground">Sections</dt>
                <dd>{summary.sections}</dd>
                <dt className="text-muted-foreground">Assets</dt>
                <dd>{summary.assets}</dd>
              </dl>
            </section>
          ) : null}

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Hashes
            </h3>
            <dl className="space-y-1 text-xs">
              <div>
                <dt className="text-muted-foreground">Trust hash</dt>
                <dd className="font-mono break-all">{release.trustHash}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Manifest hash</dt>
                <dd className="font-mono break-all">{release.manifestHash}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Bundle hash</dt>
                <dd className="font-mono break-all">{release.bundleHash}</dd>
              </div>
            </dl>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Capabilities
            </h3>
            <CapabilityList items={capabilities} label="Capabilities" />
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Slots
            </h3>
            <CapabilityList items={slots} label="Slots" />
          </section>

          {!manifest && (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              This release has an invalid manifest. Consent cannot be recorded
              until the package is fixed.
            </p>
          )}
        </div>

        <div className="flex items-start gap-2 text-sm">
          <Checkbox
            id={consentId}
            checked={accepted}
            onCheckedChange={(checked) => {
              setAccepted(checked);
              setFormError(null);
            }}
            disabled={isConsenting}
            className="mt-0.5"
          />
          <Label htmlFor={consentId} className="font-normal leading-snug">
            I understand this theme &mdash; and any installed plugins it
            renders &mdash; will run on this storefront.
          </Label>
        </div>

        {formError && (
          <p role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}

        <DialogFooter className="mx-0 mb-0 flex-row justify-end gap-2 rounded-none border-t bg-transparent p-0">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isConsenting}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={!accepted || isConsenting || !manifest}>
            {isConsenting && (
              <Loader2 className="animate-spin" aria-hidden="true" />
            )}
            {isConsenting ? "Recording…" : "Accept & install"}
          </Button>
        </DialogFooter>
      </form>
      </DialogContent>
    </Dialog>
  );
}
