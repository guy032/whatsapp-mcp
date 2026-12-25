/**
 * Whether WhatsApp lets the installed Baileys in: the same throwaway connection as src/canary.ts, with fresh keys and
 * no account, until WhatsApp offers a QR code. Nothing is linked. Runs package code, so it gets no secrets.
 *   ok        WhatsApp accepts the version Baileys announces
 *   degraded  it refuses that version, but the live one works, and the server falls back to it by itself
 *   down      neither works
 */
import { fetchLatestWaWebVersion, initAuthCreds, makeWASocket } from '@whiskeysockets/baileys';
import { output, summary } from './lib.mjs';

const quiet = { level: 'silent', child: () => quiet, trace() {}, debug() {}, info() {}, warn() {}, error() {} };

async function probe(version) {
  let sock, timer;
  try {
    return await new Promise((resolve) => {
      timer = setTimeout(() => resolve('timeout'), 25_000);
      const keys = { get: async () => ({}), set: async () => {} };
      sock = makeWASocket({ ...(version ? { version } : {}), auth: { creds: initAuthCreds(), keys }, logger: quiet, markOnlineOnConnect: false, getMessage: async () => undefined });
      sock.ev.on('connection.update', (u) => {
        if (u.qr) resolve('ok');
        else if (u.connection === 'close') resolve(`closed_${Number(u.lastDisconnect?.error?.output?.statusCode)}`);
      });
    });
  } catch {
    return 'error';
  } finally {
    clearTimeout(timer);
    try { sock?.end(undefined); } catch {}
  }
}

async function health() {
  let bundled;
  for (let i = 0; i < 3; i++) { // anything but a clear refusal may be a blip
    if (i) await new Promise((r) => setTimeout(r, 20_000));
    bundled = await probe();
    if (bundled === 'ok') return 'ok';
    if (bundled === 'closed_405') break;
  }
  if (bundled !== 'closed_405') return 'down';
  const live = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10_000) }).catch(() => null);
  return live?.isLatest && (await probe(live.version)) === 'ok' ? 'degraded' : 'down';
}

const result = await health();
output({ health: result });
summary(`- WhatsApp connection check: ${result}`);
process.exit(0); // a socket may still be closing
