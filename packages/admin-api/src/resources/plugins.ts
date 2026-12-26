import type {
  AdminPluginsResource,
  InstallPluginRequest,
  PluginAdminActionRequest,
  PluginAdminQueryDTO,
  PluginCatalogDTO,
  PluginInstallationDTO,
  PluginInvocationDTO,
  PluginSettings,
} from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

interface PluginInstallationEnvelope {
  pluginInstallation: PluginInstallationDTO;
}

interface PluginCatalogEnvelope {
  pluginReleases: PluginCatalogDTO["pluginReleases"];
  pluginInstallations: PluginCatalogDTO["pluginInstallations"];
}

interface PluginInvocationsEnvelope {
  pluginInvocations: PluginInvocationDTO[];
}

interface PluginAdminEnvelope<T> {
  pluginAdmin: T;
}

function installPath(id: string): string {
  return `/plugins/installs/${segment(id)}`;
}

export function createPluginsResource(
  request: AdminRequest
): AdminPluginsResource {
  return {
    async list() {
      const body = await request<PluginCatalogEnvelope>("/plugins");
      return {
        pluginReleases: body.pluginReleases,
        pluginInstallations: body.pluginInstallations,
      };
    },

    async install(input: InstallPluginRequest) {
      const body = await request<PluginInstallationEnvelope>(
        "/plugins/installs",
        { method: "POST", body: input }
      );
      return body.pluginInstallation;
    },

    async getInstallation(id: string) {
      const body = await request<PluginInstallationEnvelope>(installPath(id));
      return body.pluginInstallation;
    },

    async setEnabled(id: string, enabled: boolean) {
      const body = await request<PluginInstallationEnvelope>(
        `${installPath(id)}/${enabled ? "enable" : "disable"}`,
        { method: "POST" }
      );
      return body.pluginInstallation;
    },

    async updateSettings(id: string, settings: PluginSettings) {
      const body = await request<PluginInstallationEnvelope>(installPath(id), {
        method: "PATCH",
        body: { settings },
      });
      return body.pluginInstallation;
    },

    async uninstall(id: string) {
      const body = await request<PluginInstallationEnvelope>(installPath(id), {
        method: "DELETE",
      });
      return body.pluginInstallation;
    },

    async listInvocations(id: string, limit = 50) {
      const body = await request<PluginInvocationsEnvelope>(
        withQuery(`${installPath(id)}/invocations`, { limit })
      );
      return body.pluginInvocations;
    },

    admin: {
      async page<T = unknown>(
        installId: string,
        page: string,
        query?: PluginAdminQueryDTO
      ) {
        const body = await request<PluginAdminEnvelope<T>>(
          `${installPath(installId)}/admin/page`,
          { method: "POST", body: { type: "page_load", page, query } }
        );
        return body.pluginAdmin;
      },

      async action<T = unknown>(
        installId: string,
        input: PluginAdminActionRequest
      ) {
        const body = await request<PluginAdminEnvelope<T>>(
          `${installPath(installId)}/admin/action`,
          { method: "POST", body: input }
        );
        return body.pluginAdmin;
      },
    },
  };
}
