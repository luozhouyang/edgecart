import { Session, User } from "better-auth";

export type BetterAuthSession = Session & User;

export type HonoRuntimeVariables = {
    session: BetterAuthSession | null;
}

export type HonoRuntimeContext = {
    Variables: HonoRuntimeVariables;
    Bindings: CloudflareEnv;
}
