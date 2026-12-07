/**
 * Interactive prompts for the bench scripts.
 *
 * `readline/promises` rejects a pending `question()` with an `AbortError` when
 * the user presses Ctrl+C. On Ctrl+D (end of input) the interface closes and
 * the pending question never settles at all (Node 24), so `ask` also listens
 * for `close`. Both mean "stop", not "crash", so they come back as `null`.
 */
export type Asker = {
  question(query: string): Promise<string>;
  once?(event: 'close', listener: () => void): unknown;
  off?(event: 'close', listener: () => void): unknown;
};

/** True for the errors readline uses when the user interrupts or closes input. */
export function isInterrupt(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return err.name === 'AbortError' || code === 'ABORT_ERR' || code === 'ERR_USE_AFTER_CLOSE';
}

/** The user's answer, or null if they pressed Ctrl+C / Ctrl+D. Other errors are rethrown. */
export async function ask(rl: Asker, query: string): Promise<string | null> {
  let onClose: (() => void) | undefined;
  const closed = new Promise<null>((resolve) => {
    onClose = () => resolve(null);
    rl.once?.('close', onClose);
  });
  try {
    return await Promise.race([rl.question(query), closed]);
  } catch (err) {
    if (isInterrupt(err)) return null;
    throw err;
  } finally {
    rl.off?.('close', onClose!);
  }
}
