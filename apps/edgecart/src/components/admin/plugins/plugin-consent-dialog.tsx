import { CapabilityList } from "@/components/admin/plugins/plugin-status";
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
  readPluginManifest,
  useInstallPlugin,
} from "@/hooks/use-plugins";
import { adminErrorMessage } from "@/lib/admin/api";
import type { PluginReleaseDTO } from "@edgecart/contract";
import { Loader2 } from "lucide-react";
import { useId, useState } from "react";

function installFailureMessage<T>(error: T): string {
  const message = adminErrorMessage(error);
  const installationLimit =
    /(plugin|installation).*(limit|maximum)|(limit|maximum).*(plugin|installation)|too many plugins/i.test(
      message
    );
  if (installationLimit && !/uninstall a plugin/i.test(message)) {
    return `${message} Uninstall a plugin before installing another.`;
  }
  return message;
}

export function ConsentDialog({
  release,
  onClose,
}: {
  release: PluginReleaseDTO;
  onClose: () => void;
}) {
  const [accepted, setAccepted] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const { install, isInstalling, error: installError } = useInstallPlugin();
  const manifest = readPluginManifest(release);
  const consentId = useId();

  const mutationMessage = installError
    ? installFailureMessage(installError)
    : null;
  const visibleError = formError ?? mutationMessage;
  const capabilities = manifest?.capabilities ?? [];
  const allowedHosts = manifest?.allowedHosts ?? [];

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!manifest || !accepted || isInstalling) {
      return;
    }
    setFormError(null);
    try {
      await install({
        releaseId: release.id,
        trustHash: release.trustHash,
        grantedCapabilities: manifest.capabilities,
      });
      onClose();
    } catch (error) {
      setFormError(installFailureMessage(error));
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isInstalling) {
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
            Install {manifest?.name ?? release.pluginId}
          </DialogTitle>
          <DialogDescription>
            Version {release.version} · confirm the trust contract below
            before installing.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1">
          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Trust hash
            </h3>
            <code className="block rounded-md bg-muted px-2.5 py-1.5 font-mono text-xs break-all">
              {release.trustHash}
            </code>
            <p className="text-xs text-muted-foreground">
              Confirm this hash matches what the publisher announced. A
              different manifest produces a different hash.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Capabilities requested
            </h3>
            <CapabilityList
              capabilities={capabilities}
              label="Requested capabilities"
            />
            <p className="text-xs text-muted-foreground">
              All declared capabilities are granted together; partial grants
              are not supported.
            </p>
          </section>

          {allowedHosts.length > 0 && (
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Allowed hosts
              </h3>
              <p className="font-mono text-xs break-all">
                {allowedHosts.join(", ")}
              </p>
            </section>
          )}

          {!manifest && (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              This release has an invalid manifest and cannot be installed.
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
            disabled={isInstalling}
            className="mt-0.5"
          />
          <Label htmlFor={consentId} className="font-normal leading-snug">
            I understand this plugin can access the listed capabilities.
          </Label>
        </div>

        {visibleError && (
          <p role="alert" className="text-sm text-destructive">
            {visibleError}
          </p>
        )}

        <DialogFooter className="mx-0 mb-0 flex-row justify-end gap-2 rounded-none border-t bg-transparent p-0">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isInstalling}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!accepted || isInstalling || !manifest}
          >
            {isInstalling && (
              <Loader2 className="animate-spin" aria-hidden="true" />
            )}
            {isInstalling ? "Installing…" : "Install plugin"}
          </Button>
        </DialogFooter>
      </form>
      </DialogContent>
    </Dialog>
  );
}
