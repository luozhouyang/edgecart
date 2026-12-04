import type { CommerceDatabase } from "@edgecart/commerce";
import type { StoreRole } from "@edgecart/contract";
import type { Session, User } from "better-auth";

export type BetterAuthSession = {
    session: Session;
    user: User;
};

export type StoreMembership = {
    id: string;
    storeId: string;
    userId: string;
    role: StoreRole;
    createdAt: Date;
    updatedAt: Date;
};

export type HonoRuntimeVariables = {
    session: BetterAuthSession | null;
    db: CommerceDatabase;
    storeId?: string;
    membership?: StoreMembership;
    salesChannelIds?: string[];
    customerId?: string;
    apiKeyId?: string;
    requestId?: string;
};

export type HonoRuntimeContext = {
    Variables: HonoRuntimeVariables;
    Bindings: Env;
};
