/**
 * The API contract shared by the Express backend and the Next.js frontend.
 * Types only (plus a few constants), so both sides stay in step at compile time.
 */

export const ACCEPTED_UPLOADS = {
  'application/pdf': ['.pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'text/plain': ['.txt'],
  'text/markdown': ['.md'],
} as const;

export type VersionStatus = 'uploaded' | 'processing' | 'ready' | 'failed' | 'purged';

export interface VersionStats {
  pages?: number;
  chunks?: number;
  tableChunks?: number;
  /** Pages with no extractable text (scanned images). They are not searchable. */
  scannedPages?: number;
  /** Passages with text aimed at AI systems ("ignore previous instructions"). */
  aiInstructionPassages?: number;
  /** What changed from the version this one replaced. Absent for a first upload. */
  changes?: VersionChanges;
}

/**
 * Differences from the previous version, by section. Holds this version's new
 * wording only: the old version's text is purged, not kept as a "before".
 */
export interface VersionChanges {
  fromVersion: number;
  /** Section names new in this version. */
  added: string[];
  /** Section names that are no longer in the document. */
  removed: string[];
  /** Sections in both versions whose wording differs. */
  changed: {
    section: string;
    /** Up to three new or reworded sentences or table rows, from this version. */
    newText: string[];
    newCount: number;
    /** Sentences or rows of the old version that are gone. Counted, not kept. */
    removedCount: number;
  }[];
  unchanged: number;
  /** Share of this version's sentences not found anywhere in the previous one, 0 to 1. */
  newShare: number;
  /** True when the lists were cut short. */
  truncated: boolean;
}

export interface DocumentVersionDto {
  id: string;
  versionNo: number;
  filename: string;
  mime: string;
  bytes: number;
  pageCount: number | null;
  status: VersionStatus;
  stage: string | null;
  progress: number;
  error: string | null;
  stats: VersionStats;
  createdAt: string;
  activatedAt: string | null;
}

export interface DocumentDto {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** The version answers come from. Null until the first upload finishes. */
  current: DocumentVersionDto | null;
  /** A newer upload still being processed (or that failed), if any. */
  pending: DocumentVersionDto | null;
  versionCount: number;
}

export interface OverviewDto {
  summary: string;
  docType: string;
  keyPoints: string[];
  parties: string[];
  dates: string[];
  amounts: string[];
  suggestedQuestions: string[];
  /** Section headings found in the document, in order. */
  outline: string[];
}

export interface DocumentDetailDto extends DocumentDto {
  versions: DocumentVersionDto[];
  overview: OverviewDto | null;
}

/**
 * What a document delete removed, and proof it is gone: counted before the
 * delete, then checked again after it committed, by a fresh query and a
 * storage lookup for every file.
 */
export interface DeletionReceiptDto {
  title: string;
  deletedAt: string;
  removed: {
    versions: number;
    passages: number;
    overviews: number;
    files: number;
    answersRedacted: number;
  };
  /** Found after the delete. All zero unless something went wrong. */
  remaining: { rows: number; files: number };
}

export interface UploadSuggestionDto {
  /** An existing document this upload looks like a new version of. */
  documentId: string;
  title: string;
  reason: 'similar-name';
}

export interface CitationDto {
  /** 1-based number shown on the chip. */
  n: number;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  versionNo: number;
  uploadedAt: string;
  pageStart: number;
  pageEnd: number;
  sectionPath: string;
  /** The model's quote. `verified` says whether our code found it in the passage. */
  quote: string;
  verified: boolean;
  /**
   * Numbers in the sentence this citation supports that appear in none of the
   * passages it cites: calculated or invented, not read. Absent when all match.
   */
  unsupportedNumbers?: string[];
}

export type Segment = { type: 'text'; text: string } | { type: 'cite'; n: number };

export interface PassageDto {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  pageStart: number;
  pageEnd: number;
  sectionPath: string;
  kind: 'text' | 'table';
  content: string;
  score?: number;
}

export type MessageStatus = 'ok' | 'not_found' | 'capacity' | 'error' | 'redacted';

export interface MessageDto {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus;
  segments: Segment[];
  citations: CitationDto[];
  /** Closest passages, shown when the app declines to answer. */
  nearest: PassageDto[];
  createdAt: string;
}

export interface ConversationDto {
  id: string;
  title: string;
  scopeDocumentIds: string[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationDetailDto extends ConversationDto {
  messages: MessageDto[];
}

/** Server-sent events on POST /api/conversations/:id/messages. */
export type ChatEvent =
  | { type: 'user'; message: MessageDto }
  | { type: 'status'; stage: 'searching' | 'reading' | 'writing' }
  | { type: 'text'; text: string }
  | { type: 'citation'; citation: CitationDto }
  | { type: 'done'; message: MessageDto; conversation: ConversationDto }
  | { type: 'error'; message: string };

export interface MeDto {
  user: { id: string; name: string; email: string };
  limits: { maxUploadMb: number; maxDocuments: number; dailyQuestions: number; maxPages: number };
  usage: { documents: number; questionsToday: number };
  /** False when today's shared free AI allowance is used up. */
  capacityAvailable: boolean;
  capacityResetsAt: string;
}

export interface ApiError {
  error: { code: string; message: string };
}
