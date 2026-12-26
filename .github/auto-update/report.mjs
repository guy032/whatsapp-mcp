/**
 * Decides whether the owner hears about this run. The rule: only when something serious can't be settled without them.
 * Each reason has an id, and the same reason comes back at most once a week. Everything else stays in the run's summary.
 */
import { output, plain, shortHash, summary, unpack } from './lib.mjs';
import { brokenParts, recentIds, refusedLastTime } from './history.mjs';

const e = process.env;
const d = e.DETAILS ? JSON.parse(unpack(e.DETAILS)) : null;
const reasons = [];
const tell = (key, text) => reasons.push({ id: shortHash(key), text });

const live = Boolean(e.RELEASED) && e.DEPLOY === 'success';
const why = !d ? '' : d.blocked ? `a fixed safety rule stopped it (${d.blocked})`
  : d.heldBefore ? 'the review held it back earlier'
  : e.TEST_OK !== 'true' ? 'it failed the checks'
  : e.VERDICT === 'hold' ? `the AI review held it back: ${plain(e.REVIEW_SUMMARY)}`
  : !e.VERDICT ? 'the AI review gave no answer'
  : !e.RELEASED ? 'it could not be put on main'
  : e.DEPLOY === 'failed' ? 'Cloudflare could not build it'
  : 'Cloudflare did not confirm the build';

if (d) {
  for (const f of d.serious.unfixed) {
    tell(`flaw ${f.id}`, `${f.package} has a ${f.severity} security flaw with no safe fix yet: ${f.title}. Decide whether to pause the server until there is one.`);
  }
  if (d.kind === 'security' && d.serious.fixed && !live) tell(`stuck ${e.ID}`, `A fix for a serious security flaw is ready, but ${why}. Decide whether to put it in.`);
  if (e.WHATSAPP === 'down' && !(live && d.kind.startsWith('baileys')) && (await refusedLastTime())) {
    tell('whatsapp down', `WhatsApp has refused the connection library two days in a row. ${d.newerBaileys ? `Version ${d.newerBaileys} is out. Decide whether to take it now.` : 'No newer version is out yet.'}`);
  }
}
if (e.RELEASED && e.DEPLOY === 'failed' && e.REVERTED !== 'true') tell(`broken ${e.RELEASED}`, 'An update failed to build and could not be taken back out. The server still runs the version before it.');
if (e.RELEASED && !['success', 'failed'].includes(e.DEPLOY)) tell(`unseen ${e.RELEASED}`, 'An update went onto main, but Cloudflare never confirmed it. Check that the server runs the newest version.');
if (e.TELL_OWNER === 'true') tell(`upstream ${e.UPSTREAM_HEAD}`, `The original project fixed something that matters for your copy: ${plain(e.UPSTREAM_SUMMARY)}`);

/** The lock in front of the server, seen as a stranger. Says nothing about where the server is. */
async function lock(address) {
  const look = async (path) => {
    const r = await fetch(new URL(path, address), { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    const to = r.headers.get('location');
    return r.status === 403 || (r.status === 302 && to && new URL(to, address).hostname.endsWith('.cloudflareaccess.com'));
  };
  for (const path of ['/', '/setup', '/authorize', '/mcp', '/token']) if (!(await look(path))) return false;
  return true;
}
let locked = 'not checked, no address is set';
if (e.SERVER_URL) {
  try { locked = (await lock(e.SERVER_URL)) ? 'closed' : 'OPEN'; } catch { locked = 'could not be reached'; }
  if (locked === 'OPEN') tell('lock open', 'The lock in front of your server let a stranger through. Check Cloudflare Access now.');
}

const parts = await brokenParts(['Look for updates', 'AI review', 'Read upstream']);
if (parts.length) tell(`parts ${parts}`, `The automatic updates themselves need care: "${parts.join('" and "')}" failed three times in a row. If it is the AI part, check its sign-in and credit in the Claude Console.`);

const told = await recentIds('Needs your decision');
const fresh = reasons.filter((r) => r.id === shortHash('lock open') || !told.has(r.id)); // an open lock comes back daily
output({
  alert: fresh.map((r) => r.id).join(' '),
  text: fresh.map((r) => plain(r.text, 700)).join(' '),
  // Remembered so the same change isn't reviewed again tomorrow. A missing review isn't a hold: that is tried again.
  held: e.VERDICT === 'hold' || (e.VERDICT && d?.kind === 'routine' && e.ESSENTIAL !== 'true') || (e.RELEASED && e.DEPLOY === 'failed') ? e.ID : '',
});
summary([
  '### Result',
  `- ${live ? 'An update went live.' : d?.kind && d.kind !== 'none' ? `Not put in: ${d.kind === 'routine' && e.VERDICT === 'pass' && e.ESSENTIAL !== 'true' ? 'not essential' : why}.` : 'Nothing to put in.'}`,
  `- Lock in front of the server: ${locked}`,
  ...reasons.map((r) => `- ${told.has(r.id) ? 'Already told: ' : ''}${plain(r.text, 700)}`),
].join('\n'));
