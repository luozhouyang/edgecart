import { ConsentDialog } from "@/components/admin/themes/theme-consent-dialog";
import { formatBytes } from "@/components/admin/themes/theme-format";
import { ValidationReport } from "@/components/admin/themes/theme-validation-report";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  useInstallTheme,
  useUploadTheme,
  type ThemeRelease,
  type UploadThemeResult,
} from "@/hooks/use-themes";
import { adminErrorMessage } from "@/lib/admin/api";
import type { ThemeValidationReport } from "@edgecart/theme-package";
import { Loader2, UploadCloud } from "lucide-react";
import { useId, useRef, useState } from "react";

export function ThemeUploadPanel() {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<UploadThemeResult | null>(null);
  const [consent, setConsent] = useState<{
    installationId: string;
    release: ThemeRelease;
    summary: ThemeValidationReport["summary"] | null;
  } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const { uploadTheme, isUploading } = useUploadTheme();
  const { installTheme, isInstalling } = useInstallTheme();

  function onFileChange(next: File | null) {
    setFile(next);
    setResult(null);
    setUploadError(null);
    setInstallError(null);
  }

  async function onUpload() {
    if (!file || isUploading) {
      return;
    }
    setUploadError(null);
    setInstallError(null);
    try {
      const next = await uploadTheme(file);
      setResult(next);
    } catch (error) {
      setResult(null);
      setUploadError(adminErrorMessage(error));
    }
  }

  async function onInstall() {
    if (!result?.release || isInstalling) {
      return;
    }
    setInstallError(null);
    try {
      const installation = await installTheme(result.release.id);
      setConsent({
        installationId: installation.id,
        release: result.release,
        summary: result.report.summary,
      });
    } catch (error) {
      setInstallError(adminErrorMessage(error));
    }
  }

  function finishConsent() {
    setConsent(null);
    setResult(null);
    setFile(null);
    if (inputRef.current) {
      inputRef.current.value = "";
    }
  }

  return (
    <Card>
      <CardContent className="space-y-4 pt-4">
        <div className="space-y-1.5">
          <Label htmlFor={inputId}>Theme package (.zip)</Label>
          <Input
            id={inputId}
            ref={inputRef}
            type="file"
            accept=".zip,application/zip"
            disabled={isUploading || isInstalling}
            onChange={(event) => {
              onFileChange(event.target.files?.[0] ?? null);
            }}
          />
          <p className="text-xs text-muted-foreground">
            The archive must contain a valid theme.json, templates and assets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            onClick={onUpload}
            disabled={!file || isUploading || isInstalling}
          >
            {isUploading ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <UploadCloud aria-hidden="true" />
            )}
            {isUploading ? "Uploading…" : "Upload & validate"}
          </Button>
          {file && (
            <p className="text-xs text-muted-foreground">
              {file.name} · {formatBytes(file.size)}
            </p>
          )}
        </div>

        {uploadError && (
          <p role="alert" className="text-sm text-destructive">
            {uploadError}
          </p>
        )}

        {result && (
          <div className="space-y-3">
            <ValidationReport report={result.report} />

            {result.report.ok && result.release && (
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  onClick={onInstall}
                  disabled={isInstalling}
                >
                  {isInstalling && (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  )}
                  Install {result.release.version}
                </Button>
                {installError && (
                  <p role="alert" className="text-sm text-destructive">
                    {installError}
                  </p>
                )}
              </div>
            )}

            {result.report.ok && !result.release && (
              <p role="alert" className="text-sm text-destructive">
                The package passed validation but no release was returned, so
                it cannot be installed.
              </p>
            )}
          </div>
        )}
      </CardContent>

      {consent && (
        <ConsentDialog
          release={consent.release}
          installationId={consent.installationId}
          summary={consent.summary}
          onClose={finishConsent}
        />
      )}
    </Card>
  );
}
