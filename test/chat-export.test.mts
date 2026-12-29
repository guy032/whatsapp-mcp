// Loading a chat exported from the phone: reading the file (chat-export.ts), filing it (Store.loadExport), and the
// Durable Object methods the page calls. Every name, number and message here is made up.
import { DatabaseSync } from 'node:sqlite';
import { likeness, parseExport, titleOf, zoneClock } from '../src/chat-export.ts';
import { Store, initSchema } from '../src/store.ts';
import { WhatsAppStore } from '../src/whatsapp-do.ts';
import { Vault } from '../src/vault.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' -> ' + JSON.stringify(detail)}`); if (!ok) failed++; };
const error = (f: () => unknown) => { try { f(); return ''; } catch (e: any) { return String(e.message); } };
const L = '\u200e', IL = 'Asia/Jerusalem', NOW = Date.UTC(2026, 11, 27) / 1000;
const utc = (...a: [number, number, number, number?, number?, number?]) => Date.UTC(...a) / 1000;
const parse = (lines: string[], zone = IL) => parseExport(lines.join('\r\n') + '\r\n', zone, NOW);

// ---------- reading the file ----------

const DANA = [
  `[31/12/2024, 23:59:50] Dana Levi: ${L}Messages and calls are end-to-end encrypted. Only people in this chat can read them.`,
  `[31/12/2024, 23:59:58] Dana Levi: Happy new year!`,
  `[01/01/2025, 0:00:07] Noa: thanks: you too\nand to the family\n\n[01/01/2020, 10:00:00] Dana Levi: is a line I am quoting`,
  `${L}[01/01/2025, 0:01:00] Dana Levi: ${L}image omitted`,
  `[01/01/2025, 0:02:00] Dana Levi: ${L}plan.pdf • ${L}3 pages ${L}document omitted`,
  `[01/01/2025, 0:03:00] Noa: ${L}<attached: 00000012-PHOTO-2025-01-01-00-03-00.jpg>`,
  `[01/01/2025, 0:04:00] Noa: lunch at 13 ${L}<This message was edited>`,
  `[01/01/2025, 0:05:00] Dana Levi: ${L}This message was deleted.`,
  `[01/01/2025, 0:06:00] Dana Levi: ${L}Missed voice call, ${L}Tap to call back`,
  `[01/01/2025, 0:07:00] Dana Levi: שנה טובה, נתראה מחר`,
  `[01/01/2025, 0:08:00] Dana Levi: ${L}Location: https://maps.google.com/?q=32.1,34.8`,
  `[01/01/2025, 0:09:00] Noa: they wrote image omitted there`,
];
{
  const x = parse(DANA), by = (n: number) => x.messages[n];
  check('iPhone: every message, without the encryption notice', x.messages.length === 11 && x.seconds, x.messages.length);
  check('local time becomes UTC', by(0).ts === utc(2024, 11, 31, 21, 59, 58), by(0));
  check('a message keeps its lines, its colons and the export it quotes', by(1).sender === 'Noa' && by(1).body === 'thanks: you too\nand to the family\n\n[01/01/2020, 10:00:00] Dana Levi: is a line I am quoting', by(1));
  check('files become the labels the store uses', by(2).body === '[image]' && by(3).body === '[document: plan.pdf]' && by(4).body === '[image]' && by(4).type === 'image', [by(2), by(3), by(4)]);
  check('the edited mark goes, the text stays', by(5).body === 'lunch at 13', by(5));
  check('a deleted message is just that', by(6).type === 'deleted' && by(6).body === '[deleted]', by(6));
  check('a call is marked as WhatsApp\'s words', by(7).type === 'notice' && by(7).body === '[Missed voice call, Tap to call back]', by(7));
  check('Hebrew comes through as written', by(8).body === 'שנה טובה, נתראה מחר', by(8));
  check('a place keeps its link', by(9).type === 'location' && by(9).body.includes('maps.google.com'), by(9));
  check('someone typing "image omitted" is not a photo', by(10).type === 'text', by(10));
  check('people, busiest first', x.people.length === 2 && x.people[0].name === 'Dana Levi' && x.people[0].messages === 6 && x.people[1].messages === 4, x.people);
}
{
  const x = parse([
    `31/12/2024, 23:59 - Messages and calls are end-to-end encrypted. Tap to learn more.`,
    `31/12/2024, 23:59 - Dana created group "Trip"`,
    `31/12/2024, 23:59 - Dana: <Media omitted>`,
    `01/01/2025, 08:00 - +972 50-000-0007: IMG-20250101-WA0001.jpg (file attached)\nlook`,
    `01/01/2025, 08:01 - Dana: This message was deleted`,
    `01/01/2025, 08:02 - Noa: hi`,
  ]);
  check('Android: names, files and deletions', !x.seconds && x.messages.map((m) => m.type).join() === 'notice,media,image,deleted,text', x.messages);
  check('Android: a caption stays with its photo', x.messages[2].body === '[image] look', x.messages[2]);
  check('Android: what WhatsApp wrote is nobody\'s', x.messages[0].sender === null && x.people.length === 3, x);
}
{
  const at = (s: string[]) => parse(s).messages.map((m) => new Date(m.ts * 1000).toISOString().slice(0, 16));
  check('American dates with AM and PM (and the narrow space before them)', at([`[12/5/24, 1:05:00\u202fPM] A: x`, `[12/25/24, 12:05:00\u202fAM] A: y`]).join() === '2024-12-05T11:05,2024-12-24T22:05', at([`[12/5/24, 1:05:00\u202fPM] A: x`, `[12/25/24, 12:05:00\u202fAM] A: y`]));
  check('an unclear date goes by the chat running forward', at([`[1/5/24, 10:00:00] A: x`, `[2/4/24, 10:00:00] A: y`, `[3/3/24, 10:00:00] A: z`])[2] === '2024-03-03T08:00');
  check('dots, and Hebrew AM and PM', at([`[5.11.2024, 9:30:00 אחה״צ] A: x`, `[25.11.2024, 9:30:00 לפנה״צ] A: y`]).join() === '2024-11-05T19:30,2024-11-25T07:30', at([`[5.11.2024, 9:30:00 אחה״צ] A: x`, `[25.11.2024, 9:30:00 לפנה״צ] A: y`]));
  check('year first', at([`[2024-11-05, 09:30:00] A: x`])[0] === '2024-11-05T07:30');
  check('impossible dates are refused', /dates/.test(error(() => parse([`[31/31/2024, 10:00:00] A: x`]))));
  check('another kind of file is refused', /doesn't look like/.test(error(() => parseExport('hello\nworld', IL))));
  check('a file that is too big is refused', /too big/.test(error(() => parseExport('x'.repeat(12_000_001), IL))));
}
{
  const c = zoneClock(IL); // clocks went back on 27 Oct 2024 at 02:00, forward on 29 Mar 2024 at 02:00
  check('summer time is an hour more', c(utc(2024, 6, 1, 12)) === utc(2024, 6, 1, 9) && c(utc(2024, 11, 1, 12)) === utc(2024, 11, 1, 10));
  check('the hour that happens twice goes by what came before', c(utc(2024, 9, 27, 1, 30)) === utc(2024, 9, 26, 22, 30) && c(utc(2024, 9, 27, 1, 30), utc(2024, 9, 26, 22, 50)) === utc(2024, 9, 26, 23, 30));
  check('the hour that never was is still a time', Math.abs(c(utc(2024, 2, 29, 2, 30)) - utc(2024, 2, 29, 0, 30)) <= 3600);
}
check('the chat\'s name comes from the file\'s', titleOf('WhatsApp Chat - Dana Levi.zip') === 'Dana Levi' && titleOf('WhatsApp Chat with Dana Levi (2).txt') === 'Dana Levi' && titleOf('_chat.txt') === '' && titleOf('צ׳אט WhatsApp עם דנה.zip') === 'דנה', titleOf('צ׳אט WhatsApp עם דנה.zip'));
check('text is compared without marks and spacing', likeness('text', `${L}hi   there`) === likeness('text', 'hi there') && likeness('image', '[image] a') === likeness('image', '[image]'));

// ---------- filing it ----------

function makeSql() {
  const db = new DatabaseSync(':memory:');
  const out = (r: any) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v]));
  const cursor = (rows: any[], rowsWritten = 0) => ({ toArray: () => rows, one: () => rows[0], rowsWritten, [Symbol.iterator]: () => rows[Symbol.iterator]() });
  return {
    db,
    sql: { exec(q: string, ...args: any[]) {
      if (!args.length && q.trim().split(';').filter((x) => x.trim()).length > 1) { db.exec(q); return cursor([]); }
      const stmt = db.prepare(q), a = args.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x));
      return /^\s*(select|with|pragma)/i.test(q) ? cursor((stmt.all(...a) as any[]).map(out)) : cursor([], Number(stmt.run(...a).changes));
    } } as any,
  };
}
const key = Buffer.alloc(32, 7).toString('base64');
const DANA_J = '972500000001@s.whatsapp.net', YOSSI_J = '972500000002@s.whatsapp.net', TRIP_J = '120363000000000001@g.us', NEW_J = '972500000009@s.whatsapp.net';
const M = (id: string, chat: string, ts: number, body: string, fromMe = false, participant?: string) => ({ key: { id, remoteJid: chat, fromMe, ...(participant ? { participant } : {}) }, messageTimestamp: ts, message: { conversation: body } }) as any;
const fresh = () => {
  const { db, sql } = makeSql();
  initSchema(sql);
  const store = new Store(sql, (fn) => fn(), Vault.fromBase64(key));
  store.ingestMessages([
    M('live1', DANA_J, utc(2024, 11, 31, 22, 7, 0), 'שנה טובה, נתראה מחר'),
    M('live2', DANA_J, utc(2024, 11, 31, 22, 9, 3), 'they wrote image omitted there', true),   // the phone's clock was 3 seconds off
    M('live3', DANA_J, utc(2024, 11, 31, 22, 4, 0), 'lunch at 12', true),                       // edited later
    M('live4', DANA_J, utc(2026, 11, 20), 'see you'),
    M('g1', TRIP_J, utc(2026, 11, 19), 'hey', false, YOSSI_J),
  ]);
  store.upsertContacts([{ id: DANA_J, name: 'Dana Levi' }, { id: YOSSI_J, name: 'Yossi' }]);
  store.upsertChatNames([{ id: TRIP_J, name: 'Trip' }]);
  return { db, sql, store };
};
const read = (s: Store, chat: string) => s.getMessages({ chat, limit: 500 }) as any[];

{
  const { sql, store } = fresh(), x = parse(DANA);
  store.search({ queries: ['nothing'], limit: 5 }); // builds the search index, so the load has to keep it up
  const { cursor } = store.whatsNew({ perChat: 5, maxChats: 5 });
  const r = store.loadExport(x, { chat: DANA_J, me: 'Noa' });
  check('only what is missing is added', r.added === 8 && r.known === 3, r);
  const got = read(store, DANA_J);
  check('in order, each on its own side', got.map((m) => m.sender).join() === 'Dana Levi,Me,Dana Levi,Dana Levi,Me,Me,Dana Levi,Dana Levi,Dana Levi,Dana Levi,Me,Dana Levi', got.map((m) => [m.sender, m.body]));
  check('WhatsApp\'s own copy of a message wins', got.some((m) => m.id === 'live3' && m.body === 'lunch at 12') && !got.some((m) => m.body === 'lunch at 13'));
  check('loading it again adds nothing', store.loadExport(x, { chat: DANA_J, me: 'Noa' }).added === 0);
  check('the wrong name is noticed, from what is already here', /Dana Levi isn't you/.test(error(() => store.loadExport(x, { chat: DANA_J, me: 'Dana Levi' }))));
  check('nothing was added by that', store.counts().messages === 13, store.counts());
  check('a chat says how much was loaded into it', store.exportTargets('Dana', 5)[0].loaded === 8);
  check('old messages are not news', store.whatsNew({ after: cursor, perChat: 5, maxChats: 5 }).total === 0);
  store.ingestMessages([M('live5', DANA_J, utc(2026, 11, 21), 'new one')]);
  check('and what arrives next still is', store.whatsNew({ after: cursor, perChat: 5, maxChats: 5 }).total === 1);
  const hits = store.search({ queries: ['family', 'שנה'], limit: 5 }).hits;
  check('search finds them', hits[0].length === 1 && hits[1].length === 1, hits);
  check('the chat still counts and dates right', (store.listChats('Dana', 5) as any[])[0].messages === 13 && (store.listChats('Dana', 5) as any[])[0].last_ts === utc(2026, 11, 21), store.listChats('Dana', 5));
  const dump = JSON.stringify(sql.exec(`SELECT * FROM messages`).toArray().map((m: any) => ({ ...m, data: Buffer.from(m.data).toString('latin1') })));
  check('nothing readable reaches the database', !/family|Dana|Noa|972500/.test(dump));
  check('taking it out leaves the rest', store.dropExport(DANA_J) === 8 && read(store, DANA_J).map((m) => m.id).join() === 'live3,live1,live2,live4,live5', read(store, DANA_J).map((m) => m.id));
  check('and search forgets it', store.search({ queries: ['family'], limit: 5 }).hits[0].length === 0);
}
{
  const { store } = fresh();
  const x = parse([
    `[01/02/2025, 10:00:00] Trip: ${L}You created this group`,
    `[01/02/2025, 10:00:01] Yossi: morning`, `[01/02/2025, 10:00:01] Yossi: morning`, `[01/02/2025, 10:00:02] ~Rona: hi all`,
    `[01/02/2025, 10:00:03] +972 50-000-0001: from Dana`, `[01/02/2025, 10:00:04] Noa: hi`,
  ]);
  const r = store.loadExport(x, { chat: TRIP_J, me: 'Noa' }), got = read(store, TRIP_J);
  check('group: the same words twice are two messages, the group\'s own line is left out', r.added === 5, r);
  check('group: known names, numbers and strangers', got.map((m) => m.sender).join() === 'Yossi,Yossi,Rona,Dana Levi,Me,Yossi', got.map((m) => m.sender));
  check('a group file is refused in a one-person chat', /from a group/.test(error(() => store.loadExport(x, { chat: DANA_J, me: 'Noa' }))));
  check('a name that isn\'t in the file is refused', /which name/.test(error(() => store.loadExport(x, { chat: TRIP_J, me: 'Someone' }))));
  check('no chat, or not a chat, is refused', /which chat/.test(error(() => store.loadExport(x, { chat: '', me: 'Noa' }))) && /which chat/.test(error(() => store.loadExport(x, { chat: 'status@broadcast', me: 'Noa' }))));
}
{
  const { store } = fresh();
  check('targets: by name, and with nothing stored yet', store.exportTargets('dana levi', 5)[0].jid === DANA_J && store.exportTargets('yossi', 5)[0].messages === 0, store.exportTargets('yossi', 5));
  check('targets: a full number that isn\'t here', store.exportTargets('+972 50-000-0009', 5)[0]?.jid === NEW_J, store.exportTargets('+972 50-000-0009', 5));
  const x = parse([`[03/02/2020, 10:00:00] Old Friend: long time`, `[13/02/2020, 10:00:00] Noa: indeed`]);
  store.loadExport(x, { chat: NEW_J, me: 'Noa' });
  check('a chat with nothing here so far starts, with the phone\'s name for it', (store.listChats('Old Friend', 5) as any[])[0]?.messages === 2, store.listChats(undefined, 9));
  check('a chat with a name keeps its own', (store.loadExport(x, { chat: DANA_J, me: 'Noa' }), store.chatName(DANA_J) === 'Dana Levi'));
}
{ // as big as an export gets, over blocks that already exist
  const { store, sql } = fresh();
  store.search({ queries: ['nothing'], limit: 5 });
  const lines: string[] = [];
  for (let i = 0; i < 40_000; i++) { const d = new Date((utc(2022, 0, 1) + i * 1800) * 1000).toISOString(); lines.push(`[${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}, ${d.slice(11, 19)}] ${i % 3 ? 'Dana Levi' : 'Noa'}: number${i} of a long talk`); }
  const t0 = Date.now(), x = parse(lines), t1 = Date.now();
  const r = store.loadExport(x, { chat: DANA_J, me: 'Noa' }), t2 = Date.now();
  check('40,000 messages load', r.added === 40_000, r);
  const again = store.loadExport(x, { chat: DANA_J, me: 'Noa' });
  console.log(`     read in ${t1 - t0} ms, filed in ${t2 - t1} ms, compared in ${Date.now() - t2} ms`);
  check('and are all recognised the second time', again.added === 0 && again.known === 40_000, again);
  const hits = store.search({ queries: ['number0', 'number12345', 'number39999'], limit: 3 }).hits;
  check('search finds the first, the middle and the last', hits.every((h) => h.length === 1), hits.map((h) => h.length));
  const n = sql.exec(`SELECT MAX(n) AS n FROM search_blocks`).toArray()[0].n;
  check('search blocks stay small', n <= 256, n);
}

// ---------- the methods the page calls ----------

{
  const { sql } = makeSql();
  const ctx = { storage: { sql, transactionSync: (fn: any) => fn(), setAlarm: async () => {}, getAlarm: async () => null }, waitUntil() {}, blockConcurrencyWhile: (fn: any) => fn() };
  const wa = new (WhatsAppStore as any)(ctx, { TIMEZONE: IL });
  wa.createAccount({ created: 1 }, 'UTC');
  wa.unlock(key);
  wa.store.upsertContacts([{ id: DANA_J, name: 'Dana Levi' }]);
  const text = DANA.join('\r\n'), look = wa.lookAtExport(text, 'WhatsApp Chat - Dana Levi.zip');
  check('a look stores nothing and works out the rest', look.me === 'Noa' && look.chats.length === 1 && look.chats[0].jid === DANA_J && look.messages === 10 && wa.store.counts().messages === 0, look);
  check('loading goes through', wa.loadExport(text, DANA_J, 'Noa').added === 11, wa.store.counts());
  check('the log has counts, not names', !/Dana|Noa|9725/.test(JSON.stringify(wa.events)), wa.events);
  check('and it can be taken out', wa.dropExport(DANA_J) === 11 && wa.store.counts().messages === 0);
  check('without the key nothing works', /locked/.test(error(() => { const w = new (WhatsAppStore as any)(ctx, {}); return w.loadExport(text, DANA_J, 'Noa'); })));
}

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
