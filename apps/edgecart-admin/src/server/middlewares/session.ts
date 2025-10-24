import { authServer } from '@/lib/auth';
import { createMiddleware } from 'hono/factory';
import { headers } from 'next/headers';

async function getSession() {
    const headersList = await headers();
    const auth = await authServer();
    try {
        const session = await auth.api.getSession({
            headers: headersList,
        });
        return session;
    } catch (error) {
        console.error("Error getting session:", error);
        return null;
    }
}

export const requireSession = createMiddleware(async (c, next) => {
    const session = c.get('session');
    if (session) {
        await next();
        return;
    }

    const resolvedSession = await getSession();
    if (!resolvedSession) {
        return c.json({ error: 'Unauthorized' }, 401);
    }
    c.set('session', resolvedSession);
    await next();
});

