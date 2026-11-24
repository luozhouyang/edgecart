import { authServer } from "@/lib/auth";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  image: string | null;
}

export const getSession = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ user: SessionUser } | null> => {
    const auth = await authServer();
    const session = await auth.api.getSession({
      headers: getRequest().headers,
    });

    if (!session) {
      return null;
    }

    return {
      user: {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
        image: session.user.image ?? null,
      },
    };
  }
);
