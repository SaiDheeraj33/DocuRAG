import { betterAuth } from 'better-auth';
import { pool } from '../db/pool';
import { env, isProd } from '../env';

/**
 * Email + password accounts with cookie sessions, stored in our own Postgres.
 *
 * The browser only ever talks to the web origin, which forwards /api/* here, so
 * the session cookie is first-party: httpOnly, SameSite=Lax, Secure in production.
 */
export const auth = betterAuth({
  database: pool,
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.WEB_ORIGIN,
  basePath: '/api/auth',
  trustedOrigins: [env.WEB_ORIGIN],
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 10,
    maxPasswordLength: 128,
    autoSignIn: true,
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
  },
  rateLimit: {
    // Slows down password guessing and sign-up floods.
    enabled: env.NODE_ENV !== 'test',
    window: 60,
    max: 30,
    customRules: {
      '/sign-in/email': { window: 60, max: 8 },
      '/sign-up/email': { window: 3600, max: 10 },
    },
  },
  advanced: {
    useSecureCookies: isProd,
    ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
  },
});
