import { useConfirm } from "@/components/common/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  useDiscardThemeDraft,
  useSaveThemeTemplates,
  type ThemeInstallation,
  type ThemeRelease,
} from "@/hooks/use-themes";
import { adminErrorMessage } from "@/lib/admin/api";
import {
  parseTemplateDraft,
  themeTemplateDraft,
  themeTemplateSaveKeys,
  themeTemplateSummaries,
  type ThemeTemplateSummary,
} from "@/lib/theme/admin-ui";
import { useId, useState } from "react";

function initialTemplateDrafts(
  summaries: ThemeTemplateSummary[]
): Record<string, string> {
  const drafts: Record<string, string> = {};
  for (const summary of summaries) {
    drafts[summary.key] = themeTemplateDraft(summary.value);
  }
  return drafts;
}

export function ThemeTemplatesSection({
  installation,
  release,
}: {
  installation: ThemeInstallation;
  release: ThemeRelease | null;
}) {
  const summaries = themeTemplateSummaries(
    release?.templates ?? null,
    installation.templateOverrides,
    installation.draftTemplateOverrides
  );
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    initialTemplateDrafts(summaries)
  );
  const [initialDrafts, setInitialDrafts] = useState<Record<string, string>>(
    () => initialTemplateDrafts(summaries)
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const { saveThemeTemplates, isSavingTemplates } = useSaveThemeTemplates();
  const { discardThemeDraft, isDiscardingDraft } = useDiscardThemeDraft();
  const confirm = useConfirm();
  const baseId = useId();
  const draftKeys = Object.keys(installation.draftTemplateOverrides ?? {});

  function setDraft(key: string, value: string) {
    setSavedMessage(null);
    setFormError(null);
    setDrafts((current) => ({ ...current, [key]: value }));
  }

  async function save(mode: "draft" | "publish") {
    if (isSavingTemplates || isDiscardingDraft) return;
    setFormError(null);
    setSavedMessage(null);

    const templates: Record<string, unknown> = {};
    const keysToSave = new Set(
      themeTemplateSaveKeys({
        keys: summaries.map((summary) => summary.key),
        drafts,
        initialDrafts,
        draftKeys,
        mode,
      })
    );
    for (const summary of summaries) {
      if (!keysToSave.has(summary.key)) continue;
      const draft = drafts[summary.key] ?? "";
      const parsed = parseTemplateDraft(draft);
      if (!parsed.ok) {
        setFormError(`${summary.key}: ${parsed.error}`);
        return;
      }
      templates[summary.key] = parsed.value;
    }

    if (Object.keys(templates).length === 0) {
      setSavedMessage(
        mode === "draft"
          ? "No template changes to save."
          : "No template changes to publish."
      );
      return;
    }

    try {
      await saveThemeTemplates({
        installationId: installation.id,
        templates,
        mode,
      });
      setInitialDrafts((current) => {
        const next = { ...current };
        for (const key of Object.keys(templates)) {
          next[key] = drafts[key] ?? "";
        }
        return next;
      });
      setSavedMessage(
        mode === "draft"
          ? "Template draft saved. It is not visible on the storefront."
          : "Template overrides published. The storefront is updated."
      );
    } catch (error) {
      setFormError(adminErrorMessage(error));
    }
  }

  async function discard() {
    if (isSavingTemplates || isDiscardingDraft) return;
    const hasSettingsDraft = Boolean(installation.draftSettings);
    const message = hasSettingsDraft
      ? "Discard all template drafts and settings drafts? This cannot be undone."
      : "Discard all template drafts? This cannot be undone.";
    const confirmed = await confirm({
      title: "Discard draft?",
      description: message,
      confirmLabel: "Discard",
      destructive: true,
    });
    if (!confirmed) return;
    setFormError(null);
    setSavedMessage(null);
    try {
      await discardThemeDraft(installation.id);
      const publishedSummaries = themeTemplateSummaries(
        release?.templates ?? null,
        installation.templateOverrides,
        null
      );
      const nextDrafts = initialTemplateDrafts(publishedSummaries);
      setDrafts(nextDrafts);
      setInitialDrafts(nextDrafts);
      setSavedMessage("Draft discarded.");
    } catch (error) {
      setFormError(adminErrorMessage(error));
    }
  }

  async function publishAll() {
    if (draftKeys.length > 0) {
      const confirmed = await confirm({
        title: "Publish drafts?",
        description: `Publish ${draftKeys.length} saved draft template(s) to the storefront?`,
        confirmLabel: "Publish",
      });
      if (!confirmed) {
        return;
      }
    }
    await save("publish");
  }

  return (
    <Card>
      <CardContent className="space-y-4 pt-4">
        <div className="space-y-4">
          {summaries.map((summary) => {
            const id = `${baseId}-${summary.key}`;
            return (
              <div key={summary.key} className="rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">
                    <span className="font-mono">{summary.key}</span>
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    {summary.source === "draft"
                      ? "Draft"
                      : summary.source === "override"
                        ? "Override"
                        : summary.source === "release"
                          ? "Release template"
                          : "Not declared"}
                  </span>
                </div>

                {summary.sections.length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    No sections in this template.
                  </p>
                ) : (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {summary.sections.map((section) => (
                      <li
                        key={section.id}
                        className="rounded-full border bg-muted/40 px-2 py-0.5 text-xs"
                      >
                        <span className="font-mono">{section.id}</span> ·{" "}
                        <span className="font-mono">{section.type}</span> ·{" "}
                        {section.zone}
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-3 space-y-1.5">
                  <Label htmlFor={id}>Override JSON</Label>
                  <Textarea
                    id={id}
                    value={drafts[summary.key] ?? ""}
                    onChange={(event) =>
                      setDraft(summary.key, event.target.value)
                    }
                    rows={6}
                    disabled={isSavingTemplates}
                    spellCheck={false}
                    className="resize-y font-mono text-xs"
                  />
                </div>
              </div>
            );
          })}
        </div>

        {formError && (
          <p role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}

        {savedMessage && (
          <p
            role="status"
            className="text-xs text-emerald-700 dark:text-emerald-300"
          >
            {savedMessage}
          </p>
        )}

        {draftKeys.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Publish promotes all {draftKeys.length} saved template draft(s).
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => save("draft")}
            disabled={isSavingTemplates || isDiscardingDraft}
          >
            Save draft
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => void publishAll()}
            disabled={isSavingTemplates || isDiscardingDraft}
          >
            {draftKeys.length > 0 ? "Publish all drafts" : "Publish"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={discard}
            disabled={isSavingTemplates || isDiscardingDraft}
          >
            Discard draft
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
