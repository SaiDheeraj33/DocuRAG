import type { NextFunction, Request, Response } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { env } from '../env';
import { HttpError } from '../http/errors';
import { auth } from './auth';
import { verifyToken } from './tokens';

export interface AuthedUser {
  id: string;
  name: string;
  email: string;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Requires a signed-in user. Accepts either the session cookie (requests that
 * come through the web origin) or a short-lived bearer token (direct requests).
 */
export async function requireUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    const userId = verifyToken(header.slice(7));
    if (!userId)
      throw new HttpError(401, 'unauthorized', 'Your session has expired. Please sign in again.');
    res.locals.userId = userId;
    next();
    return;
  }

  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session) throw new HttpError(401, 'unauthorized', 'Please sign in.');

  // CSRF: a cookie is sent automatically, so a state-changing request must
  // also prove it came from our own pages. Browsers always send Origin on
  // cross-site POST/PUT/DELETE; another site cannot forge it.
  if (!SAFE_METHODS.has(req.method) && req.headers.origin !== env.WEB_ORIGIN) {
    throw new HttpError(403, 'forbidden', 'Request origin not allowed.');
  }

  res.locals.userId = session.user.id;
  res.locals.user = {
    id: session.user.id,
    name: session.user.name,
    email: session.user.email,
  } satisfies AuthedUser;
  next();
}

export function userId(res: Response): string {
  const id = res.locals.userId as string | undefined;
  if (!id) throw new HttpError(401, 'unauthorized', 'Please sign in.');
  return id;
}
