// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * A voice note's bytes: what they really are, and how long they last.
 *
 * Nothing the sender's app says about a recording is trusted. Signal alone sends two
 * different containers both labelled `audio/aac`, and a length in a file's header is only a
 * claim, so what is counted here is the audio itself: every Opus packet, every AAC or MP3
 * frame, every entry in an MP4's sample table. It runs on whatever arrived, before anything
 * decodes it, so any input gets an answer: `null` for a file that is not one of these four or
 * does not hold together.
 *
 * shortcut: the audio is counted, not decoded, so a file made to be read differently by
 * ffmpeg (a bad page checksum, an MP4 edit list) can still hide a longer one. It is bounded
 * by the 2 MB limit and the engine's time limit; decode here if that is ever not enough.
 */

export type AudioExtension = 'ogg' | 'aac' | 'm4a' | 'mp3';

/** Which container these bytes are, by what they start with. */
export function audioExtension(buf: Buffer): AudioExtension | null {
  if (buf.length < 12) return null;
  if (buf.toString('latin1', 0, 4) === 'OggS') return 'ogg';
  if (buf.toString('latin1', 4, 8) === 'ftyp') return 'm4a';
  if (adtsFrame(buf, 0)) return 'aac';
  if (buf.toString('latin1', 0, 3) === 'ID3' || mp3Frame(buf, 0)) return 'mp3';
  return null;
}

const MEASURE: Record<AudioExtension, (buf: Buffer) => number> = {
  ogg: opusSeconds,
  aac: (buf) => frameSeconds(buf, 0, adtsFrame),
  m4a: mp4Seconds,
  mp3: (buf) => frameSeconds(buf, id3Length(buf), mp3Frame),
};

/** How long a recording lasts, or null when it is not one that can be measured. */
export function audioSeconds(buf: Buffer): number | null {
  const kind = audioExtension(buf);
  if (!kind) return null;
  try {
    const seconds = MEASURE[kind](buf);
    return seconds > 0 && Number.isFinite(seconds) ? seconds : null;
  } catch {
    return null; // it ran out part-way, or a rule below threw: not a whole file
  }
}

// ── Ogg/Opus: WhatsApp, Discord ──────────────────────────────────────────────────

const OPUS_RATE = 48_000;

/** One recording: a page out of place, a second stream or a join is not a voice note. */
function opusSeconds(buf: Buffer): number {
  let packets = 0; // finished so far; the first two are headers
  let counted = 0; // samples in the packets themselves
  let claimed = 0; // samples according to the pages
  let open = false; // a packet carries on into the next page
  for (let at = 0; at < buf.length; ) {
    const flags = buf.readUInt8(at + 5);
    if (buf.toString('latin1', at, at + 4) !== 'OggS' || buf.readUInt8(at + 4) !== 0) throw new Error('page');
    if (buf.readUInt32LE(at + 14) !== buf.readUInt32LE(14)) throw new Error('second stream');
    if (((flags & 2) !== 0) !== (at === 0) || ((flags & 1) !== 0) !== open) throw new Error('page order');
    claimed = Math.max(claimed, Number(buf.readBigInt64LE(at + 6)));

    const segments = buf.readUInt8(at + 26);
    let data = at + 27 + segments;
    for (let i = 0; i < segments; i++) {
      const length = buf.readUInt8(at + 27 + i);
      if (!open && packets === 0 && buf.toString('latin1', data, data + 8) !== 'OpusHead') throw new Error('not Opus');
      if (!open && packets >= 2 && length > 0) counted += opusSamples(buf, data, length);
      data += length;
      open = length === 255;
      if (!open) packets += 1;
    }
    if (data > buf.length) throw new Error('cut short');
    at = data;
  }
  const preSkip = buf.readUInt16LE(27 + buf.readUInt8(26) + 10); // in OpusHead, on the first page
  return (Math.max(counted, claimed) - preSkip) / OPUS_RATE;
}

/** Samples in one Opus packet, from its first byte or two (RFC 6716 §3.1). */
function opusSamples(buf: Buffer, at: number, length: number): number {
  const toc = buf.readUInt8(at);
  const config = toc >> 3;
  const frame =
    config < 12 ? [480, 960, 1920, 2880][config & 3]! : config < 16 ? [480, 960][config & 1]! : 120 << (config & 3);
  const code = toc & 3;
  if (code === 3) return length > 1 ? frame * (buf.readUInt8(at + 1) & 63) : 0;
  return code === 0 ? frame : frame * 2;
}

// ── AAC and MP3 frames, one after another: Signal on Android and on a computer ───

interface Frame {
  bytes: number;
  seconds: number;
}

/** What may follow the last frame: an ID3v1 tag is exactly this long. */
const MAX_TAIL = 128;

function frameSeconds(buf: Buffer, start: number, read: (buf: Buffer, at: number) => Frame | null): number {
  let seconds = 0;
  let at = start;
  while (at < buf.length) {
    const frame = read(buf, at);
    if (!frame) {
      if (buf.length - at <= MAX_TAIL) break;
      throw new Error('not a frame');
    }
    at += frame.bytes;
    if (at > buf.length) break; // the recorder stopped in the middle of the last one
    seconds += frame.seconds;
  }
  return seconds;
}

const AAC_RATES = [96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000, 7_350];

function adtsFrame(buf: Buffer, at: number): Frame | null {
  if (at + 7 > buf.length || buf[at] !== 0xff || (buf[at + 1]! & 0xf6) !== 0xf0) return null;
  const rate = AAC_RATES[(buf[at + 2]! >> 2) & 15];
  const bytes = ((buf[at + 3]! & 3) << 11) | (buf[at + 4]! << 3) | (buf[at + 5]! >> 5);
  if (!rate || bytes < 7) return null;
  return { bytes, seconds: (1024 * ((buf[at + 6]! & 3) + 1)) / rate };
}

const MP3_KBPS_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MP3_KBPS_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MP3_RATES = [44_100, 48_000, 32_000];

/** Layer III only. The frame count in a Xing header is never read: it may be wrong. */
function mp3Frame(buf: Buffer, at: number): Frame | null {
  if (at + 4 > buf.length || buf[at] !== 0xff || (buf[at + 1]! & 0xe6) !== 0xe2) return null;
  const version = (buf[at + 1]! >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
  const v1 = version === 3;
  const kbps = (v1 ? MP3_KBPS_V1 : MP3_KBPS_V2)[buf[at + 2]! >> 4];
  const baseRate = MP3_RATES[(buf[at + 2]! >> 2) & 3];
  if (version === 1 || !kbps || !baseRate) return null;
  const rate = v1 ? baseRate : version === 2 ? baseRate / 2 : baseRate / 4;
  const samples = v1 ? 1152 : 576;
  const padding = (buf[at + 2]! >> 1) & 1;
  return { bytes: Math.floor((samples * kbps * 125) / rate) + padding, seconds: samples / rate };
}

/** How much of the start is an ID3v2 tag. Its length is four bytes of seven bits each. */
function id3Length(buf: Buffer): number {
  if (buf.toString('latin1', 0, 3) !== 'ID3') return 0;
  const size = [6, 7, 8, 9].reduce((n, i) => n * 128 + (buf[i]! & 127), 0);
  return 10 + size + (buf[5]! & 0x10 ? 10 : 0); // a flag says the header is repeated at the end
}

// ── MP4: Signal on an iPhone ─────────────────────────────────────────────────────

type Span = [from: number, to: number];

/** The contents of each `type` box directly inside `span`. */
function* boxes(buf: Buffer, type: string, [from, to]: Span): Generator<Span> {
  for (let at = from; at + 8 <= to; ) {
    let size = buf.readUInt32BE(at);
    let header = 8;
    if (size === 1) {
      size = Number(buf.readBigUInt64BE(at + 8));
      header = 16;
    } else if (size === 0) size = to - at; // "the rest of it"
    if (size < header || at + size > to) throw new Error('box');
    if (buf.toString('latin1', at + 4, at + 8) === type) yield [at + header, at + size];
    at += size;
  }
}

function box(buf: Buffer, type: string, span: Span): Span {
  for (const found of boxes(buf, type, span)) return found;
  throw new Error('missing box');
}

/** `mvhd` and `mdhd` start the same way: version, two dates, ticks a second, length. */
function clock(buf: Buffer, [at]: Span): { rate: number; ticks: number } {
  return buf.readUInt8(at) === 1
    ? { rate: buf.readUInt32BE(at + 20), ticks: Number(buf.readBigUInt64BE(at + 24)) }
    : { rate: buf.readUInt32BE(at + 12), ticks: buf.readUInt32BE(at + 16) };
}

/** The longest of what the file, each track's timing table, and the number of frames say. */
function mp4Seconds(buf: Buffer): number {
  const file: Span = [0, buf.length];
  // Fragments add audio that none of the tables below mention. No phone records one.
  if (!boxes(buf, 'moof', file).next().done) throw new Error('fragmented');
  const moov = box(buf, 'moov', file);
  const movie = clock(buf, box(buf, 'mvhd', moov));
  let seconds = movie.ticks / movie.rate;
  let tracks = 0;
  for (const trak of boxes(buf, 'trak', moov)) {
    tracks += 1;
    const mdia = box(buf, 'mdia', trak);
    const { rate } = clock(buf, box(buf, 'mdhd', mdia));
    const tables = box(buf, 'stbl', box(buf, 'minf', mdia));

    const [stts, end] = box(buf, 'stts', tables);
    const entries = buf.readUInt32BE(stts + 4);
    // Held to its own box: tracks that all read on into each other's would take minutes.
    if (stts + 8 + entries * 8 > end) throw new Error('timing table');
    let ticks = 0;
    for (let i = 0; i < entries; i++) {
      ticks += buf.readUInt32BE(stts + 8 + i * 8) * buf.readUInt32BE(stts + 12 + i * 8);
    }
    // Every clock in the file could be wrong together, but an AAC frame is 1024 samples at
    // 96 kHz or less, so this many frames last at least this long.
    const frames = buf.readUInt32BE(box(buf, 'stsz', tables)[0] + 8);
    seconds = Math.max(seconds, ticks / rate, (frames * 1024) / 96_000);
  }
  if (tracks === 0) throw new Error('no track');
  return seconds;
}
