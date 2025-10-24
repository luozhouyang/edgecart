import { authServer } from "@/lib/auth";
import { HonoRuntimeContext } from "@/types/hono-runtime";
import { Hono } from "hono";


const router = new Hono<HonoRuntimeContext>();

router.on(["GET", "POST", "PUT", "PATCH", "DELETE"], "/auth/*", async (c) => {
    const auth = await authServer();
    const resp = await auth.handler(c.req.raw);
    return resp;
});

export { router };
