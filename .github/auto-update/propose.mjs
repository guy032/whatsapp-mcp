/**
 * Picks at most one change to package.json and package-lock.json. It only edits those two files: nothing is
 * installed and no package code runs.
 *
 * Every day: a fix for a flaw in the public advisory database that npm audit reads. It goes for the longest-published
 * release that clears the flaw, and only reaches for a newer one when nothing older does.
 * On Mondays, if there is no such fix: one of the WATCHED packages, two weeks after release, for the AI review to
 * say whether it's essential.
 * Baileys, when WhatsApp refuses this server's version: see the README next to this file.
 */
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BAILEYS, DAY, FILES, WAIT_DAYS, WATCHED, affects, changes, git, inServer, newer, output, pack, plain, readJson, registry, replaced, run, sameLine, shortHash, summary, tempDir } from './lib.mjs';
import { checkFiles, checkVersions } from './guard.mjs';
import { github, recentIds, upstreamReadTo } from './history.mjs';

const { WHATSAPP = 'unknown', FAST_LANE = '', WEEKLY = '', UPSTREAM } = process.env;
const weekly = WEEKLY === 'true' || new Date().getUTCDay() === 1;
const fastLane = FAST_LANE === 'on';
/** Worth taking a very new release for. */
const serious = (f) => f.severity === 'critical' || (f.server && f.severity === 'high');
/** Packages that wrangler.jsonc swaps for our own code, so a flaw in one can't be reached in the server. */
const swapped = replaced();
/**
 * Whether a flaw can at worst slow or stop the server, going by its published score. Pausing the server for one of
 * those would only do the damage ourselves. A flaw without a readable score counts as worse.
 */
const onlyStops = (vector) => /^CVSS:3\.[01]\/.*\/C:N\/I:N\//.test(vector ?? '') || /^CVSS:4\.0\/.*\/VC:N\/VI:N\/.*\/SC:N\/SI:N\//.test(vector ?? '');
const cutoff = (days) => new Date(Date.now() - days * DAY).toISOString();
const npm = (dir, ...args) => run('npm', [...args, '--package-lock-only', '--ignore-scripts', '--no-fund', '--registry=https://registry.npmjs.org/'], { cwd: dir });

function copy(from) {
  const dir = tempDir();
  for (const f of FILES) copyFileSync(join(from, f), join(dir, f));
  return dir;
}
const load = (dir) => ({ pkg: readJson(join(dir, 'package.json')), lock: readJson(join(dir, 'package-lock.json')) });

/** What the public database says about the versions in a lockfile, with the installed copies each flaw is in. */
function audit(dir) {
  let text;
  try { text = npm(dir, 'audit', '--json'); } catch (e) { text = e.stdout; } // npm exits 1 when it finds something
  const report = JSON.parse(text || '{}');
  if (!report.vulnerabilities) throw new Error('npm audit gave no answer');
  const { packages } = readJson(join(dir, 'package-lock.json'));
  const flaws = new Map();
  for (const v of Object.values(report.vulnerabilities)) {
    for (const via of v.via) {
      if (typeof via === 'string') continue;
      const key = `${via.url} ${via.name}`;
      const copies = v.nodes.filter((n) => affects(via.range, packages[n]?.version));
      const server = !swapped.has(via.name) && copies.some((n) => !packages[n] || inServer(packages[n]));
      flaws.set(key, {
        advisory: plain(via.url, 120), package: via.name, severity: via.severity, title: plain(via.title, 160), affected: plain(via.range, 80),
        server, build: copies.some((n) => !packages[n] || !inServer(packages[n])), copies: copies.length, onlyStops: onlyStops(via.cvss?.vectorString),
      });
    }
  }
  return { flaws, report };
}

function setVersion(dir, name, version, days) {
  const { pkg } = load(dir);
  const mark = /^[\^~]?/.exec(pkg.dependencies[name] ?? pkg.devDependencies[name])[0];
  npm(dir, 'install', `${name}@${mark}${version}`, ...(mark ? [] : ['--save-exact']), ...(days ? [`--before=${cutoff(days)}`] : []));
}

/** The newest release that shouldn't break anything and is at least this old. */
async function candidate(name, current, days) {
  const doc = await registry(name);
  let best = null;
  for (const [v, m] of Object.entries(doc.versions)) {
    if (m.deprecated || !newer(v, current) || !sameLine(current, v) || Date.parse(doc.time[v]) > Date.now() - days * DAY) continue;
    if (!best || newer(v, best)) best = v;
  }
  return best;
}

/**
 * Clears what it can with releases at least two weeks old, then takes younger ones only for the flaws still open.
 * Releases under three days old are for serious flaws only.
 */
async function fixFlaws(open) {
  let best = null;
  const count = (flaws) => [...flaws.values()].reduce((sum, f) => sum + f.copies, 0);
  for (const days of [WAIT_DAYS, 3, 1, 0]) {
    const remaining = [...(best?.left ?? open).values()];
    if (days < 3 && !remaining.some(serious)) break;
    const dir = copy(best?.dir ?? '.');
    try {
      try { npm(dir, 'audit', 'fix', ...(days ? [`--before=${cutoff(days)}`] : [])); } catch {} // exits 1 when some remain
      // audit fix leaves exact versions alone, so move those here, along the same line
      const { pkg, lock } = load(dir);
      const direct = { ...pkg.dependencies, ...pkg.devDependencies };
      const stuck = new Set(Object.values(audit(dir).report.vulnerabilities).map((v) => (direct[v.name] ? v.name : v.fixAvailable?.name)).filter((n) => direct[n]));
      for (const name of stuck) {
        const to = await candidate(name, lock.packages[`node_modules/${name}`].version, days);
        if (to) setVersion(dir, name, to, days);
      }
      const left = audit(dir).flaws;
      // Never trade one flaw for another. A copy fixed counts, even while a build tool still holds another one.
      if ([...left].some(([k, f]) => !open.has(k) || f.copies > open.get(k).copies || (f.server && !open.get(k).server))) continue;
      if (count(left) < count(best?.left ?? open)) best = { dir, left, days };
      if (!left.size) break;
    } catch (e) {
      console.log(`Releases at least ${days} days old: ${plain(e.message)}`);
    }
  }
  return best;
}

const current = load('.');
const { flaws: open } = audit('.');
let kind = 'none', dir = null, left = open, note = '';

if (open.size) {
  const best = await fixFlaws(open);
  if (best) {
    kind = 'security';
    dir = best.dir;
    left = best.left;
    note = `releases at least ${best.days} days old`;
  }
}

const version = (name) => current.lock.packages[`node_modules/${name}`].version;
const refused = WHATSAPP === 'degraded' || WHATSAPP === 'down';
if (!dir && refused) {
  // Two weeks' wait first. Only when even the fallback is refused, and only with the switch on, take a newer one.
  const aged = await candidate(BAILEYS, version(BAILEYS), WAIT_DAYS);
  const fresh = WHATSAPP === 'down' && fastLane ? await candidate(BAILEYS, version(BAILEYS), 0) : null;
  const to = fresh ?? aged;
  if (to) {
    dir = copy('.');
    kind = fresh && fresh !== aged ? 'baileys-fast' : 'baileys';
    setVersion(dir, BAILEYS, to, fresh ? 0 : WAIT_DAYS);
  }
}

if (!dir && weekly) {
  const ready = [];
  for (const name of WATCHED) {
    const to = await candidate(name, version(name), WAIT_DAYS);
    if (to) ready.push([name, to]);
  }
  if (ready.length) {
    const [name, to] = ready[Math.floor(Date.now() / (7 * DAY)) % ready.length]; // one a week, in turn
    dir = copy('.');
    kind = 'routine';
    setVersion(dir, name, to, WAIT_DAYS);
  }
}

let patch = '', facts = [], blocked = '';
if (dir) {
  const next = load(dir);
  facts = changes(current.lock, next.lock);
  try {
    checkFiles(current, next);
    facts = await checkVersions(facts, { aged: kind === 'routine' || kind === 'baileys' });
    for (const f of FILES) copyFileSync(join(dir, f), f);
    patch = pack(git('diff', '--no-color', '--no-ext-diff', '--', ...FILES));
    git('checkout', '--', ...FILES);
    if (patch.length > 100_000) throw new Error('the change is too large to hand over');
  } catch (e) {
    blocked = plain(e.message);
    patch = '';
  }
}

// What a hold is remembered by. For flaws it's the flaws, so a slightly newer release doesn't restart the review.
const id = shortHash(kind === 'security' ? [...open.keys()].sort().join() : `${kind} ${facts.map((f) => `${f.name}@${f.to}`).join()}`);
let heldBefore = false;
if (patch && process.env.GITHUB_REPOSITORY) {
  heldBefore = (await recentIds('Held', kind === 'routine' ? 90 : 6.5)).has(id);
  if (heldBefore) patch = '';
}

const unfixed = [...left.values()];
const fixed = [...open].filter(([k, f]) => f.copies > (left.get(k)?.copies ?? 0)).map(([, f]) => f);
const details = {
  kind, note, blocked, heldBefore, facts, fixed, unfixed,
  serious: { fixed: fixed.filter(serious).length > 0, unfixed: unfixed.filter(serious).map((f) => ({ ...f, id: shortHash(f.advisory + f.package) })) },
  newerBaileys: refused ? await candidate(BAILEYS, version(BAILEYS), 0) : null,
};
if (details.newerBaileys) details.newerBaileysOn = new Date(Date.parse((await registry(BAILEYS)).time[details.newerBaileys]) + WAIT_DAYS * DAY).toISOString().slice(0, 10);
if (process.env.DETAILS_FILE) writeFileSync(process.env.DETAILS_FILE, JSON.stringify(details, null, 1));

// Upstream's news: everything since the last reading, or since this copy and upstream last had the same code.
let from = '', head = '';
if (process.env.GITHUB_REPOSITORY) {
  try {
    head = (await github(`repos/${UPSTREAM}/commits/main`)).sha;
    from = (await upstreamReadTo()) ?? (await github(`repos/${UPSTREAM}/compare/main...${process.env.GITHUB_REPOSITORY.split('/')[0]}:main`)).merge_base_commit.sha;
    if (![from, head].every((sha) => /^[0-9a-f]{40}$/.test(sha))) throw new Error('not a commit');
  } catch (e) {
    [from, head] = ['', ''];
    summary(`- Upstream could not be read: ${plain(e.message)}`);
  }
}

output({
  kind, patch, id,
  base: git('rev-parse', 'HEAD').trim(),
  has_baileys: facts.some((f) => f.name === BAILEYS),
  details: pack(JSON.stringify(details)),
  upstream_from: from,
  upstream_head: head === from ? '' : head,
});
summary([
  `### ${{ none: 'No update needed', security: 'Security fix', routine: 'Possible update', baileys: 'Update to stay connected', 'baileys-fast': 'Urgent update to stay connected' }[kind]}`,
  `- Known flaws now: ${open.size}. Left after this change: ${unfixed.length}.`,
  ...unfixed.map((f) => `- No fix found yet: ${f.package}, ${f.severity}, ${f.server ? 'in the server' : f.build ? 'build tools only' : 'not used, our own code stands in for it'}. ${f.title}`),
  ...facts.map((f) => `- ${f.name} ${f.from ?? '(new)'} to ${f.to}${f.daysOld === undefined ? '' : `, ${f.daysOld} days old`}`),
  ...(blocked ? [`- Stopped by a fixed rule: ${blocked}`] : []),
  ...(heldBefore ? ['- Held back before, so it waits.'] : []),
].join('\n'));
