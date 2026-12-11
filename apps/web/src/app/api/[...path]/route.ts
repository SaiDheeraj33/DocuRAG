import type { NextRequest } from 'next/server';

/**
 * Same-origin gateway to the Express API.
 *
 * The browser only ever talks to this site, so the session cookie is
 * first-party and no CORS or third-party-cookie rules get in the way. Requests
 * are forwarded at run time (not as a build-time rewrite), so the API address
 * is plain configuration. Large and streamed requests (uploads, chat replies,
 * PDF downloads) skip this hop and go straight to the API with a short-lived
 * token: see `lib/api.ts`.
 */

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const API = (process.env.API_INTERNAL_ORIGIN ?? 'http://localhost:4000').replace(/\/$/, '');

const FORWARD_REQUEST = [
  'cookie',
  'content-type',
  'origin',
  'accept',
  'user-agent',
  'authorization',
];
const FORWARD_RESPONSE = [
  'content-type',
  'cache-control',
  'content-disposition',
  'retry-after',
  'ratelimit',
  'ratelimit-policy',
];

async function forward(req: NextRequest): Promise<Response> {
  const { pathname, search } = new URL(req.url);
  const headers = new Headers();
  for (const name of FORWARD_REQUEST) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  const forwardedFor = req.headers.get('x-forwarded-for');
  if (forwardedFor) headers.set('x-forwarded-for', forwardedFor);

  const hasBody = !['GET', 'HEAD'].includes(req.method);
  let upstream: Response;
  try {
    upstream = await fetch(`${API}${pathname}${search}`, {
      method: req.method,
      headers,
      body: hasBody ? req.body : undefined,
      // Required by Node when the request body is a stream.
      ...(hasBody ? { duplex: 'half' } : {}),
      redirect: 'manual',
      cache: 'no-store',
    } as RequestInit);
  } catch {
    // The free API host sleeps when idle and takes up to a minute to wake.
    return Response.json(
      {
        error: {
          code: 'api_unreachable',
          message: 'The server is starting up. This can take up to a minute.',
        },
      },
      { status: 503 },
    );
  }

  const out = new Headers();
  for (const name of FORWARD_RESPONSE) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  for (const cookie of upstream.headers.getSetCookie()) out.append('set-cookie', cookie);
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

export { forward as GET, forward as POST, forward as PATCH, forward as PUT, forward as DELETE };
