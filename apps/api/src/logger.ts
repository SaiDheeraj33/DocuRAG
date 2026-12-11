import { pino } from 'pino';
import { env } from './env';

/**
 * Structured logs. Document text, questions and answers are never logged:
 * log ids, counts and timings only. The redact list is a backstop for headers.
 */
export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  redact: {
    paths: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    remove: true,
  },
});
