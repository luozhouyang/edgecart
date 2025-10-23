import { authServer } from "@/lib/auth";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { toNextJsHandler } from "better-auth/next-js";

const handler = async (req: Request): Promise<Response> => {
    const { env } = await getCloudflareContext({ async: true });
    const auth = authServer(env);
    return auth.handler(req);
}

export const { GET, POST } = toNextJsHandler(handler);

