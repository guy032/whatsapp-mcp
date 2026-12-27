// A made-up Baileys, so a test can play WhatsApp's part in a session (see chat-export.test.mts). It buffers events the
// way the real one does: held back while buffering, dropped when the socket ends.
import { register } from 'node:module';
const stub = `
export const proto = {
  HistorySync: { HistorySyncType: { INITIAL_BOOTSTRAP: 0, FULL: 2, RECENT: 3, PUSH_NAME: 4 } },
  DeviceProps: { encode: (m) => m },
  WebMessageInfo: { StubType: { CIPHERTEXT: 2 } },
  Message: { AppStateSyncKeyData: { fromObject: (x) => x } },
};
export const DisconnectReason = { loggedOut: 401, connectionReplaced: 440 };
export const BufferJSON = { replacer: (k, v) => v, reviver: (k, v) => v };
export const initAuthCreds = () => ({});
export const normalizeMessageContent = (m) => m ?? undefined;
export const getContentType = (m) => m && Object.keys(m)[0];
export const jidNormalizedUser = (j) => j;
export const fetchLatestWaWebVersion = async () => ({ version: [2, 3000, 1] });
export const sockets = [];
export function makeWASocket(config) {
  let handler, held = null, ended = false;
  const send = (map) => { if (!ended) void handler(map); };
  const ev = {
    process: (h) => { handler = h; }, on() {},
    emit: (map) => { if (ended) return; if (held) held.push(map); else send(map); },
    buffer: () => { held ??= []; },
    flush: () => { const h = held; held = null; for (const m of h ?? []) send(m); return Boolean(h); },
  };
  const sock = { config, ev, get ended() { return ended; }, end: () => { ended = true; held = null; }, groupFetchAllParticipating: async () => ({}) };
  sockets.push(sock);
  return sock;
}
`;
register('data:text/javascript,' + encodeURIComponent(`
const url = 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(stub)});
export async function resolve(spec, ctx, next) {
  if (spec === '@whiskeysockets/baileys') return { url, shortCircuit: true };
  if (spec === 'qrcode-generator') return { url: 'data:text/javascript,export default () => ({})', shortCircuit: true };
  return next(spec, ctx);
}`));
