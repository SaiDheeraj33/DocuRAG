// Developer tool: show how a file is parsed and chunked, without touching the database.
//   npx tsx src/cli/inspect.ts <file> [--chunks]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chunkBlocks } from '../ingest/chunker';
import { parseDocument, sniffMime } from '../ingest/parse';

const file = process.argv[2];
if (!file) {
  console.error('usage: inspect <file> [--chunks]');
  process.exit(1);
}
const data = readFileSync(file);
const mime = sniffMime(data, path.basename(file));
if (!mime) throw new Error('Unsupported file type.');
const t0 = Date.now();
const doc = await parseDocument(data, mime, 2000);
const chunks = chunkBlocks(doc.blocks);
const count = (t: string) => doc.blocks.filter((b) => b.type === t).length;
console.log(
  `${path.basename(file)}: ${doc.pageCount} pages, ${Date.now() - t0}ms, blocks: ${count('heading')} headings / ${count('para')} paragraphs / ${count('table')} tables, scanned pages: ${doc.scannedPages.length}`,
);
const lens = chunks.map((c) => c.content.length).sort((a, b) => a - b);
console.log(
  `chunks: ${chunks.length} (${chunks.filter((c) => c.kind === 'table').length} table), chars min/median/max: ${lens[0]}/${lens[Math.floor(lens.length / 2)]}/${lens[lens.length - 1]}`,
);
if (process.argv.includes('--headings')) {
  for (const b of doc.blocks)
    if (b.type === 'heading')
      console.log(`  p${b.page} ${'  '.repeat(b.level - 1)}[h${b.level}] ${b.text}`);
}
if (process.argv.includes('--chunks')) {
  const from = Number(process.argv[process.argv.indexOf('--chunks') + 1]) || 0;
  for (const c of chunks.slice(from, from + 6)) {
    console.log(`\n--- p${c.pageStart}-${c.pageEnd} [${c.kind}] ${c.sectionPath}\n${c.content}`);
  }
}
