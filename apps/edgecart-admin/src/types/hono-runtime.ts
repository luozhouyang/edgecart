import { Session, User } from "better-auth";

export type BetterAuthSession = {
    session: Session;
    user: User;
}

export type HonoRuntimeVariables = {
    session: BetterAuthSession | null;
}

export type HonoRuntimeContext = {
    Variables: HonoRuntimeVariables;
    Bindings: CloudflareEnv;
}
