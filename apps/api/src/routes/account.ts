import type { MeDto } from '@docurag/shared';
import { Router } from 'express';
import { requireUser, userId } from '../auth/middleware';
import { issueToken, TOKEN_TTL_SECONDS } from '../auth/tokens';
import { withUser } from '../db/pool';
import { env } from '../env';
import { badRequest, handler, HttpError } from '../http/errors';
import { logger } from '../logger';
import { fileStore } from '../storage/fileStore';
import { capacityAvailable, nextResetAt, questionsToday } from '../usage';

export const account = Router();
account.use(requireUser);

account.get(
  '/me',
  handler(async (_req, res) => {
    const owner = userId(res);
    const data = await withUser(owner, async (db) => {
      const user = await db.query<{ id: string; name: string; email: string }>(
        'select id, name, email from "user" where id = $1',
        [owner],
      );
      const docs = await db.query<{ n: string }>('select count(*) as n from documents');
      return {
        user: user.rows[0],
        documents: Number(docs.rows[0]!.n),
        questions: await questionsToday(db),
      };
    });
    if (!data.user) throw new HttpError(401, 'unauthorized', 'Please sign in.');
    const dto: MeDto = {
      user: data.user,
      limits: {
        maxUploadMb: env.MAX_UPLOAD_MB,
        maxDocuments: env.USER_MAX_DOCUMENTS,
        dailyQuestions: env.USER_DAILY_QUESTIONS,
        maxPages: env.MAX_PAGES,
      },
      usage: { documents: data.documents, questionsToday: data.questions },
      capacityAvailable: await capacityAvailable(),
      capacityResetsAt: nextResetAt().toISOString(),
    };
    res.json(dto);
  }),
);

/** A short-lived token for the requests the browser sends straight to the API host. */
account.get(
  '/token',
  handler(async (_req, res) => {
    res.set('Cache-Control', 'no-store').json({
      token: issueToken(userId(res)),
      expiresIn: TOKEN_TTL_SECONDS,
      apiOrigin: env.API_ORIGIN,
    });
  }),
);

/**
 * Delete the account and everything in it: files, passages, overviews, chats,
 * usage records, sessions. The user row goes last; every table references it
 * with ON DELETE CASCADE, so nothing can be left behind by a missed table.
 */
account.delete(
  '/account',
  handler(async (req, res) => {
    const owner = userId(res);
    const confirm =
      typeof req.body?.confirmEmail === 'string' ? req.body.confirmEmail.trim().toLowerCase() : '';
    const keys = await withUser(owner, async (db) => {
      const user = await db.query<{ email: string }>('select email from "user" where id = $1', [
        owner,
      ]);
      if (!user.rows[0] || user.rows[0].email.toLowerCase() !== confirm) return null;
      const files = await db.query<{ storage_key: string }>(
        'select storage_key from document_versions where storage_key is not null',
      );
      await db.query('delete from "user" where id = $1', [owner]);
      return files.rows.map((f) => f.storage_key);
    });
    if (!keys) throw badRequest('Type your account email exactly to confirm.');
    const results = await Promise.allSettled(keys.map((k) => fileStore.delete(k)));
    for (const r of results)
      if (r.status === 'rejected') logger.error({ err: r.reason }, 'file not deleted');
    res.status(204).end();
  }),
);
