import { authServer } from "@/lib/auth";
import { HonoRuntimeContext } from "@/types/hono-runtime";
import { Hono } from "hono";
import { rateLimit } from "./middlewares/ratelimit";


const router = new Hono<HonoRuntimeContext>();

router.use("/auth/sign-in/email", rateLimit("strict"));
router.use("/auth/two-factor/*", rateLimit("strict"));
router.use("/auth/*", rateLimit("basic"));

router.on(["GET", "POST", "PUT", "PATCH", "DELETE"], "/auth/*", async (c) => {
    const auth = await authServer();
    const resp = await auth.handler(c.req.raw);
    return resp;
});

export { router };
