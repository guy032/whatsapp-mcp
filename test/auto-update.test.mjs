/** What the automatic updates decide to tell the owner, and how. Uses a stand-in for GitHub's record of earlier runs. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { affects, pack, replaced, shortHash } from '../.github/auto-update/lib.mjs';

// Ranges, as the advisory database writes them
for (const [range, version, inside] of [
  ['>=8.0.0 <8.23.2', '8.23.1', true], ['>=8.0.0 <8.23.2', '8.23.2', false], ['>=8.0.0 <8.23.2', '7.9.9', false],
  ['<=1.2.3', '1.2.3', true], ['>1.2.3', '1.2.3', false], ['1.2.3', '1.2.3', true], ['=1.2.3', '1.2.4', false],
  ['<1.0.0 || >=2.0.0 <2.1.0', '2.0.5', true], ['<1.0.0 || >=2.0.0 <2.1.0', '1.5.0', false], ['*', '1.0.0', true],
  // anything it can't read counts as inside
  ['^1.0.0', '9.0.0', true], ['<2.0.0-beta.1', '9.0.0', true], ['', '1.0.0', true], [undefined, '1.0.0', true], ['<1.0.0', '2.0.0-rc.1', true], ['<1.0.0', undefined, true],
]) assert.equal(affects(range, version), inside, `${range} with ${version}`);

// Which packages our own code stands in for
assert.deepEqual([...replaced()], ['ws'], 'in this repository');
const dir = mkdtempSync(join(tmpdir(), 'auto-update-test-'));
mkdirSync(join(dir, 'src'));
const files = {
  own: "import { EventEmitter } from 'node:events';\nexport default class extends EventEmitter {}",
  wraps: "export * from '../node_modules/wraps/index.js';", asks: "const x = await import('asks/real');", hides: 'const x = await import(name);',
  needs: "const x = require('needs');", bare: "import 'bare';",
};
for (const [name, code] of Object.entries(files)) writeFileSync(join(dir, `src/${name}.ts`), code);
writeFileSync(join(dir, 'wrangler.jsonc'), `{ // a "comment"\n "url": "https://example.com/*x*/", "alias": { ${[...Object.keys(files), 'missing'].map((n) => `"${n}": "./src/${n}.ts"`).join(', ')}, "other": "other-package", }, }`);
assert.deepEqual([...replaced(dir)], ['own']);
writeFileSync(join(dir, 'wrangler.jsonc'), '{ broken');
assert.equal(replaced(dir).size, 0);

// The report
let runs = []; // newest first: each a list of jobs
const server = createServer((q, a) => {
  const id = /runs\/(\d+)\/jobs/.exec(q.url)?.[1];
  a.end(JSON.stringify(id ? { jobs: runs[id - 1] } : { workflow_runs: runs.map((_, i) => ({ id: i + 1, status: 'completed', created_at: new Date(Date.now() - (i + 1) * 86_400_000).toISOString() })) }));
}).listen(0, '127.0.0.1');
await new Promise((done) => server.on('listening', done));
let n = 0;
async function report(details, env = {}, past = []) {
  runs = past;
  const [out, page] = [join(dir, `out${++n}`), join(dir, `page${n}`)];
  const full = { kind: 'none', facts: [], fixed: [], unfixed: [], blocked: '', heldBefore: false, newerBaileys: null, ...details, serious: { fixed: false, unfixed: [], ...details?.serious } };
  await new Promise((done, fail) => execFile(process.execPath, ['.github/auto-update/report.mjs'], {
    env: { PATH: process.env.PATH, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '0', RETRY_MS: '1', GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: page, DETAILS: pack(JSON.stringify(full)), ID: 'abc123', ...env },
  }, (error, _, stderr) => (error ? fail(new Error(stderr)) : done())));
  const alert = /^alert=(.*)$/m.exec(readFileSync(out, 'utf8'))[1];
  return { decisions: alert ? JSON.parse(alert) : [], page: readFileSync(page, 'utf8'), held: /^held=(.*)$/m.exec(readFileSync(out, 'utf8'))[1] };
}
const flaw = (x) => ({ id: shortHash(JSON.stringify(x)), advisory: 'https://github.com/advisories/GHSA-test', package: 'some-package', severity: 'high', title: 'some-package: reads what it should not', server: true, build: false, onlyStops: false, ...x });
const remembered = (id) => [{ name: 'Needs your decision: anything', conclusion: 'failure', steps: [{ name: 'Set up job' }, { name: `Remember (${id})` }] }];
const failed = [{ name: 'Try WhatsApp', conclusion: 'success', steps: [{ name: 'WhatsApp refused', conclusion: 'success' }] }];

try {
  // Nothing to decide: no email
  for (const [what, details, env] of [
    ['a quiet day', {}],
    ['our own code stands in for it', { serious: { unfixed: [flaw({ server: false })] } }],
    ['it can only stop the server', { serious: { unfixed: [flaw({ onlyStops: true })] } }],
    ['it can only stop a build', { serious: { unfixed: [flaw({ server: false, build: true, onlyStops: true, severity: 'critical' })] } }],
    ['no newer library', {}, { WHATSAPP: 'down' }],
    ['a routine update was held', { kind: 'routine' }, { TEST_OK: 'true', VERDICT: 'hold' }],
    ['a fix went live', { kind: 'security', serious: { fixed: true } }, { TEST_OK: 'true', VERDICT: 'pass', RELEASED: 'f00', DEPLOY: 'success' }],
  ]) assert.deepEqual((await report(details, env, [failed])).decisions, [], what);
  assert.match((await report({ serious: { unfixed: [flaw({ onlyStops: true })] } })).page, /Nothing to decide about some-package, high/);

  // Each decision says what it is about, what yes and no mean and what is suggested, in the one line GitHub emails
  const long = 'word '.repeat(300);
  const all = {
    pause: await report({ serious: { unfixed: [flaw({}), flaw({ package: 'other', severity: 'critical' })] } }),
    tools: await report({ serious: { unfixed: [flaw({ server: false, build: true, severity: 'critical' })] } }),
    stuck: await report({ kind: 'security', serious: { fixed: true }, fixed: [flaw({})] }, { TEST_OK: 'true', VERDICT: 'hold', REVIEW_SUMMARY: long }),
    reverted: await report({ kind: 'security', serious: { fixed: true } }, { TEST_OK: 'true', VERDICT: 'pass', RELEASED: 'f00', DEPLOY: 'failed', REVERTED: 'true' }),
    early: await report({ newerBaileys: '7.9.9', newerBaileysOn: '2027-01-09' }, { WHATSAPP: 'down' }, [failed]),
    repair: await report({ kind: 'baileys', newerBaileys: '7.9.9', newerBaileysOn: '2027-01-09' }, { WHATSAPP: 'down' }, [failed]),
    broken: await report({}, { RELEASED: 'f00', DEPLOY: 'failed' }),
    unseen: await report({}, { RELEASED: 'f00', DEPLOY: '' }),
    upstream: await report({}, { TELL_OWNER: 'true', UPSTREAM_HEAD: 'f00', UPSTREAM_SUMMARY: `It fixed <this>\n::error::${long}` }),
    lock: await report({}, { SERVER_URL: `http://127.0.0.1:${server.address().port}` }), // lets anyone in
    parts: await report({}, {}, [1, 2, 3].map(() => [{ name: 'AI review', conclusion: 'failure', steps: [] }])),
  };
  for (const [name, { decisions, page }] of Object.entries(all)) {
    assert.equal(decisions.length, 1, name);
    const [{ ids, text }] = decisions;
    assert.match(text, /^[A-Z].*\?.* YES: .+\. NO: .+\. Suggested: (YES|NO)\b.*\.$/, `${name}: ${text}`);
    assert.ok(text.length <= 400, `${name} is ${text.length} long`); // GitHub showed 417 whole
    assert.doesNotMatch(text, /[^\x20-\x7e]|undefined|null|[0-9a-f]{12}/, `${name}: ${text}`);
    assert.match(ids, /^[0-9a-f]{12}( [0-9a-f]{12})*$/, name);
    assert.match(decisions[0].page, /\*\*Yes:\*\* .*\n- \*\*No:\*\* .*\n- \*\*Suggested:\*\* /, name);
    assert.match(page, /To decide: /, name);
    if (process.env.SHOW) console.log(`\n${name} (${text.length})\n${text}`);
  }
  assert.match(all.pause.decisions[0].text, /^Pause your WhatsApp server until there is a fix for 2 security flaws in some-package and other\?.*Suggested: YES/);
  assert.match(all.early.decisions[0].text, /2027-01-09/);

  // At most once a week, also over runs from before the ids moved into a step
  const one = flaw({}), two = flaw({ package: 'other' });
  const id = shortHash(`flaw ${one.id}`);
  assert.equal((await report({ serious: { unfixed: [one] } }, {}, [remembered(id)])).decisions.length, 0);
  assert.equal((await report({ serious: { unfixed: [one] } }, {}, [[{ name: `Needs your decision (${id} ffffffffffff)`, conclusion: 'failure', steps: [{ name: 'Set up job' }] }]])).decisions.length, 0);
  assert.equal((await report({ serious: { unfixed: [one, two] } }, {}, [remembered(id)])).decisions.length, 1, 'a new flaw asks again');
  assert.equal((await report({ serious: { unfixed: [one] } }, {}, [...Array(6).fill([]), remembered(id)])).decisions.length, 1, 'a week later it asks again');
  const open = { SERVER_URL: `http://127.0.0.1:${server.address().port}` };
  assert.equal((await report({}, open, [remembered(shortHash('lock open'))])).decisions.length, 1, 'an open lock comes back daily');
  assert.equal(all.pause.held, '');
  assert.equal(all.stuck.held, 'abc123');
} finally {
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log('auto-update: all passed');
