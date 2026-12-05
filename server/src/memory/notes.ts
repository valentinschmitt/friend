import type { Db } from "../db/client.js";
import type { Extraction } from "./extraction.js";
import { applyExtraction, type IngestSummary } from "./ingest.js";
import { extractionContext, type ExtractionContext } from "./queries.js";

export interface ExtractorInput {
  content: string;
  occurredAt: Date;
  context: ExtractionContext;
}

/** Transforme une note en extraction structurée (en vrai : un appel à Claude). */
export type Extractor = (input: ExtractorInput) => Promise<Extraction>;

export class NoteProcessingError extends Error {
  constructor(
    readonly noteId: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

export interface ProcessedNote {
  noteId: string;
  summary: IngestSummary;
}

/** Enregistre une note puis l'analyse. La note est gardée même si l'analyse échoue. */
export async function ingestNote(
  db: Db,
  extract: Extractor,
  input: { content: string; source: string; occurredAt?: Date },
): Promise<ProcessedNote> {
  const [note] = await db.query<{ id: string }>(
    `INSERT INTO notes (source, content, occurred_at) VALUES ($1, $2, $3) RETURNING id`,
    [input.source, input.content, (input.occurredAt ?? new Date()).toISOString()],
  );
  return processNote(db, extract, note!.id);
}

/** Analyse (ou ré-analyse après un échec) une note enregistrée. */
export async function processNote(db: Db, extract: Extractor, noteId: string): Promise<ProcessedNote> {
  const [note] = await db.query<{ id: string; content: string; occurred_at: Date | string; status: string }>(
    `SELECT id, content, occurred_at, status FROM notes WHERE id = $1`,
    [noteId],
  );
  if (!note) throw new Error(`Note introuvable : ${noteId}`);
  if (note.status === "processed") throw new Error("Cette note a déjà été analysée.");
  const occurredAt = new Date(note.occurred_at);

  try {
    const context = await extractionContext(db);
    const extraction = await extract({ content: note.content, occurredAt, context });
    const summary = await db.transaction(async (tx) => {
      const result = await applyExtraction(tx, extraction, { id: note.id, occurredAt });
      await tx.query(`UPDATE notes SET status = 'processed', error = NULL, extraction = $2::jsonb WHERE id = $1`, [
        note.id,
        JSON.stringify(extraction),
      ]);
      return result;
    });
    return { noteId: note.id, summary };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.query(`UPDATE notes SET status = 'failed', error = $2 WHERE id = $1`, [note.id, message]);
    throw new NoteProcessingError(note.id, err);
  }
}
