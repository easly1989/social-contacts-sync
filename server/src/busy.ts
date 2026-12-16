/*
  What writes the address book for a while, per session (issue #118): a sync, an undo and a
  bulk link from Review (and a duplicate scan, which only reads but shares its progress). Each works from the state it read, so they wait for each other.
  Counters in memory, not in the session cache: that one expires after an hour, and a sync
  can take longer; two of the same kind at once are counted, not merged.
*/

export type Writer = "sync" | "undo" | "bulk" | "scan";

const counts = new Map<string, number>();
const keyOf = (sessionId: string, writer: Writer) => `${sessionId}-${writer}`;

/** Marks the session as busy with `writer`; call the result when it ends (more than once is harmless). */
export function hold(sessionId: string, writer: Writer): () => void {
  const key = keyOf(sessionId, writer);
  counts.set(key, (counts.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (counts.get(key) ?? 1) - 1;
    if (left > 0) counts.set(key, left);
    else counts.delete(key);
  };
}

export const isHeld = (sessionId: string, writer: Writer): boolean => (counts.get(keyOf(sessionId, writer)) ?? 0) > 0;
