/** Shared by the automatic-update scripts. Only Node built-ins: some of these run where the AI sign-in is. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

export const DAY = 24 * 60 * 60_000;
/** How long an update that fixes no known flaw must have been in public use. */
export const WAIT_DAYS = 14;
export const BAILEYS = '@whiskeysockets/baileys';
/** The only packages looked at for updates that fix no known flaw: the ones that talk to WhatsApp and to Claude. */
export const WATCHED = [BAILEYS, '@modelcontextprotocol/sdk', '@cloudflare/workers-oauth-provider'];
export const FILES = ['package.json', 'package-lock.json'];

export const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
export const git = (...args) => run('git', args);
export const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
export const tempDir = () => mkdtempSync(join(tmpdir(), 'auto-update-'));
export const shortHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

/** One line, plain characters, bounded. Used on any text that came from a stranger or a model. */
export const plain = (text, max = 400) =>
  String(text ?? '').replace(/[^\x20-\x7e]+/g, ' ').replace(/[`<>[\]|@]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** The same, cut between words. */
export function short(text, max) {
  const line = plain(text, 5_000);
  return line.length <= max ? line : `${line.slice(0, max - 3).replace(/\s+\S*$/, '')}...`;
}

/** Hands values to later jobs. A line break in one could add another, so that is refused. */
export function output(values) {
  for (const [key, value] of Object.entries(values)) {
    if (/[\r\n]/.test(value)) throw new Error(`the value for ${key} has a line break`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
    else console.log(`${key}=${value}`.slice(0, 300));
  }
}
export function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  console.log(text);
}

export const pack = (text) => gzipSync(text, { level: 9 }).toString('base64');
export const unpack = (text) => gunzipSync(Buffer.from(text, 'base64'), { maxOutputLength: 32 * 1024 * 1024 }).toString('utf8');

/** [major, minor, patch] of a stable version, or null for anything else, prereleases included. */
export const parse = (v) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '')?.slice(1).map(Number) ?? null;
export function newer(a, b) {
  const [x, y] = [parse(a), parse(b)];
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
/** Whether moving from one to the other is meant to break nothing: same major, and below 1.0 the same minor. */
export function sameLine(a, b) {
  const [x, y] = [parse(a), parse(b)];
  return Boolean(x && y && x[0] === y[0] && (x[0] > 0 || x[1] === y[1]));
}

/**
 * Whether a version is inside a range as the advisory database writes them: ">=8.0.0 <8.23.2 || 9.0.0". Anything it
 * can't read counts as inside, so a flaw is never missed over its spelling.
 */
export function affects(range, version) {
  if (!parse(version)) return true;
  return String(range).split('||').some((part) => {
    const text = part.trim();
    if (text === '*') return true;
    const tests = [...text.matchAll(/(<=|>=|<|>|=)?\s*(\d+\.\d+\.\d+)(?=\s|$)/g)];
    if (!tests.length || tests.map((t) => t[0]).join('').replace(/\s/g, '') !== text.replace(/\s/g, '')) return true;
    return tests.every(([, how = '=', than]) => {
      const [above, below] = [newer(version, than), newer(than, version)];
      return { '<': below, '<=': !above, '>': above, '>=': !below, '=': !above && !below }[how];
    });
  });
}

/**
 * Packages whose code never reaches the server, because wrangler.jsonc puts one of our own files in their place. Only
 * a file that is in the repository and imports nothing but Node's own modules counts: others still use the package.
 */
export function replaced(dir = '.') {
  try {
    const text = readFileSync(join(dir, 'wrangler.jsonc'), 'utf8')
      .replace(/("(?:\\.|[^"\\])*")|\/\/.*|\/\*[\s\S]*?\*\//g, (_, string) => string ?? '').replace(/,(?=\s*[}\]])/g, '');
    return new Set(Object.entries(JSON.parse(text).alias ?? {}).filter(([, file]) => {
      if (!file.startsWith('./') || !existsSync(join(dir, file))) return false;
      const code = readFileSync(join(dir, file), 'utf8');
      const uses = [...code.matchAll(/\b(?:from|import|require)\s*\(?\s*(['"`])(.*?)\1/g)].map((m) => m[2]);
      const dynamic = /\b(?:import|require)\s*\(\s*[^'"`\s]/.test(code);
      return !dynamic && uses.every((u) => u.startsWith('node:'));
    }).map(([name]) => name));
  } catch {
    return new Set(); // can't tell, so everything counts as in the server
  }
}

const cache = new Map();
/** A package's full record at the official registry: publish dates, hashes, who published. */
export async function registry(name) {
  if (!cache.has(name)) {
    const r = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}`, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`the registry answered ${r.status} for ${name}`);
    cache.set(name, await r.json());
  }
  return cache.get(name);
}

export const packageName = (path, entry) => entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
/** Whether an installed package can end up in the server, rather than only in the build. */
export const inServer = (entry) => !entry.dev && !entry.devOptional;

/** Every package version the new lockfile adds, with the version it replaces, if any. */
export function changes(before, after) {
  const versions = (lock) => {
    const all = new Map();
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (!path) continue;
      const name = packageName(path, entry);
      if (!all.has(name)) all.set(name, new Map());
      const known = all.get(name).get(entry.version);
      all.get(name).set(entry.version, { ...entry, server: inServer(entry) || Boolean(known?.server) });
    }
    return all;
  };
  const [old, now] = [versions(before), versions(after)];
  const list = [];
  for (const [name, entries] of now) {
    for (const [version, entry] of entries) {
      if (old.get(name)?.has(version)) continue;
      const gone = [...(old.get(name)?.keys() ?? [])].filter((v) => !entries.has(v));
      const from = gone.find((v) => sameLine(v, version)) ?? gone[0] ?? [...(old.get(name)?.keys() ?? [])][0] ?? null;
      list.push({ name, from, to: version, server: entry.server, integrity: entry.integrity });
    }
  }
  return list.sort((a, b) => Number(b.server) - Number(a.server) || a.name.localeCompare(b.name));
}
