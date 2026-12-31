/**
 * Decides whether the owner hears about this run. The rule: only when there is something serious to decide, and then
 * the message says what the choice is, what each answer means, and which one looks right. Anything the owner can't
 * change by answering stays in the run's summary. The same decision comes back at most once a week.
 */
import { WAIT_DAYS, output, plain, shortHash, short, summary, unpack } from './lib.mjs';
import { brokenParts, recentIds, refusedLastTime } from './history.mjs';

const SERVER = 'your WhatsApp server';
const e = process.env;
const d = e.DETAILS ? JSON.parse(unpack(e.DETAILS)) : null;
const decisions = [];
const quiet = [];
/**
 * One decision. keys: what it's remembered by. ask: a question that yes or no answers. yes, no: what each one means.
 * suggest: which one, and why if it isn't plain. page: more for the run's page, never needed to decide.
 */
const decide = (keys, { ask, yes, no, suggest, page = [] }) => decisions.push({ ids: [keys].flat().map((k) => shortHash(k)), ask, yes, no, suggest, page });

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
  const flaw = (f) => `${f.package}, ${f.severity}: ${f.title} (${f.advisory})`;
  const names = (list) => {
    const packages = [...new Set(list.map((f) => f.package))];
    return `${list.length > 1 ? `${list.length} security flaws` : 'a security flaw'} in ${short(packages.slice(0, 2).join(' and '), 60)}${packages.length > 2 ? ' and others' : ''}`;
  };
  // A flaw that can at worst stop the server is no reason to stop it ourselves, so there is nothing to decide.
  const worse = d.serious.unfixed.filter((f) => !f.onlyStops);
  const inside = worse.filter((f) => f.server);
  const tools = worse.filter((f) => !f.server && f.build);
  for (const f of d.serious.unfixed.filter((x) => !inside.includes(x) && !tools.includes(x))) {
    quiet.push(`Nothing to decide about ${flaw(f)}: ${f.server ? 'it can only slow or stop the server, not open it' : f.build ? 'it can only slow or stop a build' : 'the server does not use that code'}. The fix goes in by itself once there is one.`);
  }
  if (inside.length) {
    const critical = inside.some((f) => f.severity === 'critical');
    decide(inside.map((f) => `flaw ${f.id}`), {
      ask: `Pause ${SERVER} until there is a fix for ${names(inside)}?`,
      yes: 'Claude can\'t read your WhatsApp until then.',
      no: 'It stays on behind its lock, and someone might use the flaw to get at your messages.',
      suggest: critical ? 'YES.' : 'NO for now, and have Claude check if the flaw can really be used here.',
      page: inside.map(flaw),
    });
  }
  if (tools.length) {
    decide(tools.map((f) => `flaw ${f.id}`), {
      ask: `Stop putting changes live on ${SERVER} until there is a fix for ${names(tools)}, used only to build it?`,
      yes: 'The server keeps running as it is, and gets no updates until then.',
      no: 'The next update is built with the flawed tool.',
      suggest: 'YES.',
      page: tools.map(flaw),
    });
  }
  if (d.kind === 'security' && d.serious.fixed && !live && (!e.RELEASED || e.REVERTED === 'true')) {
    decide(`stuck ${e.ID}`, {
      ask: `Have Claude look at a security fix for ${SERVER} that could not go in by itself?`,
      yes: 'Claude finds out what is wrong and asks you before anything goes live.',
      no: 'The server runs on with a known serious flaw, and this is tried again daily.',
      suggest: 'YES.',
      page: [`Why it waits: ${why}.`, ...d.fixed.map(flaw)],
    });
  }
  if (e.WHATSAPP === 'down' && !(live && d.kind.startsWith('baileys')) && (await refusedLastTime())) {
    const tried = d.kind.startsWith('baileys');
    if (!d.newerBaileys) quiet.push('WhatsApp has refused the connection two days in a row, and no newer version of the library is out yet. Nothing to decide until there is one.');
    else if (tried) {
      decide('whatsapp down', {
        ask: 'Have Claude repair the connection to WhatsApp? It was refused two days in a row, and the update for it could not go in by itself.',
        yes: 'Claude finds out what is wrong and asks you before anything goes live.',
        no: 'Claude sees no new WhatsApp messages until an update gets through.',
        suggest: 'YES.',
        page: [`Newest version of the library: ${d.newerBaileys}. Why the update waits: ${why}.`],
      });
    } else {
      decide('whatsapp down', {
        ask: `Put in the new WhatsApp library now, before its ${WAIT_DAYS} days of waiting are over? WhatsApp refused the connection two days in a row.`,
        yes: 'Claude tests it, and new messages may come in again.',
        no: `Claude sees no new WhatsApp messages until about ${d.newerBaileysOn}, when it is tried by itself.`,
        suggest: 'YES, if you need WhatsApp before then.',
        page: [`Version ${d.newerBaileys}.`],
      });
    }
  }
}
if (e.RELEASED && e.DEPLOY === 'failed' && e.REVERTED !== 'true') {
  decide(`broken ${e.RELEASED}`, {
    ask: `Have Claude take out an update that ${SERVER} could not be built with?`,
    yes: 'Updates can go in again.',
    no: 'The server runs on as it was, but gets no more updates, security fixes included.',
    suggest: 'YES.',
  });
}
if (e.RELEASED && !['success', 'failed'].includes(e.DEPLOY)) {
  decide(`unseen ${e.RELEASED}`, {
    ask: `Have Claude check if today's update reached ${SERVER}? Cloudflare never confirmed it.`,
    yes: 'Claude looks and tells you which version runs.',
    no: 'The server may be running without its newest fixes.',
    suggest: 'YES.',
  });
}
if (e.TELL_OWNER === 'true') {
  decide(`upstream ${e.UPSTREAM_HEAD}`, {
    ask: `Take over a fix from the project ${SERVER} is copied from? ${short(e.UPSTREAM_SUMMARY, 170)}`,
    yes: 'Claude prepares it and asks you before it goes live.',
    no: 'Your server stays as it is.',
    suggest: 'YES.',
    page: [plain(e.UPSTREAM_SUMMARY, 700)],
  });
}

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
  if (locked === 'OPEN') {
    decide('lock open', {
      ask: `Switch ${SERVER} off until its lock is repaired? The lock let a stranger through today.`,
      yes: 'Claude can\'t read your WhatsApp until the lock works again.',
      no: 'Only the server\'s own sign-in keeps strangers from your messages.',
      suggest: 'YES, right away.',
      page: ['The lock is Cloudflare Access.'],
    });
  }
}

const parts = await brokenParts(['Look for updates', 'AI review', 'Read upstream']);
if (parts.length) {
  decide(`parts ${parts}`, {
    ask: `Have Claude repair the automatic updates of ${SERVER}? They failed three times in a row.`,
    yes: 'Claude finds out why and asks you before anything goes live.',
    no: 'The server runs on, but may get no more updates, security fixes included.',
    suggest: 'YES.',
    page: [`What failed: ${parts.join(', ')}. If it is the AI part, check its sign-in and credit in the Claude Console.`],
  });
}

const told = await recentIds('Needs your decision');
const isNew = (r) => r.ids.includes(shortHash('lock open')) || r.ids.some((id) => !told.has(id)); // an open lock comes back daily
// GitHub's email shows the names of the jobs and nothing else, so the whole decision is in the name.
const line = (r) => plain(`${r.ask} YES: ${r.yes} NO: ${r.no} Suggested: ${r.suggest}`, 600);
const page = (r) => [`**${plain(r.ask, 600)}**`, `- **Yes:** ${plain(r.yes)}`, `- **No:** ${plain(r.no)}`, `- **Suggested:** ${plain(r.suggest)}`, ...r.page.map((p) => `- ${plain(p, 700)}`)].join('\n');
const fresh = decisions.filter(isNew);
output({
  alert: fresh.length ? JSON.stringify(fresh.map((r) => ({ ids: r.ids.join(' '), text: line(r), page: page(r) }))) : '',
  // Remembered so the same change isn't reviewed again tomorrow. A missing review isn't a hold: that is tried again.
  held: e.VERDICT === 'hold' || (e.VERDICT && d?.kind === 'routine' && e.ESSENTIAL !== 'true') || (e.RELEASED && e.DEPLOY === 'failed') ? e.ID : '',
});
summary([
  '### Result',
  `- ${live ? 'An update went live.' : d?.kind && d.kind !== 'none' ? `Not put in: ${d.kind === 'routine' && e.VERDICT === 'pass' && e.ESSENTIAL !== 'true' ? 'not essential' : why}.` : 'Nothing to put in.'}`,
  `- Lock in front of the server: ${locked}`,
  ...quiet.map((text) => `- ${plain(text, 700)}`),
  ...decisions.map((r) => `- ${isNew(r) ? 'To decide' : 'Already asked'}: ${line(r)}`),
].join('\n'));
