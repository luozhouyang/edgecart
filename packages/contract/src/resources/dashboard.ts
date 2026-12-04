import type { DashboardResponse } from "../dto/dashboard";

export interface AdminDashboardResource {
  get(): Promise<DashboardResponse>;
}
