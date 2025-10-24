import { HonoRuntimeContext } from "@/types/hono-runtime";
import { Store } from "@/types/store";
import { Hono } from "hono";
import { requireSession } from "./middlewares/session";


const router = new Hono<HonoRuntimeContext>();

router.get('/stores',
    requireSession,
    async (c) => {
        const stores = [] as Store[];
        return c.json(stores);
    }
);

router.get("/stores/:id",
    requireSession,
    async (c) => {
        const id = c.req.param("id");
        const store = {} as Store;
        return c.json(store);
    }
);

export { router };
