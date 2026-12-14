/** Opaque keyset cursor: the (timestamp, id) of the last row of a page. */
export type CursorKey = { at: Date; id: string };

export function encodeCursor(key: CursorKey): string {
  return Buffer.from(JSON.stringify({ at: key.at.toISOString(), id: key.id })).toString('base64url');
}

export class InvalidCursorError extends Error {}

export function decodeCursor(cursor: string): CursorKey {
  try {
    const raw = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { at: string; id: string };
    const at = new Date(raw.at);
    if (Number.isNaN(at.getTime()) || typeof raw.id !== 'string') throw new Error('bad cursor');
    return { at, id: raw.id };
  } catch {
    throw new InvalidCursorError('Invalid cursor');
  }
}

export type Page<T> = { items: T[]; nextCursor: string | null };
