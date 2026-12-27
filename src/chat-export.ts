/**
 * Reads the text file inside WhatsApp's own "Export chat", the official way to get at messages older than a linked
 * device is sent. Only parsing here, no storage: Store.loadExport files the result.
 *
 * iPhone:   [31/12/2024, 23:59:59] Dana: Happy new year     (inside a zip, as _chat.txt)
 * Android:  31/12/2024, 23:59 - Dana: Happy new year
 *
 * The file says less than WhatsApp itself: times are the phone's local time with no zone, dates follow the phone's
 * region (31/12 or 12/31), people are only the names in that phone's contacts, and files are just "image omitted".
 * WhatsApp puts an invisible left-to-right mark in front of what it wrote itself, which is how "image omitted" is told
 * apart from someone typing those words.
 */

export interface ExportedMessage {
  /** Unix seconds. */
  ts: number;
  /** The name in front of the message, as the phone shows it. Null for a line that is nobody's ("You created this group"). */
  sender: string | null;
  /** The same types the store uses, plus 'media' (a file, kind not said) and 'notice' (written by WhatsApp, not a person). */
  type: string;
  body: string;
}
export interface ChatExport {
  messages: ExportedMessage[];
  /** Who wrote something, most messages first. */
  people: { name: string; messages: number }[];
  /** Does the file give seconds? An Android one stops at the minute. */
  seconds: boolean;
}

const LRM = '\u200e';
const MARKS = '[\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069\\ufeff]*';
const DATE = `(\\d{1,4})${MARKS}[./-]\\s?${MARKS}(\\d{1,2})${MARKS}[./-]\\s?${MARKS}(\\d{1,4})\\.?`;
const TIME = `(\\d{1,2})[:.](\\d{2})(?:[:.](\\d{2}))?(?:\\s*${MARKS}([ap]\\.?\\s?m\\.?|לפנה["״]צ|אחה["״]צ))?`;
const STAMP = `${DATE}${MARKS},?\\s+${MARKS}${TIME}${MARKS}`;
const IPHONE = new RegExp(`^${MARKS}\\[${MARKS}${STAMP}\\]\\s?(.*)$`, 'i');
const ANDROID = new RegExp(`^${MARKS}${STAMP}\\s+[-\\u2013]\\s(.*)$`, 'i');

/** Text without the invisible direction marks WhatsApp adds, which would get in the way of searching and comparing. */
const plain = (s: string) => s.replace(/[\u200e\u202a-\u202e\u2066-\u2069\ufeff]/g, '');

const KINDS: [string, RegExp][] = [
  ['sticker', /sticker|מדבקה|סטיקר/i], ['image', /image|photo|תמונה/i], ['video', /video|gif|סרטון|וידאו/i],
  ['audio', /audio|voice|ptt|שמע|אודיו|קולי/i], ['contact', /contact|איש קשר/i], ['document', /document|מסמך/i],
];
const kindOf = (s: string) => KINDS.find(([, re]) => re.test(s))?.[0];
/** What a file is, from its name: 00000012-PHOTO-2024-12-31-23-59-59.jpg, IMG-20241231-WA0001.jpg, plan.pdf. */
function fileKind(name: string): string {
  const named = /^\d+-(PHOTO|VIDEO|GIF|AUDIO|STICKER)-/i.exec(name)?.[1];
  if (named) return kindOf(named)!;
  const ext = name.split('.').pop()!.toLowerCase();
  if (ext === 'webp') return 'sticker';
  if (/^(jpe?g|png|heic|gif)$/.test(ext)) return 'image';
  if (/^(mp4|mov|3gp)$/.test(ext)) return 'video';
  if (/^(opus|m4a|mp3|ogg|aac)$/.test(ext)) return 'audio';
  if (ext === 'vcf') return 'contact';
  return 'document';
}
const label = (kind: string, rest: string, file?: string) => `[${kind}${file ? `: ${file}` : ''}]${rest ? ` ${rest}` : ''}`;

/** A message's text as the store would have kept it, or null for WhatsApp's encryption notice, which every chat has. */
export function readBody(raw: string, iphone: boolean): { type: string; body: string } | null {
  let s = raw.replace(/\s*\u200e<[^<>\n]*(edited|נערכ)[^<>\n]*>\s*$/i, '');
  const said = (t: string) => plain(t).replace(/[ \t]{2,}/g, ' ').trim();

  // a file that came along: <attached: 00000012-PHOTO-….jpg>, or on Android IMG-….jpg (file attached)
  const at = /\u200e?<[^<>:\n]{2,24}:\s*(\d{5,}-[^<>\n]+)>/.exec(s) ?? (iphone ? null : /^\u200e?([^\n]+\.\w{2,5}) \([^()\n]+\)(?=\n|$)/.exec(s));
  if (at) {
    const file = plain(at[1]).trim(), kind = fileKind(file);
    return { type: kind, body: label(kind, said(s.replace(at[0], ' ')), kind === 'document' ? file.replace(/^\d{5,}-/, '') : undefined) };
  }
  // a file left out: "image omitted", or "plan.pdf • 3 pages document omitted"
  const out = /\u200e([^\u200e\n]{2,24}?) ?(omitted|הושמט[הו]?)(?=\s|$)/i.exec(s);
  if (iphone && out) {
    const kind = kindOf(out[1]) ?? 'media';
    const rest = said(s.replace(out[0], ' '));
    return kind === 'document' ? { type: kind, body: label(kind, '', rest.replace(/\s*•.*$/s, '') || 'file') } : { type: kind, body: label(kind, rest) };
  }
  if (!iphone && /^<[^<>\n]*(omitted|הושמט|לא נכלל)[^<>\n]*>$/i.test(said(s))) return { type: 'media', body: '[media]' };

  const own = s.startsWith(LRM); // WhatsApp's own words
  s = said(s);
  if (own || !iphone) {
    if (s.length < 90 && /^(this message was deleted|you deleted this message|הודעה זו נמחקה|ההודעה נמחקה|מחקת הודעה זו|מחקת את ההודעה)/i.test(s)) return { type: 'deleted', body: '[deleted]' };
  }
  if (own) {
    if (/end-to-end|מקצה לקצה/i.test(s)) return null;
    const place = /^[^\n:]{3,16}:\s*(https:\/\/maps\S+)$/.exec(s);
    if (place) return { type: 'location', body: `[location] ${place[1]}` };
    if (/^(POLL|סקר):/i.test(s)) return { type: 'poll', body: `[poll: ${s.replace(/^[^:]*:\s*/, '').replace(/\s*\n\s*/g, ' / ')}]` };
    return s ? { type: 'notice', body: `[${s}]` } : null;
  }
  return s ? { type: 'text', body: s } : null;
}

type Order = 'dmy' | 'mdy' | 'ymd';
type Stamp = { a: number; b: number; c: number; h: number; mi: number; s: number };
const year = (n: number) => (n < 100 ? 2000 + n : n);
const read = (t: Stamp, o: Order) => (o === 'ymd' ? [year(t.a), t.b, t.c] : o === 'dmy' ? [year(t.c), t.b, t.a] : [year(t.c), t.a, t.b]);
const realDate = ([y, m, d]: number[]) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate() && y >= 2009;

/**
 * Is 03/04 the 3rd of April or the 4th of March? Whichever makes every date real and, if both do, the one where the
 * chat runs forward in time and doesn't end in the future. Still a tie (all on one day, say): day first.
 */
function dateOrder(stamps: Stamp[], now: number): Order {
  const score = (o: Order) => {
    let bad = 0, last = -Infinity;
    for (const t of stamps) {
      const d = read(t, o);
      if (!realDate(d)) return Infinity;
      const at = Date.UTC(d[0], d[1] - 1, d[2], t.h, t.mi, t.s) / 1000;
      if (at < last - 86_400 || at > now + 2 * 86_400) bad++;
      last = at;
    }
    return bad;
  };
  const best = (['dmy', 'mdy', 'ymd'] as Order[]).map((o) => ({ o, n: score(o) })).sort((x, y) => x.n - y.n)[0];
  if (best.n === Infinity) throw new Error("Some dates in this file don't make sense, so nothing was loaded.");
  return best.o;
}

/** Local time in a zone to Unix seconds. In the hour that happens twice each autumn, `after` picks the one that keeps the chat in order. */
export function zoneClock(zone: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const cache = new Map<number, number>();
  const offset = (t: number) => { // seconds ahead of UTC at t; zones change on a quarter hour
    const q = Math.floor(t / 900);
    let v = cache.get(q);
    if (v === undefined) {
      const p = Object.fromEntries(f.formatToParts(q * 900_000).map((x) => [x.type, Number(x.value)]));
      v = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - q * 900;
      cache.set(q, v);
    }
    return v;
  };
  return (wall: number, after = -Infinity): number => {
    const offs = [...new Set([offset(wall - 86_400), offset(wall + 86_400)])];
    const fits = offs.filter((o) => offset(wall - o) === o).map((o) => wall - o).sort((x, y) => x - y);
    return fits.find((t) => t >= after) ?? fits[fits.length - 1] ?? wall - offs[0]; // the skipped hour in spring fits neither
  };
}

/** The most text taken at once. WhatsApp itself stops an export at about 40,000 messages, well under this. */
export const MAX_EXPORT_CHARS = 12_000_000;

export function parseExport(text: string, zone: string, now = Date.now() / 1000): ChatExport {
  if (text.length > MAX_EXPORT_CHARS) throw new Error('This file is too big. Export the chat without media and try again.');
  const lines = text.split('\n');
  const first = lines.slice(0, 200).map((l) => l.replace(/\r$/, '')).find((l) => IPHONE.test(l) || ANDROID.test(l));
  if (first === undefined) throw new Error("This doesn't look like a chat exported from WhatsApp.");
  const iphone = IPHONE.test(first), head = iphone ? IPHONE : ANDROID;
  // An iPhone ends each message with \r\n and the lines within one with \n. Where that holds, only what follows \r\n can
  // start a message, so a message that quotes a line of another export isn't split into made-up ones.
  const strict = lines.some((l) => l.endsWith('\r') && head.test(l.slice(0, -1)));

  type Raw = Stamp & { rest: string };
  const raws: Raw[] = [];
  let seconds = false, cut = true;
  for (const l of lines) {
    const line = l.endsWith('\r') ? l.slice(0, -1) : l;
    const m = !strict || cut ? head.exec(line) : null;
    cut = l.endsWith('\r');
    if (!m) { if (raws.length) raws[raws.length - 1].rest += '\n' + line; continue; }
    if (m[6] !== undefined) seconds = true;
    let h = Number(m[4]);
    if (m[7]) h = (h % 12) + (/^p|^אחה/i.test(m[7]) ? 12 : 0);
    raws.push({ a: Number(m[1]), b: Number(m[2]), c: Number(m[3]), h, mi: Number(m[5]), s: Number(m[6] ?? 0), rest: m[8] });
  }

  const order = dateOrder(raws, now), toUtc = zoneClock(zone);
  const messages: ExportedMessage[] = [];
  const counts = new Map<string, number>();
  let last = -Infinity;
  for (const r of raws) {
    const [y, mo, d] = read(r, order);
    const ts = toUtc(Date.UTC(y, mo - 1, d, r.h, r.mi, r.s) / 1000, last);
    last = ts;
    const rest = r.rest.replace(/\n+$/, '');
    // "Dana: hi". An Android line with no name in front is WhatsApp's own.
    const named = /^([^\n]*?): ?([\s\S]*)$/.exec(rest);
    const sender = named ? plain(named[1]).replace(/^~\s*/, '~').trim() : null;
    const b = named && sender ? readBody(named[2], iphone) : readBody(LRM + rest, iphone);
    if (!b) continue;
    messages.push({ ts, sender: sender || null, ...b });
    if (sender && b.type !== 'notice') counts.set(sender, (counts.get(sender) ?? 0) + 1);
  }
  const people = [...counts].map(([name, n]) => ({ name, messages: n })).sort((x, y) => y.messages - x.messages);
  return { messages, people, seconds };
}

/** Who a chat is with, from the file's name: "WhatsApp Chat - Dana.zip", "WhatsApp Chat with Dana (1).txt". */
export function titleOf(file: string): string {
  const s = plain(file).replace(/\u200f/g, '').replace(/\.(zip|txt)$/i, '').replace(/\s*\(\d+\)$/, '').trim();
  const m = /^.*?whatsapp.*?(?:\s[-\u2013]\s|\swith\s|\sעם\s)(.+)$/i.exec(s);
  return (m ? m[1] : /whatsapp|^_?chat$/i.test(s) ? '' : s).trim();
}

/**
 * A message as something to compare: the store writes a mention as the number and the phone as the name, and a file is
 * only its kind.
 */
export function likeness(type: string, body: string): string {
  if (type === 'media' || /^(image|video|audio|document|sticker|contact|location|poll|deleted)$/.test(type)) return `#${type}`;
  return plain(body).replace(/\u200f/g, '').replace(/\s+/g, ' ').trim();
}
