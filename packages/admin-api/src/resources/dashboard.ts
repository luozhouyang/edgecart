import type {
  AdminDashboardResource,
  DashboardResponse,
} from "@edgecart/contract";
import type { AdminRequest } from "../client";

export function createDashboardResource(
  request: AdminRequest
): AdminDashboardResource {
  return {
    async get() {
      return await request<DashboardResponse>("/dashboard");
    },
  };
}
