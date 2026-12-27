// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * Every byte of a response's body, or null once there are more than `maxBytes`. The far end
 * decides how much it sends, so nothing here waits for it to say how much that is.
 */
export async function readCapped(
  body: Response['body'] | AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<Buffer | null> {
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    // Node's stream can be read this way; the browser's type, which the dashboard is
    // checked with, does not say so.
    for await (const piece of (body ?? []) as AsyncIterable<Uint8Array>) {
      pieces.push(piece);
      size += piece.length;
      if (size > maxBytes) return null; // leaving the loop closes the connection
    }
    return Buffer.concat(pieces, size);
  } finally {
    // A second copy of what may be somebody's voice.
    for (const piece of pieces) piece.fill(0);
  }
}
