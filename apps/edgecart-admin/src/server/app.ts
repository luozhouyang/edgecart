import { HonoRuntimeContext } from '@/types/hono-runtime';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { router as storeRouter } from './stores';
import { router as authRouter } from './auth';

const app = new Hono<HonoRuntimeContext>().basePath("/api");

app.use('*', cors(
    {
        origin: ['http://localhost:3000', 'https://edgecart.uagents.app'],
        allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Authorization'],
    }
));

app.route('/', authRouter);
app.route('/', storeRouter);

export default app;