/**
 * Writes what the AI reviewer gets to read: the published differences between the old and new packages, or upstream's
 * new commits. It downloads and compares, and runs none of it: this job is allowed to sign in to the AI service.
 *   node collect.mjs packages|upstream <file>
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, tempDir, unpack } from './lib.mjs';
import { github } from './history.mjs';

const TOTAL = 400_000; // characters, about 100,000 tokens
const [mode, file] = process.argv.slice(2);
const mark = randomBytes(8).toString('hex');
const block = (title, text) => `<untrusted-${mark} title=${JSON.stringify(title)}>\n${text}\n</untrusted-${mark}>\n`;

/** Shortens a diff file by file, manifests and changelogs first, and says what was left out. */
function trim(diff, max, perFile) {
  const rank = (f) => (/\/package\.json\b/.test(f.name) ? 0 : /\.(node|wasm|exe|dll|so|sh|c?js|mjs|ts)$/.test(f.name) && !/\.d\.[cm]?ts$/.test(f.name) ? (/\/(cjs|umd|locales)\//.test(f.name) ? 3 : 2) : /changelog|history|release/i.test(f.name) ? 1 : 4);
  const files = diff.split(/^(?=diff --git )/m).filter(Boolean).map((text) => ({ text, name: text.slice(0, text.indexOf('\n')).slice(0, 300) }));
  const left = [];
  let out = '';
  for (const f of files.sort((a, b) => rank(a) - rank(b))) {
    const room = Math.min(perFile, max - out.length);
    if (/\.map$/.test(f.name) || room < 300) { left.push(f.name); continue; }
    out += f.text.length > room ? `${f.text.slice(0, room)}\n[this file's difference goes on; ${f.text.length - room} more characters not shown]\n` : f.text;
  }
  return out + (left.length ? `\n[not shown, ${left.length} files:]\n${left.slice(0, 40).join('\n')}\n` : '');
}

let text = '';
if (mode === 'packages') {
  const { kind, facts, fixed } = JSON.parse(unpack(process.env.DETAILS));
  text += `Reason for the change: ${kind}\nChecked facts about each new version:\n${JSON.stringify(facts, null, 1)}\n`;
  text += block('Known flaws this change fixes, from the public advisory database', JSON.stringify(fixed, null, 1));
  const npm = (args, opts) => run('npm', [...args, '--registry=https://registry.npmjs.org/'], opts);

  /** Unpacks one published version. npm checks its hash, and nothing in it runs. */
  const fetchInto = (dir, spec) => {
    const [{ filename }] = JSON.parse(npm(['pack', spec, '--json', '--ignore-scripts'], { cwd: dir }));
    const to = join(dir, 'files');
    mkdirSync(to);
    run('tar', ['-xzf', join(dir, filename), '-C', to, '--strip-components=1', '--no-same-owner', '--no-same-permissions']);
    return to;
  };
  const compare = (name, from, to) => {
    const dir = tempDir();
    try {
      for (const [side, v] of [['old', from], ['new', to]]) {
        mkdirSync(join(dir, side));
        fetchInto(join(dir, side), `${name}@${v}`);
      }
      // git's own comparison, because npm's takes minutes on large bundles. A package can't hide files from it.
      run('find', [dir, '-name', '.gitattributes', '-delete']);
      return run('git', ['-c', 'core.quotepath=off', 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=2', 'old/files', 'new/files'], { cwd: dir });
    } catch (e) {
      if (e.status === 1 && e.stdout) return e.stdout; // how git says they differ
      throw e;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const diffs = facts.map((f) => {
    if (!f.from) return { f, title: `${f.name} ${f.to}, a new dependency: its manifest only`, diff: npm(['view', `${f.name}@${f.to}`, 'description', 'repository.url', 'scripts', 'dependencies', '--json']) };
    return { f, title: `${f.name} ${f.from} to ${f.to}`, diff: compare(f.name, f.from, f.to) };
  });
  // What runs in the server gets most of the room. Within each half, small ones are shown whole and big ones share the rest.
  let room = TOTAL - text.length;
  for (const [server, part, perFile] of [[true, 0.85, 40_000], [false, 1, 8_000]]) {
    let left = room * part;
    const group = diffs.filter((d) => d.f.runsInServer === server).sort((x, y) => x.diff.length - y.diff.length);
    group.forEach((d, i) => {
      const shown = block(d.title, trim(d.diff, Math.max(1_000, Math.floor(left / (group.length - i)) - 500), perFile));
      text += shown;
      left -= shown.length;
      room -= shown.length;
    });
  }
} else {
  const { UPSTREAM_FROM: from, UPSTREAM_HEAD: head, UPSTREAM: repo } = process.env;
  const c = await github(`repos/${repo}/compare/${from}...${head}`);
  text += `${c.total_commits} new commits.\n`;
  text += block('commit messages', c.commits.map((x) => `- ${x.commit.message.slice(0, 1_500)}`).join('\n').slice(0, 80_000));
  const diff = (c.files ?? []).map((f) => `diff --git ${f.filename} (${f.status})\n${f.patch ?? '[no text difference]'}\n`).join('');
  text += block('changed files', trim(diff, TOTAL - text.length, 30_000));
}
writeFileSync(file, text);
console.log(`${text.length} characters for the review`);
