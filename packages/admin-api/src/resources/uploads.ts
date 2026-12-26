import type {
  AdminUploadsResource,
  UploadCleanupResultDTO,
  UploadObjectListResponse,
} from "@edgecart/contract";
import type { AdminRequest } from "../client";

export function createUploadsResource(
  request: AdminRequest
): AdminUploadsResource {
  return {
    async listObjects() {
      return await request<UploadObjectListResponse>("/uploads/objects");
    },

    async cleanup() {
      const body = await request<{ cleanup: UploadCleanupResultDTO }>(
        "/uploads/cleanup",
        { method: "POST" }
      );
      return body.cleanup;
    },
  };
}
