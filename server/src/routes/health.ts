import { Hono } from 'hono';

export const healthRouter = new Hono();

healthRouter.get('/', (c) =>
  c.json({
    ok: true,
    service: 'floom-docker',
    version: '0.0.1',
    time: new Date().toISOString(),
  }),
);
