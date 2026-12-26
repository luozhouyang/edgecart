import type {
  AdminThemesResource,
  ThemeCatalogDTO,
  ThemeInstallationDTO,
  ThemePreviewDTO,
  ThemeReleaseDTO,
  ThemeSettingsRequest,
  ThemeTemplatesRequest,
  ThemeUploadDTO,
} from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment } from "./_query";

interface ThemeInstallationEnvelope {
  installation: ThemeInstallationDTO;
}

interface ThemeUploadEnvelope<TReport> {
  release?: ThemeReleaseDTO | null;
  report?: TReport;
}

function themePath(installationId: string): string {
  return `/themes/${segment(installationId)}`;
}

export function createThemesResource(
  request: AdminRequest
): AdminThemesResource {
  return {
    async list() {
      return await request<ThemeCatalogDTO>("/themes");
    },

    async upload<TReport = unknown>(bytes: ArrayBuffer) {
      const body = await request<ThemeUploadEnvelope<TReport>>(
        "/themes/upload",
        {
          method: "POST",
          rawBody: bytes,
          headers: { "Content-Type": "application/zip" },
          allowStatuses: [422],
        }
      );
      return {
        release: body.release ?? null,
        report: body.report as TReport,
      } as ThemeUploadDTO<TReport>;
    },

    async install(releaseId: string) {
      const body = await request<ThemeInstallationEnvelope>(
        `${themePath(releaseId)}/install`,
        { method: "POST" }
      );
      return body.installation;
    },

    async consent(installationId: string) {
      await request<{ ok?: boolean }>(`${themePath(installationId)}/consent`, {
        method: "POST",
      });
    },

    async upgrade(installationId: string, releaseId: string) {
      const body = await request<ThemeInstallationEnvelope>(
        `${themePath(installationId)}/upgrade`,
        { method: "POST", body: { releaseId } }
      );
      return body.installation;
    },

    async rollback(installationId: string) {
      const body = await request<ThemeInstallationEnvelope>(
        `${themePath(installationId)}/rollback`,
        { method: "POST" }
      );
      return body.installation;
    },

    async activate(installationId: string) {
      await request<{ ok?: boolean }>(`${themePath(installationId)}/activate`, {
        method: "POST",
      });
    },

    async deactivate(installationId: string) {
      await request<{ ok?: boolean }>(
        `${themePath(installationId)}/deactivate`,
        { method: "POST" }
      );
    },

    async uninstall(installationId: string) {
      await request<{ ok?: boolean }>(themePath(installationId), {
        method: "DELETE",
      });
    },

    async updateSettings(
      installationId: string,
      input: ThemeSettingsRequest
    ) {
      const body = await request<ThemeInstallationEnvelope>(
        `${themePath(installationId)}/settings`,
        { method: "PATCH", body: input }
      );
      return body.installation;
    },

    async publishTemplates(
      installationId: string,
      input: ThemeTemplatesRequest
    ) {
      const body = await request<ThemeInstallationEnvelope>(
        `${themePath(installationId)}/templates`,
        { method: "PUT", body: input }
      );
      return body.installation;
    },

    async discardDraft(installationId: string) {
      const body = await request<ThemeInstallationEnvelope>(
        `${themePath(installationId)}/draft`,
        { method: "DELETE" }
      );
      return body.installation;
    },

    async preview(installationId: string, mode: "published" | "draft" = "published") {
      const suffix = mode === "draft" ? "?mode=draft" : "";
      return await request<ThemePreviewDTO>(
        `${themePath(installationId)}/preview${suffix}`,
        { method: "POST" }
      );
    },
  };
}
