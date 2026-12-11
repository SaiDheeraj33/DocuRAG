import { toNodeHandler } from 'better-auth/node';
import cors from 'cors';
import express from 'express';
import type { Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { auth } from './auth/auth';
import { pool } from './db/pool';
import { env } from './env';
import { errorMiddleware, handler, HttpError } from './http/errors';
import { logger } from './logger';
import { account } from './routes/account';
import { conversations } from './routes/conversations';
import { chunks, documents } from './routes/documents';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  // One proxy hop in front of us (the web origin or the host's load balancer).
  app.set('trust proxy', 1);

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    pinoHttp({
      logger,
      // Paths and timings only. Never bodies: they contain questions and document text.
      serializers: {
        req: (req) => ({ method: req.method, url: String(req.url).split('?')[0] }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url === '/api/health' },
    }),
  );

  // The browser normally reaches us through the web origin (same-origin). The
  // only direct calls are uploads and chat streams, which carry a bearer token
  // instead of the cookie, so credentials are not allowed cross-origin.
  app.use(
    cors({
      origin: env.WEB_ORIGIN,
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type'],
      credentials: false,
      maxAge: 600,
    }),
  );

  app.get(
    '/api/health',
    handler(async (_req, res) => {
      await pool.query('select 1');
      res.json({ ok: true });
    }),
  );

  if (env.NODE_ENV !== 'test') {
    app.use(
      '/api',
      rateLimit({
        windowMs: 60_000,
        limit: 300,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: {
          error: { code: 'rate_limited', message: 'Too many requests. Please slow down.' },
        },
      }),
    );
  }

  // Better Auth reads the raw request, so it is mounted before the JSON parser.
  app.all('/api/auth/*splat', toNodeHandler(auth));

  app.use(express.json({ limit: '100kb' }));

  app.use('/api/documents', documents);
  app.use('/api/chunks', chunks);
  app.use('/api/conversations', conversations);
  app.use('/api', account);

  app.use('/api', () => {
    throw new HttpError(404, 'not_found', 'Not found.');
  });
  app.use(errorMiddleware);
  return app;
}
