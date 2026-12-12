import type { VersionStats } from '@docurag/shared';
import { ai, CapacityError, ProviderError } from '../ai';
import { toVector, withUser } from '../db/pool';
import { env } from '../env';
import { logger } from '../logger';
import { decryptFile } from '../storage/crypto';
import { fileStore } from '../storage/fileStore';
import { capacityAvailable, recordUsage } from '../usage';
import { chunkBlocks, searchText } from './chunker';
import { diffVersions } from './diff';
import { looksLikeInjection } from '../rag/injection';
import { generateOverview } from './overview';
import { parseDocument, ParseError } from './parse';

const EMBED_BATCH = 24;

interface VersionRow {
  id: string;
  document_id: string;
  version_no: number;
  mime: string;
  status: string;
  storage_key: string | null;
  wrapped_key: string | null;
  title: string;
}

/**
 * Turn an uploaded file into searchable passages, then make it the version
 * answers come from.
 *
 * Safe to run twice for the same version: it replaces that version's passages
 * instead of adding to them. Every database step runs as the document's owner,
 * so even a bug here cannot touch another user's rows.
 */
export async function ingestVersion(ownerId: string, versionId: string): Promise<void> {
  const version = await withUser(ownerId, async (db) => {
    const { rows } = await db.query<VersionRow>(
      `select v.id, v.document_id, v.version_no, v.mime, v.status, v.storage_key, v.wrapped_key, d.title
       from document_versions v join documents d on d.id = v.document_id
       where v.id = $1`,
      [versionId],
    );
    return rows[0];
  });
  // Deleted or superseded while it waited in the queue.
  if (!version || version.status !== 'processing' || !version.storage_key || !version.wrapped_key)
    return;

  const stage = (name: string, progress: number) =>
    withUser(ownerId, (db) =>
      db.query(
        "update document_versions set stage = $2, progress = $3 where id = $1 and status = 'processing'",
        [versionId, name, progress],
      ),
    );

  await stage('Reading the file', 0.05);
  const data = decryptFile(await fileStore.get(version.storage_key), version.wrapped_key);
  // Reading runs from 5% to 30% of the bar; a 600-page PDF takes about a minute.
  const parsed = await parseDocument(data, version.mime, env.MAX_PAGES, (done, total) =>
    stage(`Reading page ${done} of ${total}`, 0.05 + 0.25 * (done / total)),
  );

  await stage('Splitting into passages', 0.3);
  const chunks = chunkBlocks(parsed.blocks);
  if (chunks.length === 0) {
    throw new ParseError(
      'no text',
      parsed.scannedPages.length > 0
        ? 'This file has no readable text. It looks like a scan (pictures of pages). Scanned documents are not supported yet: please upload a version with selectable text.'
        : 'No readable text was found in this file.',
    );
  }

  // Embed in batches so progress is visible on long documents.
  const vectors: number[][] = [];
  for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
    await stage('Indexing for search', 0.35 + 0.5 * (i / chunks.length));
    const batch = chunks.slice(i, i + EMBED_BATCH);
    const res = await ai.embedder.embed(batch.map((c) => searchText(version.title, c)));
    vectors.push(...res.vectors);
    await recordUsage(ownerId, 'embed', res.usage);
  }

  await stage('Saving', 0.88);
  await withUser(ownerId, async (db) => {
    await db.query('delete from chunks where version_id = $1', [versionId]);
    for (let i = 0; i < chunks.length; i += 200) {
      const part = chunks.slice(i, i + 200);
      await db.query(
        `insert into chunks (owner_id, document_id, version_id, ord, page_start, page_end, section_path, kind, content, search_text, embedding)
         select $1, $2, $3, t.ord, t.page_start, t.page_end, t.section_path, t.kind, t.content, t.search_text, t.embedding::vector
         from unnest($4::int[], $5::int[], $6::int[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[])
           as t(ord, page_start, page_end, section_path, kind, content, search_text, embedding)`,
        [
          ownerId,
          version.document_id,
          versionId,
          part.map((_, j) => i + j),
          part.map((c) => c.pageStart),
          part.map((c) => c.pageEnd),
          part.map((c) => c.sectionPath),
          part.map((c) => c.kind),
          part.map((c) => c.content),
          part.map((c) => searchText(version.title, c)),
          part.map((_, j) => toVector(vectors[i + j]!)),
        ],
      );
    }
  });

  // The overview card is optional. Never fail an upload because of it.
  await stage('Writing the overview', 0.92);
  try {
    if (await capacityAvailable()) {
      const result = await generateOverview(version.title, parsed.blocks, chunks);
      if (result) {
        await recordUsage(ownerId, 'overview', result.usage);
        await withUser(ownerId, (db) =>
          db.query(
            `insert into overviews (version_id, owner_id, document_id, data) values ($1, $2, $3, $4)
             on conflict (version_id) do update set data = excluded.data`,
            [versionId, ownerId, version.document_id, JSON.stringify(result.overview)],
          ),
        );
      }
    }
  } catch (err) {
    if (!(err instanceof CapacityError || err instanceof ProviderError)) throw err;
    logger.warn({ versionId, err: err.message }, 'overview skipped');
  }

  const stats: VersionStats = {
    pages: parsed.pageCount,
    chunks: chunks.length,
    tableChunks: chunks.filter((c) => c.kind === 'table').length,
    scannedPages: parsed.scannedPages.length,
    aiInstructionPassages: chunks.filter((c) => looksLikeInjection(c.content)).length,
  };

  // Compare with the version this one replaces, while its passages still exist.
  const previous = await withUser(ownerId, (db) =>
    db.query<{ version_no: number; section_path: string; content: string }>(
      `select v.version_no, c.section_path, c.content
       from documents d
       join document_versions v on v.id = d.current_version_id
       join chunks c on c.version_id = v.id
       where d.id = $1 and v.version_no < $2
       order by c.ord`,
      [version.document_id, version.version_no],
    ),
  );
  if (previous.rows.length > 0) {
    stats.changes = diffVersions(
      previous.rows.map((r) => ({ sectionPath: r.section_path, content: r.content })),
      chunks,
      previous.rows[0]!.version_no,
    );
  }
  const purgedKeys = await activate(ownerId, version, parsed.pageCount, stats);
  // Files of replaced versions go last, after the database no longer points at
  // them. A blob that survives a failed delete is unreadable: its key is gone.
  await Promise.all(
    purgedKeys.map((key) =>
      fileStore.delete(key).catch((err) => logger.error({ err }, 'old file not deleted')),
    ),
  );
}

/**
 * The switch-over, in one transaction: this version becomes the one answers
 * come from, and every older version of the document is purged (passages,
 * overview, file reference, key). There is no moment at which both versions
 * are searchable, and none at which neither is.
 */
async function activate(
  ownerId: string,
  version: VersionRow,
  pageCount: number,
  stats: VersionStats,
): Promise<string[]> {
  return withUser(ownerId, async (db) => {
    const newer = await db.query(
      `select 1 from documents d join document_versions cur on cur.id = d.current_version_id
       where d.id = $1 and cur.version_no > $2`,
      [version.document_id, version.version_no],
    );
    // A later upload finished first. This one is already out of date: purge it.
    const supersededByNewer = (newer.rowCount ?? 0) > 0;

    const purge = await db.query<{ id: string; storage_key: string | null }>(
      supersededByNewer
        ? `select id, storage_key from document_versions where id = $2 and document_id = $1 for update`
        : `select id, storage_key from document_versions
           where document_id = $1 and version_no < (select version_no from document_versions where id = $2)
             and status <> 'purged' for update`,
      [version.document_id, version.id],
    );
    const ids = purge.rows.map((r) => r.id);
    if (ids.length > 0) {
      await db.query('delete from chunks where version_id = any($1)', [ids]);
      await db.query('delete from overviews where version_id = any($1)', [ids]);
      await db.query("delete from jobs where version_id = any($1) and status <> 'running'", [ids]);
      await db.query(
        // stats.changes quotes this version's wording: it goes with the rest.
        `update document_versions
         set status = 'purged', storage_key = null, wrapped_key = null, purged_at = now(), stage = null, error = null,
             stats = stats - 'changes'
         where id = any($1)`,
        [ids],
      );
    }
    if (!supersededByNewer) {
      const updated = await db.query(
        `update document_versions
         set status = 'ready', stage = null, progress = 1, error = null, page_count = $2, stats = $3, activated_at = now()
         where id = $1 and status = 'processing'`,
        [version.id, pageCount, JSON.stringify(stats)],
      );
      if (updated.rowCount === 1) {
        await db.query(
          'update documents set current_version_id = $2, updated_at = now() where id = $1',
          [version.document_id, version.id],
        );
      }
    }
    return purge.rows.map((r) => r.storage_key).filter((k): k is string => Boolean(k));
  });
}
