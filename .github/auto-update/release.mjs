/**
 * The only script that writes to main, run by jobs that hold a write token and run no package code.
 *   apply   checks the change once more with main's own rules, commits it and pushes
 *   verify  waits for Cloudflare's build of that commit, and takes the commit back out if it fails
 *   alive   a small dated commit after 45 quiet days, because GitHub stops timed workflows after 60
 */
import { writeFileSync } from 'node:fs';
import { DAY, FILES, changes, git, output, plain, readJson, run, summary, tempDir, unpack } from './lib.mjs';
import { checkFiles, checkPaths, checkVersions } from './guard.mjs';
import { github } from './history.mjs';
import { join } from 'node:path';

const { GITHUB_REPOSITORY: repo, GH_TOKEN: token, GITHUB_RUN_ID: runId, KIND: kind } = process.env;
const load = () => ({ pkg: readJson('package.json'), lock: readJson('package-lock.json') });

function commit(message) {
  const who = ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com'];
  git(...who, 'commit', '-m', message);
  push();
  return git('rev-parse', 'HEAD').trim();
}
function push() {
  if (process.env.PUSH_REMOTE) return git('push', process.env.PUSH_REMOTE, 'HEAD:refs/heads/main'); // for trying this out
  const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
  // never forced: if main moved meanwhile, this fails and the next run starts over
  return run('git', ['push', `https://github.com/${repo}.git`, 'HEAD:refs/heads/main'], {
    env: { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: header },
  });
}

const steps = {
  async apply() {
    if (git('rev-parse', 'HEAD').trim() !== process.env.BASE) throw new Error('main moved since the change was made');
    const before = load();
    const patch = join(tempDir(), 'change.patch');
    writeFileSync(patch, unpack(process.env.PATCH));
    git('apply', '--index', patch);
    checkPaths(git('diff', '--cached', '--name-status', '--no-renames'));
    const after = load();
    checkFiles(before, after);
    const list = await checkVersions(changes(before.lock, after.lock), { aged: kind === 'routine' || kind === 'baileys' });
    const title = { security: 'Update packages with known security flaws', routine: 'Update a package', baileys: 'Update Baileys to stay connected', 'baileys-fast': 'Update Baileys to get connected again' }[kind];
    if (!title) throw new Error('unknown kind of change');
    const sha = commit([`${title} (automatic)`, '', ...list.map((f) => `- ${f.name} ${f.from ?? '(new)'} to ${f.to}`), '', `Run: https://github.com/${repo}/actions/runs/${runId}`].join('\n'));
    output({ sha });
    summary(`### Put on main\n${sha}`);
  },

  async verify() {
    const sha = process.env.SHA;
    const until = Date.now() + Number(process.env.WAIT_MS ?? 20 * 60_000);
    let state = 'missing';
    while (Date.now() < until) {
      try {
        const { check_runs: checks } = await github(`repos/${repo}/commits/${sha}/check-runs?per_page=100`);
        const mine = checks.filter((c) => c.app?.slug === 'cloudflare-workers-and-pages');
        if (mine.length) state = mine.every((c) => c.status === 'completed') ? (mine.every((c) => c.conclusion === 'success') ? 'success' : 'failed') : 'building';
      } catch (e) {
        console.log(plain(e.message)); // try again until the time is up
      }
      if (state === 'success' || state === 'failed') break;
      await new Promise((r) => setTimeout(r, Number(process.env.POLL_MS ?? 20_000)));
    }
    let reverted = false;
    if (state === 'failed') {
      // Cloudflare keeps serving the last good version. Taking the commit out makes main match it again.
      if (git('rev-parse', 'HEAD').trim() !== sha) throw new Error('not on the released commit');
      git('checkout', `${sha}^`, '--', ...FILES);
      commit(`Take back ${sha.slice(0, 7)}: Cloudflare could not build it (automatic)`);
      reverted = true;
    }
    output({ deploy: state, reverted: String(reverted) });
    summary(`### Cloudflare build: ${state}${reverted ? ', taken back' : ''}`);
  },

  async alive() {
    const last = Number(git('log', '-1', '--format=%ct').trim()) * 1000;
    if (Date.now() - last < 45 * DAY) return console.log('main is recent enough');
    const file = '.github/auto-update/last-alive.txt';
    writeFileSync(file, `${new Date().toISOString().slice(0, 10)}\n`);
    git('add', file);
    commit('Keep the automatic updates running (automatic)');
  },
};
await steps[process.argv[2]]();
