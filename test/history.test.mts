// A first link receiving its history, played by a stand-in for Baileys (baileys-stub.mjs) against the real session
// and store. All messages are made up.
import { DatabaseSync } from 'node:sqlite';
import { mock } from 'node:test';
import * as baileys from '@whiskeysockets/baileys';
import { askForFullHistory, FULL_WAIT_MS, HistoryImport } from '../src/history.ts';
import { WhatsAppStore } from '../src/whatsapp-do.ts';

const { proto, sockets } = baileys as any;
const { INITIAL_BOOTSTRAP, RECENT, FULL, PUSH_NAME } = proto.HistorySync.HistorySyncType;

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' -> ' + JSON.stringify(detail)}`); if (!ok) failed++; };

function makeSql() {
  const db = new DatabaseSync(':memory:');
  const out = (r: any) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v]));
  const cursor = (rows: any[], rowsWritten = 0) => ({ toArray: () => rows, one: () => rows[0], rowsWritten, [Symbol.iterator]: () => rows[Symbol.iterator]() });
  return {
    exec(q: string, ...args: any[]) {
      if (!args.length && q.trim().split(';').filter((x) => x.trim()).length > 1) { db.exec(q); return cursor([]); }
      const stmt = db.prepare(q), a = args.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x));
      return /^\s*(select|with|pragma)/i.test(q) ? cursor((stmt.all(...a) as any[]).map(out)) : cursor([], Number(stmt.run(...a).changes));
    },
  };
}

// ---------- what a new link asks for ----------

const sent: any[] = [];
const props = { encode: (m: any) => { sent.push(m); return m; } };
askForFullHistory(props);
askForFullHistory(props);
const asking = { os: 'Mac OS', requireFullSync: true, historySyncConfig: { storageQuotaMb: 10240 } };
props.encode(asking);
check('a new link asks for ten years, keeping the rest of the request', sent[0].historySyncConfig.fullSyncDaysLimit === 3650 && sent[0].historySyncConfig.fullSyncSizeMbLimit === 2048 && sent[0].historySyncConfig.storageQuotaMb === 10240 && sent[0].os === 'Mac OS', sent[0]);
check('without changing the object it was given', !('fullSyncDaysLimit' in asking.historySyncConfig), asking);
props.encode({ requireFullSync: false, historySyncConfig: {} });
check('a link that asks for no full sync is left alone', !('fullSyncDaysLimit' in sent[1].historySyncConfig), sent[1]);
check('importing the session puts it in place in Baileys', proto.DeviceProps.encode(asking).historySyncConfig.fullSyncDaysLimit === 3650);

// ---------- knowing when it is all in ----------

{
  const h = new HistoryImport();
  check('nothing yet is not complete', !h.complete(1e9));
  h.announced(RECENT, 0); h.stored(RECENT, 100, 1000);
  h.stored(PUSH_NAME, 0, 2000);
  check('names arriving last do not undo the 100%', h.percent === 100);
  check('recent at 100% still waits for older history', !h.complete(2000 + FULL_WAIT_MS));
  check('and gives up when none comes', h.complete(2001 + FULL_WAIT_MS));
  h.announced(FULL, 3000);
  check('a chunk halfway in is busy, and the bar follows the older part', h.busy(4000) && h.percent === 0 && h.older);
  check('one that never lands stops counting', !h.busy(3000 + 60_000));
  h.stored(FULL, 100, 5000);
  check('both at 100% is complete at once', h.complete(5000));
}

// ---------- whole sessions, on a clock we turn ----------

const START = 1_790_000_000_000;
mock.timers.enable({ apis: ['Date'], now: START });
const realSet = globalThis.setInterval;
let ticks: (() => void)[] = [];
(globalThis as any).setInterval = (f: () => void, ms: number) => { if (ms !== 1000) return realSet(f, ms); ticks.push(f); return -1; };
console.log = ((log) => (...a: any[]) => { if (!String(a[0]).startsWith('{')) log(...a); })(console.log);
const settle = () => new Promise((r) => setImmediate(r));
const wait = async (s: number, each?: () => void) => { for (let i = 0; i < s; i++) { mock.timers.tick(1000); each?.(); for (const t of ticks) t(); await settle(); } };

let n = 0;
const DAY = 86_400;
const batch = (count: number, daysAgo: number) => Array.from({ length: count }, (_, i) => ({
  key: { id: `T${n++}`, remoteJid: '15550000001@s.whatsapp.net', fromMe: false }, messageTimestamp: Date.now() / 1000 - daysAgo * DAY + i, message: { conversation: `made-up message ${n}` },
}));

function begin(paired: boolean) {
  ticks = [];
  const sql = makeSql();
  const ctx: any = { storage: { sql, transactionSync: (f: any) => f(), setAlarm: async () => {}, deleteAlarm: async () => {}, deleteAll: async () => {} }, blockConcurrencyWhile: (f: any) => f() };
  const wa: any = new WhatsAppStore(ctx, {} as any);
  wa.createAccount({} as any, 'UTC');
  wa.unlock(Buffer.alloc(32, 7).toString('base64'));
  const link = () => { wa.auth.state.creds.me = { id: '15550000009@s.whatsapp.net' }; wa.auth.state.creds.account = {}; };
  if (paired) link();
  let result: any = null;
  const run = async () => { if (paired) { void wa.pull().then((r: any) => { result = r; }); } else { await wa.startPairing(); wa.session.then((r: any) => { result = r; }); } await settle(); };
  const sock = () => sockets.at(-1);
  const announce = (syncType: number) => sock().config.shouldSyncHistoryMessage({ syncType, directPath: '/made/up' });
  const land = (syncType: number, progress: number, messages: any[]) => sock().ev.emit({ 'messaging-history.set': { syncType, progress, messages, chats: [], contacts: [] } });
  return { wa, run, link, sock, announce, land, get result() { return result; } };
}
const up = { 'connection.update': { connection: 'open', receivedPendingNotifications: true } };

{
  const s = begin(false);
  await s.run();
  check('the older chunks are accepted, and asking by type alone starts nothing', s.sock().config.shouldSyncHistoryMessage({ syncType: FULL }) === true);
  await wait(60);
  check('still waiting for the scan', s.result === null);
  s.link();
  s.sock().ev.emit(up);
  s.announce(INITIAL_BOOTSTRAP); s.land(INITIAL_BOOTSTRAP, 5, batch(10, 1));
  s.announce(RECENT); s.land(RECENT, 100, batch(50, 60));
  await wait(120);
  check('it stays on for older history after the recent part', s.result === null);
  s.announce(FULL);
  await wait(50);
  check('and while a chunk downloads', s.result === null);
  s.land(FULL, 40, batch(100, 400));
  s.announce(FULL); s.land(FULL, 100, batch(100, 1000));
  check('the page shows how far the older part is', s.wa.pairStatus().progress === 100);
  await wait(12);
  check('then ends by itself, everything stored', s.result?.reason === 'idle' && s.result.added === 260 && s.wa.counts().messages === 260, s.result);
}
{
  const s = begin(false);
  await s.run(); s.link(); s.sock().ev.emit(up);
  s.announce(RECENT); s.land(RECENT, 100, batch(20, 60));
  await wait(FULL_WAIT_MS / 1000 + 10);
  check('a phone that sends no older history: ends as before, with what came', s.result?.reason === 'idle' && s.result.added === 20, s.result);
}
{
  const s = begin(false);
  await s.run(); s.link(); s.sock().ev.emit(up);
  let sentChunks = 0;
  await wait(13 * 60 + 5, () => { if (!s.result && Date.now() % 20_000 === 0) { s.announce(FULL); s.land(FULL, 10, batch(5, 500)); sentChunks++; } });
  check('an endless import stops after 13 minutes, inside the 15 an alarm gets', s.result?.reason === 'max_time' && s.result.ms <= 14 * 60_000 && s.result.added === sentChunks * 5, s.result);
}
{
  const s = begin(false);
  await s.run(); s.link(); s.sock().ev.emit(up);
  await wait(13 * 60 - 5);
  s.announce(FULL);
  await wait(30);
  check('at the limit, a chunk halfway in gets to finish', s.result === null);
  s.land(FULL, 10, batch(30, 500));
  await wait(2);
  check('and is stored', s.result?.reason === 'max_time' && s.result.added === 30, s.result);
}
{
  const s = begin(false);
  await s.run(); s.link(); s.sock().ev.emit(up);
  s.announce(FULL); s.sock().ev.buffer(); s.land(FULL, 10, batch(30, 500));
  check('a chunk can sit in the buffer', s.wa.counts().messages === 0);
  s.announce(FULL);
  check('the next one makes room for itself first', s.wa.counts().messages === 30);
  s.sock().ev.buffer(); s.land(FULL, 20, batch(30, 600));
  await wait(13 * 60 + 5);
  check('and nothing buffered is lost when the session ends', s.sock().ended && s.wa.counts().messages === 60, s.wa.counts().messages);
}
{
  const s = begin(true);
  await s.run(); s.sock().ev.emit(up);
  await wait(6);
  check('a plain pull is as short as before', s.result?.reason === 'idle' && s.result.ms < 7000, s.result);
}
{
  const s = begin(true);
  await s.run(); s.sock().ev.emit(up);
  for (let i = 0; i < 10; i++) { s.announce(FULL); await wait(30); s.land(FULL, i * 10, batch(10, 700 + i)); }
  check('a pull that finds more older history goes on past 3 minutes', s.result === null);
  await wait(6);
  check('and ends once it stops', s.result?.reason === 'idle' && s.result.added === 100, s.result);
}

// ---------- an import isn't news ----------

{
  const s = begin(true);
  const now = Date.now() / 1000;
  s.wa.store.ingestMessages(batch(5, 1));
  const c = s.wa.whatsNew({ since: 10 * DAY, perChat: 5, maxChats: 5 }).cursor;
  s.wa.store.ingestMessages([...batch(200, 300), ...batch(3, 2), ...batch(2, 0)]);
  const r = s.wa.whatsNew({ after: c, perChat: 5, maxChats: 5 });
  check('messages from an import are counted apart, late and new ones are listed', r.total === 5 && r.older === 200 && r.chats[0].messages.length === 5 && r.chats[0].messages.every((m: any) => m.ts > now - 4 * DAY), r);
  check('and the cursor is past all of them', s.wa.whatsNew({ after: r.cursor, perChat: 5, maxChats: 5 }).older === 0);
  const only = begin(true);
  only.wa.store.ingestMessages(batch(5, 300));
  const all = only.wa.whatsNew({ after: 0, perChat: 5, maxChats: 5 });
  check('with nothing known before, everything counts as new', all.total === 5 && all.older === 0, all);
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
