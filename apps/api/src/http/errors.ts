import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { MulterError } from 'multer';
import { ZodError } from 'zod';
import { logger } from '../logger';

/** An error that is safe to show to the user as-is. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

// Another user's resource and a missing one get the same answer, so ids cannot be probed.
export const notFound = (what = 'Not found') => new HttpError(404, 'not_found', what);
export const badRequest = (message: string) => new HttpError(400, 'bad_request', message);

/** Express 5 forwards rejected promises itself; this wrapper only fixes the types. */
export const handler =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res).catch(next);
  };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Read a uuid path parameter. A malformed id is "not found", not a database error. */
export function uuidParam(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string' || !UUID.test(value)) throw notFound();
  return value;
}

export function errorMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err instanceof ZodError) {
    res
      .status(400)
      .json({
        error: { code: 'bad_request', message: err.issues[0]?.message ?? 'Invalid request.' },
      });
    return;
  }
  if (err instanceof MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'That file is larger than the upload limit.'
        : 'The upload could not be read.';
    res.status(400).json({ error: { code: 'bad_upload', message } });
    return;
  }
  logger.error({ err, path: req.path, method: req.method }, 'unhandled error');
  res
    .status(500)
    .json({
      error: { code: 'internal', message: 'Something went wrong on our side. Please try again.' },
    });
}
