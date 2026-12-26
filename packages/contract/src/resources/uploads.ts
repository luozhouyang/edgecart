export interface UploadObjectDTO {
  id: string;
  storeId: string;
  r2Key: string;
  contentType: string;
  size: number;
  sha256: string;
  url: string;
  createdAt: string;
  deletedAt: string | null;
}

export interface UploadObjectListResponse {
  uploads: UploadObjectDTO[];
  count: number;
}

export interface UploadCleanupResultDTO {
  scanned: number;
  deleted: number;
  kept: number;
}

export interface AdminUploadsResource {
  listObjects(): Promise<UploadObjectListResponse>;
  cleanup(): Promise<UploadCleanupResultDTO>;
}
