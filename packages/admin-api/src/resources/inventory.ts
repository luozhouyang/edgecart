import type { AdjustInventoryLevelRequest, AdminInventoryItemsResource, AdminReservationsResource, AdminStockLocationsResource, CreateInventoryItemRequest, CreateReservationRequest, CreateStockLocationRequest, DeletedResponse, InventoryItemVariantListResponse, InventoryLevelRequest, UpdateInventoryItemRequest, UpdateStockLocationRequest, StockLocationListResponse, InventoryItemEntityResponse, InventoryLevelEntityResponse, StockLocationEntityResponse, InventoryItemListResponse, ReservationListResponse, ReservationEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

export function createStockLocationsResource(
  request: AdminRequest
): AdminStockLocationsResource {
  return {
    async list(query) {
      return await request<StockLocationListResponse>(
        withQuery("/stock-locations", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
        })
      );
    },

    async get(id: string) {
      const body = await request<StockLocationEntityResponse>(
        `/stock-locations/${segment(id)}`
      );
      return body.stockLocation;
    },

    async create(input: CreateStockLocationRequest) {
      const body = await request<StockLocationEntityResponse>(
        "/stock-locations",
        { method: "POST", body: input }
      );
      return body.stockLocation;
    },

    async update(id: string, input: UpdateStockLocationRequest) {
      const body = await request<StockLocationEntityResponse>(
        `/stock-locations/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.stockLocation;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/stock-locations/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}

export function createInventoryItemsResource(
  request: AdminRequest
): AdminInventoryItemsResource {
  return {
    async list(query) {
      return await request<InventoryItemListResponse>(
        withQuery("/inventory-items", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
        })
      );
    },

    async get(id: string) {
      const body = await request<InventoryItemEntityResponse>(
        `/inventory-items/${segment(id)}`
      );
      return body.inventoryItem;
    },

    async listVariants(id: string) {
      const body = await request<InventoryItemVariantListResponse>(
        `/inventory-items/${segment(id)}/variants`
      );
      return body.variants;
    },

    async create(input: CreateInventoryItemRequest) {
      const body = await request<InventoryItemEntityResponse>(
        "/inventory-items",
        { method: "POST", body: input }
      );
      return body.inventoryItem;
    },

    async update(id: string, input: UpdateInventoryItemRequest) {
      const body = await request<InventoryItemEntityResponse>(
        `/inventory-items/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.inventoryItem;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/inventory-items/${segment(id)}`, {
        method: "DELETE",
      });
    },

    async setLocationLevel(id: string, input: InventoryLevelRequest) {
      const body = await request<
        InventoryLevelEntityResponse
      >(`/inventory-items/${segment(id)}/location-levels`, {
        method: "POST",
        body: input,
      });
      return body.inventoryLevel;
    },

    async adjustLocationLevel(
      id: string,
      locationId: string,
      input: AdjustInventoryLevelRequest
    ) {
      const body = await request<InventoryLevelEntityResponse>(
        `/inventory-items/${segment(id)}/location-levels/${segment(locationId)}/adjust`,
        { method: "POST", body: input }
      );
      return body.inventoryLevel;
    },
  };
}

export function createReservationsResource(
  request: AdminRequest
): AdminReservationsResource {
  return {
    async list(query) {
      return await request<ReservationListResponse>(
        withQuery("/reservations", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
          inventoryItemId: query?.inventoryItemId,
          locationId: query?.locationId,
        })
      );
    },

    async get(id: string) {
      const body = await request<ReservationEntityResponse>(
        `/reservations/${segment(id)}`
      );
      return body.reservation;
    },

    async create(input: CreateReservationRequest) {
      const body = await request<ReservationEntityResponse>(
        "/reservations",
        { method: "POST", body: input }
      );
      return body.reservation;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/reservations/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}
