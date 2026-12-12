import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  DeletionReceiptDto,
  DocumentDetailDto,
  DocumentDto,
  DocumentVersionDto,
  OverviewDto,
  PassageDto,
  UploadSuggestionDto,
} from '@docurag/shared';
import { Router } from 'express';
import multer from 'multer';
import { requireUser, userId } from '../auth/middleware';
import { withUser } from '../db/pool';
import type { Db } from '../db/pool';
import { env } from '../env';
import { badRequest, handler, HttpError, notFound, uuidParam } from '../http/errors';
import { MIME, sniffMime } from '../ingest/parse';
import { enqueueIngest, nudge } from '../jobs/queue';
import { logger } from '../logger';
import { decryptFile, encryptFile } from '../storage/crypto';
import { fileStore } from '../storage/fileStore';

export const documents = Router();
documents.use(requireUser);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 4 },
});

interface VersionRow {
  id: string;
  document_id: string;
  version_no: number;
  filename: string;
  mime: string;
  bytes: string;
  page_count: number | null;
  status: DocumentVersionDto['status'];
  stage: string | null;
  progress: number;
  error: string | null;
  stats: DocumentVersionDto['stats'];
  created_at: Date;
  activated_at: Date | null;
}

interface DocumentRow {
  id: string;
  title: string;
  current_version_id: string | null;
  created_at: Date;
  updated_at: Date;
}

const VERSION_COLUMNS =
  'id, document_id, version_no, filename, mime, bytes, page_count, status, stage, progress, error, stats, created_at, activated_at';

const versionDto = (v: VersionRow): DocumentVersionDto => ({
  id: v.id,
  versionNo: v.version_no,
  filename: v.filename,
  mime: v.mime,
  bytes: Number(v.bytes),
  pageCount: v.page_count,
  status: v.status,
  stage: v.stage,
  progress: v.progress,
  error: v.error,
  stats: v.stats ?? {},
  createdAt: v.created_at.toISOString(),
  activatedAt: v.activated_at?.toISOString() ?? null,
});

function documentDto(d: DocumentRow, versions: VersionRow[]): DocumentDto {
  const current = versions.find((v) => v.id === d.current_version_id) ?? null;
  // The newest upload that is not (yet) the current version: in progress or failed.
  const pending =
    versions
      .filter(
        (v) =>
          v.status !== 'purged' &&
          v.status !== 'ready' &&
          v.version_no > (current?.version_no ?? 0),
      )
      .sort((a, b) => b.version_no - a.version_no)[0] ?? null;
  return {
    id: d.id,
    title: d.title,
    createdAt: d.created_at.toISOString(),
    updatedAt: d.updated_at.toISOString(),
    current: current ? versionDto(current) : null,
    pending: pending ? versionDto(pending) : null,
    versionCount: versions.length,
  };
}

async function loadDocuments(
  db: Db,
  id?: string,
): Promise<{ doc: DocumentRow; versions: VersionRow[] }[]> {
  const docs = await db.query<DocumentRow>(
    `select id, title, current_version_id, created_at, updated_at from documents
     where ($1::uuid is null or id = $1) order by created_at desc`,
    [id ?? null],
  );
  if (docs.rows.length === 0) return [];
  const versions = await db.query<VersionRow>(
    `select ${VERSION_COLUMNS} from document_versions where document_id = any($1) order by version_no desc`,
    [docs.rows.map((d) => d.id)],
  );
  return docs.rows.map((doc) => ({
    doc,
    versions: versions.rows.filter((v) => v.document_id === doc.id),
  }));
}

/** "Master Services Agreement v2 (final).pdf" and "master-services-agreement_2024-03-01.pdf" compare equal. */
export function normalizeName(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/, '')
    .replace(/\b(v|ver|version|rev|revision|draft)[\s._-]*\d+(\.\d+)*\b/g, ' ')
    .replace(/\b\d{4}[-._]?\d{2}[-._]?\d{2}\b/g, ' ')
    .replace(/\b(final|draft|copy|updated|update|new|latest|signed|clean|revised|old)\b/g, ' ')
    .replace(/\(\d+\)/g, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !/^\d+$/.test(w));
}

export function nameSimilarity(a: string, b: string): number {
  const x = new Set(normalizeName(a));
  const y = new Set(normalizeName(b));
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared += 1;
  return shared / (x.size + y.size - shared);
}

// ── List ──────────────────────────────────────────────────────────────────
documents.get(
  '/',
  handler(async (_req, res) => {
    const rows = await withUser(userId(res), (db) => loadDocuments(db));
    res.json(rows.map(({ doc, versions }) => documentDto(doc, versions)) satisfies DocumentDto[]);
  }),
);

// ── "Is this a new version of something?" ─────────────────────────────────
documents.get(
  '/suggest',
  handler(async (req, res) => {
    const filename = String(req.query.filename ?? '').slice(0, 300);
    if (!filename) throw badRequest('filename is required.');
    const docs = await withUser(userId(res), (db) =>
      db.query<{ id: string; title: string; filename: string | null }>(
        `select d.id, d.title, v.filename from documents d
         left join document_versions v on v.id = d.current_version_id`,
      ),
    );
    let best: UploadSuggestionDto | null = null;
    let bestScore = 0.6; // below this the names are probably unrelated
    for (const d of docs.rows) {
      const score = Math.max(
        nameSimilarity(filename, d.title),
        d.filename ? nameSimilarity(filename, d.filename) : 0,
      );
      if (score >= bestScore) {
        bestScore = score;
        best = { documentId: d.id, title: d.title, reason: 'similar-name' };
      }
    }
    res.json(best);
  }),
);

// ── Upload (new document, or a new version of an existing one) ────────────
documents.post(
  '/',
  upload.single('file'),
  handler(async (req, res) => {
    const owner = userId(res);
    const file = req.file;
    if (!file) throw badRequest('Choose a file to upload.');
    // Browsers send the name as latin1 bytes; recover UTF-8 and drop any path.
    const filename =
      path.basename(Buffer.from(file.originalname, 'latin1').toString('utf8')).slice(0, 200) ||
      'document';
    const mime = sniffMime(file.buffer, filename);
    if (!mime) {
      throw new HttpError(
        415,
        'unsupported_type',
        'Unsupported file type. Upload a PDF, Word (.docx), text or Markdown file.',
      );
    }
    const replaces =
      typeof req.body?.replaces === 'string' && req.body.replaces
        ? String(req.body.replaces)
        : null;
    if (replaces && !/^[0-9a-f-]{36}$/i.test(replaces)) throw notFound('Document not found.');

    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const versionId = randomUUID();
    const storageKey = `${owner}/${versionId}`;
    const { blob, wrappedKey } = encryptFile(file.buffer);

    // Store the encrypted file first; if the database step fails, remove it again.
    await fileStore.put(storageKey, blob);
    try {
      const documentId = await withUser(owner, async (db) => {
        const dup = await db.query<{ title: string }>(
          `select d.title from document_versions v join documents d on d.id = v.document_id
           where v.sha256 = $1 and v.status in ('processing', 'ready') limit 1`,
          [sha256],
        );
        if (dup.rows[0]) {
          throw new HttpError(
            409,
            'duplicate',
            `You already uploaded this exact file (“${dup.rows[0].title}”).`,
          );
        }

        let docId: string;
        let versionNo = 1;
        if (replaces) {
          const doc = await db.query<{ id: string; next: number }>(
            `select d.id, coalesce(max(v.version_no), 0) + 1 as next
             from documents d left join document_versions v on v.document_id = d.id
             where d.id = $1 group by d.id`,
            [replaces],
          );
          if (!doc.rows[0]) throw notFound('Document not found.');
          docId = doc.rows[0].id;
          versionNo = doc.rows[0].next;
        } else {
          const count = await db.query<{ n: string }>('select count(*) as n from documents');
          if (Number(count.rows[0]!.n) >= env.USER_MAX_DOCUMENTS) {
            throw new HttpError(
              429,
              'quota',
              `You have reached the limit of ${env.USER_MAX_DOCUMENTS} documents. Delete one to upload another.`,
            );
          }
          const title = filename.replace(/\.[A-Za-z0-9]{2,5}$/, '').trim() || 'Untitled';
          const created = await db.query<{ id: string }>(
            'insert into documents (owner_id, title) values ($1, $2) returning id',
            [owner, title],
          );
          docId = created.rows[0]!.id;
        }

        await db.query(
          `insert into document_versions
             (id, document_id, owner_id, version_no, filename, mime, bytes, sha256, status, stage, storage_key, wrapped_key)
           values ($1, $2, $3, $4, $5, $6, $7, $8, 'processing', 'Queued', $9, $10)`,
          [
            versionId,
            docId,
            owner,
            versionNo,
            filename,
            mime,
            file.size,
            sha256,
            storageKey,
            wrappedKey,
          ],
        );
        await enqueueIngest(db, owner, versionId);
        return docId;
      });
      nudge();
      const [row] = await withUser(owner, (db) => loadDocuments(db, documentId));
      res.status(201).json(documentDto(row!.doc, row!.versions));
    } catch (err) {
      await fileStore.delete(storageKey).catch(() => undefined);
      throw err;
    }
  }),
);

// ── Detail ────────────────────────────────────────────────────────────────
documents.get(
  '/:id',
  handler(async (req, res) => {
    const id = uuidParam(req, 'id');
    const result = await withUser(userId(res), async (db) => {
      const [row] = await loadDocuments(db, id);
      if (!row) return null;
      const overview = row.doc.current_version_id
        ? await db.query<{ data: OverviewDto }>(
            'select data from overviews where version_id = $1',
            [row.doc.current_version_id],
          )
        : null;
      return { row, overview: overview?.rows[0]?.data ?? null };
    });
    if (!result) throw notFound('Document not found.');
    const dto: DocumentDetailDto = {
      ...documentDto(result.row.doc, result.row.versions),
      versions: result.row.versions.map(versionDto),
      overview: result.overview,
    };
    res.json(dto);
  }),
);

// ── Rename ────────────────────────────────────────────────────────────────
documents.patch(
  '/:id',
  handler(async (req, res) => {
    const id = uuidParam(req, 'id');
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 200) : '';
    if (!title) throw badRequest('Title cannot be empty.');
    const updated = await withUser(userId(res), (db) =>
      db.query('update documents set title = $2, updated_at = now() where id = $1', [id, title]),
    );
    if (updated.rowCount !== 1) throw notFound('Document not found.');
    res.json({ ok: true });
  }),
);

// ── Retry a failed upload ─────────────────────────────────────────────────
documents.post(
  '/:id/retry',
  handler(async (req, res) => {
    const id = uuidParam(req, 'id');
    const owner = userId(res);
    const ok = await withUser(owner, async (db) => {
      const failed = await db.query<{ id: string }>(
        `update document_versions set status = 'processing', stage = 'Queued', progress = 0, error = null
         where id = (
           select id from document_versions
           where document_id = $1 and status = 'failed' and storage_key is not null
           order by version_no desc limit 1
         )
         returning id`,
        [id],
      );
      if (!failed.rows[0]) return false;
      await enqueueIngest(db, owner, failed.rows[0].id);
      return true;
    });
    if (!ok) throw notFound('Nothing to retry.');
    nudge();
    res.json({ ok: true });
  }),
);

// ── Delete: the document, every version, its passages, and answers that cited it ──
documents.delete(
  '/:id',
  handler(async (req, res) => {
    const id = uuidParam(req, 'id');
    const owner = userId(res);
    const deleted = await withUser(owner, async (db) => {
      const doc = await db.query<{ title: string }>(
        'select title from documents where id = $1 for update',
        [id],
      );
      if (doc.rowCount !== 1) return null;
      const versions = await db.query<{ storage_key: string | null }>(
        'select storage_key from document_versions where document_id = $1',
        [id],
      );
      const counts = await db.query<{ passages: number; overviews: number }>(
        `select (select count(*)::int from chunks where document_id = $1) as passages,
                (select count(*)::int from overviews where document_id = $1) as overviews`,
        [id],
      );

      // Past answers that quoted this document are blanked, not just unlinked:
      // their text and quotes came from it.
      const redacted = await db.query(
        `update messages
         set content = '', segments = '[]'::jsonb, citations = '[]'::jsonb, meta = '{}'::jsonb,
             cited_document_ids = '{}', status = 'redacted', redacted_at = now()
         where $1 = any(cited_document_ids)`,
        [id],
      );
      await db.query(
        'update conversations set scope_document_ids = array_remove(scope_document_ids, $1) where $1 = any(scope_document_ids)',
        [id],
      );
      // Cascades to versions, passages, overviews and queued jobs.
      await db.query('delete from documents where id = $1', [id]);
      return {
        title: doc.rows[0]!.title,
        keys: versions.rows.map((v) => v.storage_key).filter((k): k is string => Boolean(k)),
        versions: versions.rowCount ?? 0,
        passages: counts.rows[0]!.passages,
        overviews: counts.rows[0]!.overviews,
        answersRedacted: redacted.rowCount ?? 0,
      };
    });
    if (!deleted) throw notFound('Document not found.');
    // The rows (and with them the file keys) are gone; now remove the encrypted blobs.
    const results = await Promise.allSettled(deleted.keys.map((k) => fileStore.delete(k)));
    for (const r of results)
      if (r.status === 'rejected') logger.error({ err: r.reason }, 'file not deleted');

    // Check, after the commit, that nothing is left: a new transaction and a
    // storage lookup per file. The receipt reports what was found, not what
    // was intended.
    const rows = await withUser(owner, async (db) => {
      const { rows: found } = await db.query<{ n: number }>(
        `select (select count(*) from documents where id = $1)
              + (select count(*) from document_versions where document_id = $1)
              + (select count(*) from chunks where document_id = $1)
              + (select count(*) from overviews where document_id = $1)
              + (select count(*) from messages where $1 = any(cited_document_ids)) as n`,
        [id],
      );
      return Number(found[0]!.n);
    });
    const left = await Promise.all(deleted.keys.map((k) => fileStore.exists(k).catch(() => true)));
    const receipt: DeletionReceiptDto = {
      title: deleted.title,
      deletedAt: new Date().toISOString(),
      removed: {
        versions: deleted.versions,
        passages: deleted.passages,
        overviews: deleted.overviews,
        files: deleted.keys.length,
        answersRedacted: deleted.answersRedacted,
      },
      remaining: { rows, files: left.filter(Boolean).length },
    };
    if (receipt.remaining.rows > 0 || receipt.remaining.files > 0)
      logger.error({ documentId: id, remaining: receipt.remaining }, 'delete left data behind');
    res.json(receipt);
  }),
);

// ── The original file, for the source viewer ──────────────────────────────
documents.get(
  '/:id/file',
  handler(async (req, res) => {
    const id = uuidParam(req, 'id');
    const row = await withUser(userId(res), async (db) => {
      const { rows } = await db.query<{
        filename: string;
        mime: string;
        storage_key: string;
        wrapped_key: string;
      }>(
        `select v.filename, v.mime, v.storage_key, v.wrapped_key
         from documents d join document_versions v on v.id = d.current_version_id
         where d.id = $1 and v.storage_key is not null`,
        [id],
      );
      return rows[0];
    });
    if (!row) throw notFound('Document not found.');
    const data = decryptFile(await fileStore.get(row.storage_key), row.wrapped_key);
    const inline = row.mime === MIME.pdf;
    res
      .status(200)
      .set({
        'Content-Type': inline ? MIME.pdf : 'application/octet-stream',
        'Content-Length': String(data.length),
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      .end(data);
  }),
);

// ── One passage, for the source panel ─────────────────────────────────────
export const chunks = Router();
chunks.use(requireUser);
chunks.get(
  '/:id',
  handler(async (req, res) => {
    const id = uuidParam(req, 'id');
    const row = await withUser(userId(res), async (db) => {
      const { rows } = await db.query<PassageDto>(
        `select c.id as "chunkId", c.document_id as "documentId", d.title as "documentTitle",
                c.page_start as "pageStart", c.page_end as "pageEnd", c.section_path as "sectionPath",
                c.kind, c.content
         from chunks c join documents d on d.id = c.document_id
         where c.id = $1`,
        [id],
      );
      return rows[0];
    });
    // Gone when its document was deleted or its version replaced.
    if (!row)
      throw notFound(
        'This passage is no longer available. Its document was deleted or replaced by a newer version.',
      );
    res.json(row);
  }),
);
