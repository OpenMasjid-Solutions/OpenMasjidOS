// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Voice notes: how long a recording really is, and what may be done with one.
 *
 * The recordings are built here, byte by byte, so a test can lie in one field at a time. The
 * Whisper server is a stand-in on this machine; the engine (which would start a container)
 * is replaced, and only ever hands out that address.
 */
import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-voice-'));
const dataDir = path.join(root, 'data');
fs.mkdirSync(path.join(dataDir, 'config'), { recursive: true });
fs.mkdirSync(path.join(root, 'tmp'));
process.env.OPENMASJID_DATA_DIR = dataDir;
// Our own temporary folder, so its listing is only ever about this file.
process.env.TMPDIR = path.join(root, 'tmp');

const req = createRequire(__filename);

type Job = (baseUrl: string, signal: AbortSignal) => Promise<unknown>;
const engine = {
  jobs: [] as string[],
  run: (async (job) => job(whisper.url, new AbortController().signal)) as (job: Job) => Promise<unknown>,
};
const engineFile = req.resolve('../src/ai/engine');
const stand = new Module(engineFile);
Object.assign(stand, {
  filename: engineFile,
  loaded: true,
  exports: { runJob: (kind: string, job: Job) => (engine.jobs.push(kind), engine.run(job)) },
});
req.cache[engineFile] = stand;

const { audioExtension, audioSeconds } = req('../src/ai/audio') as typeof import('../src/ai/audio');
const { readCapped } = req('../src/util/read-capped') as typeof import('../src/util/read-capped');
const { transcribe } = req('../src/ai/voice') as typeof import('../src/ai/voice');
const { AssistantError } = req('../src/ai/errors') as typeof import('../src/ai/errors');

const PROMPT =
  'Fajr, Dhuhr, Asr, Maghrib, Isha, Jumuah, Iqamah, Khutbah, Zakat, Sadaqah, Kiosk, Display, Masjid, Madrasa';
const MB2 = 2 * 1024 * 1024;

// ── recordings ───────────────────────────────────────────────────────────────────

const u16le = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32le = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

const CRC = Array.from({ length: 256 }, (_, i) => {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});

/** One Ogg page holding whole packets, checksum and all. */
function page(packets: Buffer[], granule: number, seq: number, o: { flags?: number; serial?: number; lacing?: number[] } = {}): Buffer {
  const lacing = o.lacing ?? packets.flatMap((p) => [...Array<number>(Math.floor(p.length / 255)).fill(255), p.length % 255]);
  const head = Buffer.alloc(27);
  head.write('OggS', 0, 'latin1');
  head[5] = o.flags ?? (seq === 0 ? 2 : 0);
  head.writeBigInt64LE(BigInt(granule), 6);
  head.writeUInt32LE(o.serial ?? 7, 14);
  head.writeUInt32LE(seq, 18);
  head[26] = lacing.length;
  const whole = Buffer.concat([head, Buffer.from(lacing), ...packets]);
  let crc = 0;
  for (const b of whole) crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ b) & 255]!) >>> 0;
  whole.writeUInt32LE(crc, 22);
  return whole;
}

const PRE_SKIP = 312;
const opusHead = Buffer.concat([Buffer.from('OpusHead\x01\x01', 'latin1'), u16le(PRE_SKIP), u32le(48_000), Buffer.alloc(3)]);
const opusTags = Buffer.concat([Buffer.from('OpusTags', 'latin1'), u32le(4), Buffer.from('test'), u32le(0)]);
/** 20 ms of mono speech, as WhatsApp and Discord record it: configuration 9, one frame. */
const opusPacket = Buffer.concat([Buffer.from([9 << 3]), Buffer.alloc(39, 0x5a)]);

function ogg(seconds: number, o: { claim?: number; serial?: number } = {}): Buffer {
  const pages = [page([opusHead], 0, 0, o), page([opusTags], 0, 1, o)];
  const total = Math.round(seconds * 50);
  for (let done = 0; done < total; ) {
    const n = Math.min(50, total - done);
    done += n;
    const granule = o.claim !== undefined ? o.claim * 48_000 + PRE_SKIP : done * 960 + PRE_SKIP;
    pages.push(page(Array<Buffer>(n).fill(opusPacket), granule, pages.length, o));
  }
  return Buffer.concat(pages);
}

function adtsFrame(bytes = 90, rate = 4): Buffer {
  const f = Buffer.alloc(bytes, 0x21);
  f.set([0xff, 0xf1, 0x40 | (rate << 2), 0x40 | (bytes >> 11), (bytes >> 3) & 255, ((bytes & 7) << 5) | 31, 0xfc]);
  return f;
}
const aac = (seconds: number) => Buffer.concat(Array<Buffer>(Math.round((seconds * 44_100) / 1024)).fill(adtsFrame()));

/** MPEG-1 layer III, 32 kbit/s at 44.1 kHz: 104 bytes and 1152 samples. */
function mp3Frame(): Buffer {
  const f = Buffer.alloc(104, 0x33);
  f.set([0xff, 0xfb, 0x10, 0xc0]);
  return f;
}
function mp3(seconds: number, o: { id3?: boolean; xingFrames?: number; tail?: Buffer } = {}): Buffer {
  const first = mp3Frame();
  if (o.xingFrames !== undefined) Buffer.concat([Buffer.from('Xing'), u32(1), u32(o.xingFrames)]).copy(first, 21);
  const id3 = Buffer.concat([Buffer.from('ID3\x04\0\0\0\0\x01\x02', 'latin1'), Buffer.alloc(130)]);
  const rest = Array<Buffer>(Math.round((seconds * 44_100) / 1152) - 1).fill(mp3Frame());
  return Buffer.concat([o.id3 ? id3 : Buffer.alloc(0), first, ...rest, o.tail ?? Buffer.alloc(0)]);
}

const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
};
interface Mp4 { v1?: boolean; moovFirst?: boolean; movieSays?: number; tableSays?: number; frames?: number; fragment?: boolean }
function m4a(seconds: number, o: Mp4 = {}): Buffer {
  const frames = o.frames ?? Math.round((seconds * 44_100) / 1024);
  const clock = (rate: number, ticks: number) =>
    o.v1
      ? Buffer.concat([Buffer.from([1, 0, 0, 0]), Buffer.alloc(16), u32(rate), u32(0), u32(ticks), Buffer.alloc(20)])
      : Buffer.concat([Buffer.alloc(12), u32(rate), u32(ticks), Buffer.alloc(20)]);
  const stbl = box(
    'stbl',
    box('stsd', Buffer.alloc(8)),
    box('stts', u32(0), u32(1), u32(frames), u32(Math.round(((o.tableSays ?? seconds) * 44_100) / frames))),
    box('stsz', u32(0), u32(90), u32(frames)),
  );
  const moov = box(
    'moov',
    box('mvhd', clock(1000, Math.round((o.movieSays ?? seconds) * 1000))),
    box('trak', box('mdia', box('mdhd', clock(44_100, Math.round((o.tableSays ?? seconds) * 44_100))), box('minf', stbl))),
  );
  const parts = [box('mdat', Buffer.alloc(frames * 90, 0x44)), moov];
  if (o.moovFirst) parts.reverse();
  if (o.fragment) parts.push(box('moof', Buffer.alloc(8)));
  return Buffer.concat([box('ftyp', Buffer.from('M4A \0\0\0\0', 'latin1')), ...parts]);
}

const about = (got: number | null, want: number) =>
  assert.ok(got !== null && Math.abs(got - want) < 0.1, `${got} should be about ${want}`);

// ── how long is it? ──────────────────────────────────────────────────────────────

test('each kind of recording is recognised by its bytes and measured', () => {
  const cases: [Buffer, string, number][] = [
    [ogg(5), 'ogg', 5],
    [aac(5), 'aac', 5],
    [m4a(5), 'm4a', 5],
    [m4a(5, { v1: true }), 'm4a', 5],
    [m4a(5, { moovFirst: true }), 'm4a', 5],
    [mp3(5), 'mp3', 5],
    [mp3(5, { id3: true }), 'mp3', 5],
    [mp3(5, { tail: Buffer.concat([Buffer.from('TAG'), Buffer.alloc(125)]) }), 'mp3', 5],
    // Recorders are stopped in the middle of a frame all the time.
    [aac(5).subarray(0, -40), 'aac', 5],
  ];
  for (const [bytes, kind, seconds] of cases) {
    assert.equal(audioExtension(bytes), kind);
    about(audioSeconds(bytes), seconds);
  }
});

test('Opus packets are timed from their own first bytes', () => {
  // [first byte, second byte, milliseconds]: silk 60, hybrid 10, celt 2.5, two frames, and
  // three 20 ms frames counted out in the second byte.
  for (const [toc, count, ms] of [[3 << 3, 0, 60], [12 << 3, 0, 10], [16 << 3, 0, 2.5], [(9 << 3) | 1, 0, 40], [(9 << 3) | 3, 3, 60]] as const) {
    const packets = Array<Buffer>(200).fill(Buffer.from([toc, count, 0, 0]));
    const file = Buffer.concat([page([opusHead], 0, 0), page([opusTags], 0, 1), page(packets, 0, 2)]);
    about(audioSeconds(file), (200 * ms) / 1000);
  }
});

test('A SHORT LENGTH IN THE HEADER DOES NOT LET A LONG RECORDING THROUGH', () => {
  about(audioSeconds(ogg(61, { claim: 1 })), 61);
  about(audioSeconds(mp3(61, { xingFrames: 10 })), 61);
  about(audioSeconds(m4a(61, { movieSays: 1 })), 61);
  // Every clock in the file wrong together: the number of frames still says it is not 1 s.
  assert.ok(audioSeconds(m4a(200, { movieSays: 1, tableSays: 1 }))! > 60);
  assert.equal(audioSeconds(m4a(1, { fragment: true })), null, 'audio in fragments is in none of the tables');
});

test('a length that is too long is believed as well', () => {
  about(audioSeconds(ogg(1, { claim: 61 })), 61);
  about(audioSeconds(m4a(1, { movieSays: 61 })), 61);
});

test('AN OGG FILE THAT IS MORE THAN ONE RECORDING IS REFUSED', () => {
  const two = [ogg(1), ogg(1, { serial: 8 })] as const;
  assert.equal(audioSeconds(Buffer.concat(two)), null, 'one after the other');
  assert.equal(audioSeconds(Buffer.concat([ogg(1), ogg(1)])), null, 'even with the same number');
  const [head, tags] = [page([opusHead], 0, 0), page([opusTags], 0, 1)];
  const other = page([opusPacket], 960, 2, { serial: 8 });
  assert.equal(audioSeconds(Buffer.concat([head, tags, other])), null, 'one inside the other');
  // A packet left open and never carried on is a packet that would not be counted.
  const open = page([Buffer.alloc(255, 72)], 960, 2, { lacing: [255] });
  assert.equal(audioSeconds(Buffer.concat([head, tags, open, page([opusPacket], 1920, 3)])), null);
  const vorbis = page([Buffer.from('\x01vorbis' + '\0'.repeat(23), 'latin1')], 0, 0);
  assert.equal(audioSeconds(Buffer.concat([vorbis, page([opusPacket], 960, 1)])), null, 'nor is it Vorbis');
});

test('anything else is not a recording', () => {
  const zip = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(400, 1)]);
  const html = Buffer.from(`<!doctype html><title>Not found</title>${'<p>x</p>'.repeat(50)}`);
  const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(400, 1)]);
  const playlist = Buffer.from('#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n');
  const hidden = Buffer.concat([Buffer.from('ID3\x04\0\0\0\0\0\0', 'latin1'), playlist, Buffer.alloc(300)]);
  const wav = Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVEfmt ', 'latin1'), Buffer.alloc(400)]);
  for (const junk of [Buffer.alloc(0), Buffer.alloc(500), zip, html, png, playlist, hidden, wav, Buffer.from('OggS'), Buffer.from('ID3')]) {
    assert.equal(audioSeconds(junk), null);
  }
  // Recordings with something else on the end, or in the middle.
  for (const bytes of [aac(1), mp3(1), ogg(1), m4a(1)]) {
    assert.equal(audioSeconds(Buffer.concat([bytes, zip])), null);
    assert.equal(audioSeconds(Buffer.concat([bytes, html, bytes])), null);
  }
});

/** The same numbers every run. */
function random(seed: number): (max: number) => number {
  let s = seed;
  return (max) => {
    s = (Math.imul(s, 1_103_515_245) + 12_345) >>> 0;
    return (s >>> 8) % max;
  };
}

test('A LENGTH THAT GOES NOWHERE IS REFUSED, not read for ever', () => {
  const still = adtsFrame();
  still.set([0x40, 0, 0x1f], 3); // a frame of no bytes
  assert.equal(audioSeconds(Buffer.concat([aac(1), still, aac(1)])), null);
  // A box whose length is in the long form, and is nothing.
  const nothing = Buffer.concat([u32(1), Buffer.from('free'), Buffer.alloc(8)]);
  assert.equal(audioSeconds(Buffer.concat([box('ftyp', Buffer.alloc(8)), nothing, m4a(1)])), null);
});

test('NO INPUT MAKES IT THROW, HANG, OR ANSWER ANYTHING BUT A LENGTH OR NULL', () => {
  const next = random(42);
  const check = (buf: Buffer) => {
    const got = audioSeconds(buf);
    assert.ok(got === null || (Number.isFinite(got) && got > 0), String(got));
  };
  const good = [ogg(1), aac(1), mp3(1, { id3: true }), m4a(1), m4a(1, { v1: true, moovFirst: true })];
  for (const file of good) {
    for (let cut = 0; cut < file.length; cut += cut < 400 ? 1 : 97) check(file.subarray(0, cut));
    for (let i = 0; i < 1500; i++) {
      const bent = Buffer.from(file);
      for (let flips = 1 + next(4); flips > 0; flips--) bent[next(i % 2 ? 300 : bent.length)]! ^= 1 << next(8);
      check(bent);
    }
  }
  for (let i = 0; i < 3000; i++) {
    const noise = Buffer.from(Array.from({ length: next(300) }, () => next(256)));
    [Buffer.from('OggS\0\x02', 'latin1'), Buffer.from('\0\0\0\x08ftyp', 'latin1'), Buffer.from([0xff, 0xf1]), Buffer.from([0xff, 0xfb]), Buffer.from('ID3')][i % 5]!.copy(noise);
    check(noise);
  }
});

test('A FULL-SIZED FILE BUILT TO BE SLOW IS STILL MEASURED AT ONCE', () => {
  const fill = (head: Buffer, piece: Buffer) => {
    const n = Math.floor((MB2 - head.length) / piece.length);
    return Buffer.concat([head, ...Array<Buffer>(n).fill(piece)]);
  };
  const ftyp = box('ftyp', Buffer.alloc(8));
  // Thousands of tracks, each claiming a timing table that runs on through all the others.
  const clock = Buffer.concat([Buffer.alloc(12), u32(1000), u32(1000)]);
  const greedy = box('trak', box('mdia', box('mdhd', clock), box('minf', box('stbl', box('stts', u32(0), u32(120_000)), box('stsz', u32(0), u32(1), u32(1))))));
  const cases = {
    'tiny AAC frames': fill(Buffer.alloc(0), adtsFrame(7)),
    'tiny Ogg pages': Buffer.concat([page([opusHead], 0, 0), page([opusTags], 0, 1), ...Array<Buffer>(60_000).fill(page([Buffer.from([72])], 1, 2))]),
    'empty boxes': fill(ftyp, box('free')),
    'greedy tracks': Buffer.concat([ftyp, box('moov', box('mvhd', clock), fill(Buffer.alloc(1000), greedy).subarray(1000))]),
  };
  for (const [name, file] of Object.entries(cases)) {
    const from = performance.now();
    audioSeconds(file);
    assert.ok(performance.now() - from < 2_000, name);
  }
  assert.ok(audioSeconds(cases['tiny AAC frames'])! > 60, 'and two megabytes of those is far too long');
});

test('a body is read up to the limit and not a byte further, and its pieces are wiped', async () => {
  const pieces = [Buffer.alloc(10, 1), Buffer.alloc(10, 2), Buffer.alloc(10, 3)];
  let given = 0;
  async function* body() { for (const p of pieces) { given += 1; yield p; } }
  assert.equal((await readCapped(body(), 30))!.length, 30);
  assert.ok(pieces.every((p) => p.every((b) => b === 0)));
  given = 0;
  assert.equal(await readCapped(body(), 15), null);
  assert.equal(given, 2, 'the third was never asked for');
});

// ── what was said ────────────────────────────────────────────────────────────────

const SAID = 'Restart the display please';
interface Part { filename?: string; bytes: Buffer }
const whisper = {
  url: '',
  requests: [] as { path: string; parts: Record<string, Part> }[],
  answer: ((res) => res.end(JSON.stringify({ text: ` ${SAID}\n` }))) as (res: http.ServerResponse) => void,
};
const server = http.createServer((r, res) => {
  const chunks: Buffer[] = [];
  r.on('data', (c: Buffer) => chunks.push(c));
  r.on('end', () => {
    const raw = Buffer.concat(chunks).toString('latin1');
    const boundary = /boundary=(.+)$/.exec(r.headers['content-type'] ?? '')![1]!;
    const parts: Record<string, Part> = {};
    for (const piece of raw.split(`--${boundary}`).slice(1, -1)) {
      const at = piece.indexOf('\r\n\r\n');
      const head = piece.slice(0, at);
      parts[/ name="([^"]*)"/.exec(head)![1]!] = {
        filename: /filename="([^"]*)"/.exec(head)?.[1],
        bytes: Buffer.from(piece.slice(at + 4, -2), 'latin1'),
      };
    }
    whisper.requests.push({ path: `${r.method} ${r.url}`, parts });
    whisper.answer(res);
  });
});

const said: unknown[][] = [];
const real = { log: console.log, error: console.error };
before(async () => {
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  whisper.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});
const defaults = { answer: whisper.answer, run: engine.run };
beforeEach(() => {
  process.env.OPENMASJID_LOG_LEVEL = 'debug';
  console.log = (...a: unknown[]) => void said.push(a);
  console.error = (...a: unknown[]) => void said.push(a);
  said.length = 0;
  whisper.requests.length = 0;
  engine.jobs.length = 0;
  Object.assign(whisper, { answer: defaults.answer });
  Object.assign(engine, { run: defaults.run });
});
afterEach(() => Object.assign(console, real));

interface Sent { bytes?: number | null; seconds?: number | null; sound: Buffer | Error }
function note({ bytes = null, seconds = null, sound }: Sent) {
  const asked: number[] = [];
  const voice = {
    mimeType: 'audio/ogg; codecs=opus',
    bytes,
    seconds,
    fetch: async (max: number) => {
      asked.push(max);
      if (sound instanceof Error) throw sound;
      return sound;
    },
  };
  return { voice, asked };
}

/** It was refused with a plain sentence, and that sentence and the log's word for it give
 *  nothing away. Returns the word. */
async function refused(voice: Parameters<typeof transcribe>[0]): Promise<string> {
  let code = '';
  await assert.rejects(transcribe(voice), (err) => {
    assert.ok(err instanceof AssistantError, String(err));
    assert.match(err.message, /[Pp]lease/);
    for (const secret of [SAID, whisper.url, '127.0.0.1']) assert.ok(!`${err.message} ${err.code}`.includes(secret));
    code = err.code;
    return true;
  });
  return code;
}
const wiped = (b: Buffer) => assert.ok(b.every((x) => x === 0), 'the recording is still in memory');

test('a voice note is turned into words, with exactly the questions Whisper is meant to be asked', async () => {
  for (const [sound, name] of [[ogg(2), 'voice.ogg'], [aac(2), 'voice.aac'], [m4a(2), 'voice.m4a'], [mp3(2), 'voice.mp3']] as const) {
    const copy = Buffer.from(sound);
    whisper.requests.length = 0;
    const { voice, asked } = note({ sound, bytes: sound.length, seconds: 2 });
    assert.equal(await transcribe(voice), SAID);
    assert.deepEqual(asked, [MB2]);
    assert.equal(whisper.requests.length, 1);
    const { path: where, parts } = whisper.requests[0]!;
    assert.equal(where, 'POST /inference');
    const text = Object.fromEntries(Object.entries(parts).filter(([k]) => k !== 'file').map(([k, v]) => [k, v.bytes.toString()]));
    assert.deepEqual(text, { response_format: 'json', temperature: '0', language: 'auto', prompt: PROMPT });
    assert.equal(parts.file!.filename, name, 'our own name for it, from what it is');
    assert.ok(parts.file!.bytes.equals(copy), 'and every byte of it arrives');
    wiped(sound);
  }
  assert.deepEqual(engine.jobs, Array(4).fill('whisper'));
});

test('A RECORDING THAT SAYS IT IS TOO BIG OR TOO LONG IS NEVER FETCHED', async () => {
  const big = note({ sound: ogg(1), bytes: MB2 + 1 });
  assert.equal(await refused(big.voice), 'too-big');
  const long = note({ sound: ogg(1), bytes: 100, seconds: 60.5 });
  assert.equal(await refused(long.voice), 'too-long');
  assert.deepEqual([...big.asked, ...long.asked], []);
});

test('ONE THAT LIES ABOUT IT IS REFUSED BEFORE THE ENGINE IS WOKEN', async () => {
  const cases: [Sent, string][] = [
    [{ sound: Buffer.concat([ogg(1), Buffer.alloc(MB2)]), bytes: 1000 }, 'too-big'],
    [{ sound: ogg(61) }, 'too-long'],
    [{ sound: ogg(61, { claim: 1 }), seconds: 1 }, 'too-long'],
    [{ sound: aac(61), seconds: 3 }, 'too-long'],
    [{ sound: mp3(61, { xingFrames: 2 }), seconds: 3 }, 'too-long'],
    [{ sound: m4a(61, { movieSays: 3 }), seconds: 3 }, 'too-long'],
    [{ sound: Buffer.from('PK\x03\x04' + 'x'.repeat(400), 'latin1') }, 'not-a-recording'],
    [{ sound: Buffer.from('<html>Sign in</html>'.repeat(30)) }, 'not-a-recording'],
    [{ sound: ogg(1).subarray(0, 60) }, 'not-a-recording'],
    [{ sound: Buffer.alloc(0) }, 'not-a-recording'],
  ];
  for (const [sent, code] of cases) {
    assert.equal(await refused(note(sent).voice), code);
    wiped(sent.sound as Buffer);
  }
  assert.deepEqual(engine.jobs, []);
  assert.equal(whisper.requests.length, 0);
});

test('one that cannot be fetched says so, and not why in the sender’s hearing', async () => {
  const code = await refused(note({ sound: Object.assign(new Error(`GET ${whisper.url}/k failed`), { code: 'ECONNREFUSED' }) }).voice);
  assert.equal(code, 'not-fetched (ECONNREFUSED)');
});

test('WHATEVER WHISPER ANSWERS, A FAILURE IS A PLAIN SENTENCE AND THE RECORDING IS GONE', async () => {
  let closed = false;
  const answers: [string, (res: http.ServerResponse) => void][] = [
    ['whisper-500', (res) => res.writeHead(500).end('{"error":"FFmpeg conversion failed."}')],
    ['whisper-404', (res) => res.writeHead(404).end('File Not Found (/inference)')],
    ['whisper-302', (res) => res.writeHead(302, { location: '/elsewhere' }).end()],
    ['whisper-unreadable', (res) => res.end('<html>')],
    ['whisper-unreadable', (res) => res.end('null')],
    ['whisper-unreadable', (res) => res.end('{"text":42}')],
    ['whisper-unreadable', (res) => {
      // Never stops talking, so only a limit on what is read ends this.
      const more = () => { while (res.write(`{"text":"${SAID}`.padEnd(16_384))); };
      res.on('drain', more).on('close', () => (closed = true));
      more();
    }],
    ['engine-failed (ECONNRESET)', (res) => void res.socket!.destroy()],
  ];
  for (const [code, answer] of answers) {
    whisper.answer = answer;
    const sound = ogg(1);
    assert.equal(await refused(note({ sound }).voice), code);
    wiped(sound);
  }
  assert.equal(whisper.requests.length, answers.length, 'nothing was asked twice, or sent on elsewhere');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(closed, 'and the endless answer was hung up on');
});

test('RUNNING OUT OF TIME WIPES THE RECORDING TOO, whichever of us notices first', async () => {
  whisper.answer = () => {}; // never
  const stop = async (job: Job) => {
    const late = new AbortController();
    setTimeout(() => late.abort(), 40);
    return job(whisper.url, late.signal);
  };
  engine.run = stop;
  let sound = ogg(1);
  assert.equal(await refused(note({ sound }).voice), 'engine-failed (ABORT_ERR)');
  wiped(sound);

  engine.run = (job) => stop(job).catch(() => { throw new AssistantError('timed-out', 'That took too long. Please type it.'); });
  sound = ogg(1);
  assert.equal(await refused(note({ sound }).voice), 'timed-out', 'the engine’s own words are kept');
  wiped(sound);

  // Time was up while the engine was still starting: a recording already wiped is not sent.
  whisper.requests.length = 0;
  engine.run = (job) => job(whisper.url, AbortSignal.abort());
  assert.equal(await refused(note({ sound: ogg(1) }).voice), 'engine-failed (ABORT_ERR)');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(whisper.requests.length, 0);

  engine.run = async () => { throw new AssistantError('busy', 'Please try again in a minute.'); };
  sound = ogg(1);
  assert.equal(await refused(note({ sound }).voice), 'busy');
  wiped(sound);
});

test('silence is not turned into words', async () => {
  const nothing = ['', ' \n ', '[BLANK_AUDIO]', '[ Silence ]', ' (music)\n', '*Music*', '♪ ♪', '...', '\u200b\ufeff',
    '[BLANK_AUDIO]\n[BLANK_AUDIO]', PROMPT, ` ${PROMPT}.`, 'Kiosk, Display, Masjid'];
  for (const text of nothing) {
    whisper.answer = (res) => res.end(JSON.stringify({ text }));
    assert.equal(await refused(note({ sound: ogg(1) }).voice), 'nothing-heard', JSON.stringify(text));
  }
});

test('words are kept whole, on one line, with nothing hidden in them', async () => {
  const cases: [string, string][] = [
    [' Restart the\n display. ', 'Restart the display.'],
    ['stop\u200b the\u202e kiosk\u0007', 'stop the kiosk'],
    ['Is the masjid display on?', 'Is the masjid display on?'],
    ['Fajr', 'Fajr'],
    ['Display Fajr Iqamah', 'Display Fajr Iqamah'],
    ['(music) restart the display', '(music) restart the display'],
    ['ڈسپلے دوبارہ چلائیں', 'ڈسپلے دوبارہ چلائیں'],
    ['x'.repeat(512), 'x'.repeat(512)],
  ];
  for (const [text, want] of cases) {
    whisper.answer = (res) => res.end(JSON.stringify({ text }));
    assert.equal(await transcribe(note({ sound: ogg(1) }).voice), want);
  }
  whisper.answer = (res) => res.end(JSON.stringify({ text: 'x'.repeat(513) }));
  assert.equal(await refused(note({ sound: ogg(1) }).voice), 'too-many-words', 'never cut short');
});

test('A VOICE NOTE NEVER TOUCHES THE DISK, AND NOTHING OF IT IS LOGGED', async () => {
  const listing = () => (fs.readdirSync(root, { recursive: true }) as string[]).sort();
  const found = listing();
  assert.equal(os.tmpdir(), path.join(root, 'tmp'));
  const during: string[][] = [];
  for (const answer of [defaults.answer, (res: http.ServerResponse) => void res.writeHead(500).end(SAID)]) {
    whisper.answer = (res) => {
      during.push(listing());
      answer(res);
    };
    await transcribe(note({ sound: ogg(2) }).voice).catch(() => {});
  }
  await refused(note({ sound: Buffer.alloc(500, 1) }).voice);
  assert.deepEqual([...during, listing()], [found, found, found]);
  assert.deepEqual(said, [], 'not a line, at any level');
});
