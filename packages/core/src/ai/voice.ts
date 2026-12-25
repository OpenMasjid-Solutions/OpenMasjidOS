// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What was said in a voice note, from the Whisper running on this machine.
 *
 * The recording is only ever in this process's memory, and is let go as soon as it has been
 * used, whatever became of it. What is decoded here is overwritten too; the message WhatsApp's
 * gateway puts a short recording inside is text, which cannot be. It is never written to disk,
 * and neither the sound nor the words are ever logged. Everything that can be refused is refused before the engine is
 * woken: a size or a length that is too much, and bytes that are not a recording.
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { VoiceNote } from '../commands/types';
import { readCapped } from '../util/read-capped';
import { audioExtension, audioSeconds, type AudioExtension } from './audio';
import { runJob } from './engine';
import { AssistantError } from './errors';

const MAX_VOICE_BYTES = 2 * 1024 * 1024;
const MAX_VOICE_SECONDS = 60;
/** The gate's limit for a typed command, so a spoken one cannot be longer. */
const MAX_WORDS_CHARS = 512;
/** Far more than a minute of speech, in any alphabet. */
const MAX_ANSWER_BYTES = 64 * 1024;

/** Words Whisper would otherwise spell its own way. */
const PROMPT =
  'Fajr, Dhuhr, Asr, Maghrib, Isha, Jumuah, Iqamah, Khutbah, Zakat, Sadaqah, Kiosk, Display, Masjid, Madrasa';

const tooBig = () =>
  new AssistantError('too-big', 'That voice note is too big for me. Please keep it under a minute, or type it.');
const tooLong = () =>
  new AssistantError('too-long', 'That voice note is over a minute long. Please send a shorter one, or type it.');
const unclear = (code: string) =>
  new AssistantError(code, "I couldn't work that voice note out. Please try again or type it.");

/** What was said in a voice note. Throws an AssistantError when it cannot be used. */
export async function transcribe(voice: VoiceNote): Promise<string> {
  if ((voice.bytes ?? 0) > MAX_VOICE_BYTES) throw tooBig();
  if ((voice.seconds ?? 0) > MAX_VOICE_SECONDS) throw tooLong();

  let audio: Buffer | null = null;
  try {
    const recording = (audio = await voice.fetch(MAX_VOICE_BYTES));
    if (recording.length > MAX_VOICE_BYTES) throw tooBig();
    const kind = audioExtension(recording);
    const seconds = audioSeconds(recording);
    if (!kind || seconds === null) throw unclear('not-a-recording');
    if (seconds > MAX_VOICE_SECONDS) throw tooLong();
    return tidy(await runJob('whisper', (baseUrl, signal) => askWhisper(baseUrl, recording, kind, signal)));
  } catch (err) {
    if (err instanceof AssistantError) throw err;
    // The kind of failure only: a message could quote the address it was fetched from.
    const { code, name } = err as NodeJS.ErrnoException;
    const why = typeof code === 'string' ? code : name;
    if (audio) throw unclear(`engine-failed (${why})`);
    throw new AssistantError(`not-fetched (${why})`, "I couldn't get that voice note. Please send it again or type it.");
  } finally {
    audio?.fill(0);
  }
}

/**
 * Written straight to the socket with node:http. `fetch` copies whatever body it is given,
 * and nothing here could overwrite that copy afterwards.
 */
async function askWhisper(baseUrl: string, audio: Buffer, kind: AudioExtension, signal: AbortSignal): Promise<string> {
  const boundary = `----omos-${randomUUID()}`;
  const field = (name: string, value: string) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const head = Buffer.from(
    field('response_format', 'json') +
      field('temperature', '0') +
      field('language', 'auto') +
      field('prompt', PROMPT) +
      // Our own name for it: the sender's could be anything.
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.${kind}"\r\n` +
      'Content-Type: application/octet-stream\r\n\r\n',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);

  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = http.request(
      new URL('/inference', baseUrl),
      {
        method: 'POST',
        signal,
        agent: false,
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'content-length': head.length + audio.length + tail.length,
        },
      },
      resolve,
    );
    req.on('error', reject);
    req.write(head);
    req.write(audio);
    req.end(tail);
  });
  const answer = await readCapped(res, MAX_ANSWER_BYTES);
  if (res.statusCode !== 200) throw unclear(`whisper-${res.statusCode}`);
  let words: unknown;
  try {
    words = (JSON.parse(answer?.toString('utf8') ?? '') as { text?: unknown } | null)?.text;
  } catch {
    /* too long to be an answer, or not one */
  }
  if (typeof words !== 'string') throw unclear('whisper-unreadable');
  return words;
}

/** One line of what was really said, or a reason there is none. */
function tidy(raw: string): string {
  const text = raw
    .replace(/(?![\t\n\v\f\r])\p{C}/gu, '') // control, zero-width and other invisible characters
    .replace(/\s+/g, ' ')
    .trim();
  // Never cut short: what was left would be acted on as if it were the whole of it.
  if (text.length > MAX_WORDS_CHARS) {
    throw new AssistantError('too-many-words', 'That was a long one. Please keep it short, or type it.');
  }
  // Whisper describes silence ("[BLANK_AUDIO]", "(music)") or repeats its own prompt.
  const said = wordsOf(text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' '));
  const echo = said.trim().split(' ').length >= 3 && wordsOf(PROMPT).includes(said);
  if (!said.trim() || echo) {
    throw new AssistantError('nothing-heard', "I couldn't hear any words in that. Please try again or type it.");
  }
  return text;
}

/** Just the words, in lower case with a space on each side, so whole words are compared. */
const wordsOf = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `;
