import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { MarketplaceReleasePreflight } from "@edgecart/marketplace-contract";
import { Loader2 } from "lucide-react";

export function ConsentPanel({
  title,
  preflight,
  busy,
  onCancel,
  onConfirm,
}: {
  title: string;
  preflight: MarketplaceReleasePreflight;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const release = preflight.release;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onCancel();
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="max-h-[90vh] max-w-2xl overflow-y-auto sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Review what this release can do before granting consent.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">Plugin</dt>
              <dd className="font-mono text-xs">{release.plugin_id}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Version</dt>
              <dd>{release.version}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Publisher</dt>
              <dd>{release.publisher.name}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Trust hash</dt>
              <dd className="break-all font-mono text-xs">
                {release.trust_hash}
              </dd>
            </div>
          </dl>

          <div>
            <h3 className="text-sm font-medium">Capabilities</h3>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {release.manifest.capabilities.map((capability) => (
                <li key={capability} className="font-mono text-xs">
                  {capability}
                </li>
              ))}
            </ul>
          </div>

          {release.manifest.allowedHosts &&
            release.manifest.allowedHosts.length > 0 && (
              <div>
                <h3 className="text-sm font-medium">Allowed hosts</h3>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                  {release.manifest.allowedHosts.map((host) => (
                    <li key={host} className="font-mono text-xs">
                      {host}
                    </li>
                  ))}
                </ul>
              </div>
            )}

          <div>
            <h3 className="text-sm font-medium">Scan</h3>
            <p className="text-sm text-muted-foreground">
              {release.attestation.payload.scan.verdict === "warn"
                ? "Scan completed with warnings."
                : "Scan passed."}{" "}
              Ruleset {release.attestation.payload.scan.ruleset}.
            </p>
          </div>

        </div>
        <DialogFooter className="mx-0 mb-0 flex-row justify-end gap-2 rounded-none border-t bg-transparent p-0">
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button type="button" onClick={() => void onConfirm()} disabled={busy}>
            {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
