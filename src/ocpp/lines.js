// -----------------------------------------------------------------------------
// Newline-delimited JSON framing of the control link between the main
// container and the OCPP gateway (see gateway.js).
// -----------------------------------------------------------------------------

// A line carries one OCPP message (bounded to 1 MiB by the WebSocket side)
// plus a small envelope.
export const MAX_LINE_LENGTH = 2 * 1024 * 1024;

/**
 * Build a `data` listener (string chunks) that calls `onLine` once per
 * complete line. A line longer than MAX_LINE_LENGTH is dropped.
 * @param {(line: string) => void} onLine - Line callback.
 * @returns {(chunk: string) => void} The listener.
 */
export function createLineReader(onLine) {
  let pending = '';
  let skipping = false;
  return (chunk) => {
    pending += chunk;
    let index = pending.indexOf('\n');
    while (index !== -1) {
      const line = pending.slice(0, index);
      pending = pending.slice(index + 1);
      if (!skipping && line.trim()) {
        onLine(line);
      }
      skipping = false;
      index = pending.indexOf('\n');
    }
    if (pending.length > MAX_LINE_LENGTH) {
      pending = '';
      skipping = true;
    }
  };
}
