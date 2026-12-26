/**
 * The fixed rules a proposed change must meet, whatever the AI review says. Used on the way in (propose) and again,
 * from main's own copy, right before anything is written to main (release). It runs no package code.
 */
import { DAY, FILES, WAIT_DAYS, newer, packageName, parse, registry, sameLine } from './lib.mjs';

const DEPS = ['dependencies', 'devDependencies'];
const scripted = (lock) => new Set(Object.entries(lock.packages).filter(([p, e]) => p && e.hasInstallScript).map(([p, e]) => packageName(p, e)));

/** Throws on the first broken rule. `before` and `after` are { pkg, lock }. */
export function checkFiles(before, after) {
  const stripped = (pkg) => JSON.stringify({ ...pkg, dependencies: Object.keys(pkg.dependencies), devDependencies: Object.keys(pkg.devDependencies) });
  if (stripped(before.pkg) !== stripped(after.pkg)) throw new Error('package.json changes more than version numbers');
  for (const group of DEPS) {
    for (const [name, now] of Object.entries(after.pkg[group])) {
      const was = before.pkg[group][name];
      if (now === was) continue;
      const [oldMark, newMark] = [was, now].map((r) => /^[\^~]?/.exec(r)[0]);
      if (oldMark !== newMark) throw new Error(`${name}: an exact version must stay exact`);
      if (!sameLine(was.slice(oldMark.length), now.slice(newMark.length))) throw new Error(`${name}: ${was} to ${now} may break things`);
    }
  }

  const allowed = scripted(before.lock);
  const hashes = new Map(Object.entries(before.lock.packages).filter(([p]) => p).map(([p, e]) => [`${packageName(p, e)}@${e.version}`, e.integrity]));
  for (const [path, entry] of Object.entries(after.lock.packages)) {
    if (!path) continue;
    const name = packageName(path, entry);
    if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(name) || !/^\d+\.\d+\.\d+[\w.+-]*$/.test(entry.version ?? '')) throw new Error('a package name or version looks wrong');
    if (entry.link || !entry.resolved?.startsWith('https://registry.npmjs.org/')) throw new Error(`${name} does not come from the official registry`);
    if (!entry.integrity?.startsWith('sha512-')) throw new Error(`${name} has no sha512 hash`);
    const known = hashes.get(`${name}@${entry.version}`);
    if (known && known !== entry.integrity) throw new Error(`${name} ${entry.version}: the hash changed for the same version`);
    if (entry.hasInstallScript && !allowed.has(name)) throw new Error(`${name} now runs code when it is installed`);
  }
}

/** Checks each new version against the registry. `aged` adds the waiting period. Returns the facts for the review. */
export async function checkVersions(list, { aged }) {
  const facts = [];
  for (const c of list) {
    const doc = await registry(c.name);
    const now = doc.versions[c.to];
    const was = c.from ? doc.versions[c.from] : null;
    if (!now) throw new Error(`${c.name} ${c.to} is not at the registry`);
    if (now.dist.integrity !== c.integrity) throw new Error(`${c.name} ${c.to}: the hash differs from the registry's`);
    if (was && !was.deprecated && now.deprecated && newer(c.to, c.from)) throw new Error(`${c.name} ${c.to} is marked deprecated`);
    if (newer(c.to, c.from) && was?.dist.attestations && !now.dist.attestations) throw new Error(`${c.name} ${c.to} was published without the build proof that ${c.from} had`);
    const days = (Date.now() - Date.parse(doc.time[c.to])) / DAY;
    if (aged && !(days >= WAIT_DAYS)) throw new Error(`${c.name} ${c.to} is only ${days.toFixed(1)} days old`);
    facts.push({
      name: c.name, from: c.from, to: c.to, runsInServer: c.server, daysOld: Math.floor(days),
      publishedWithBuildProof: Boolean(now.dist.attestations),
      publisherChanged: was ? was._npmUser?.name !== now._npmUser?.name : null,
      stable: Boolean(parse(c.to)),
      deprecated: Boolean(now.deprecated),
    });
  }
  return facts;
}

/** Only these two files, in place. Read from git's own view of the applied patch. */
export function checkPaths(nameStatus) {
  const lines = nameStatus.trim().split('\n').filter(Boolean);
  if (!lines.length) throw new Error('the change is empty');
  for (const line of lines) {
    const [status, ...path] = line.split('\t');
    if (status !== 'M' || !FILES.includes(path.join('\t'))) throw new Error('the change touches more than the two package files');
  }
}
