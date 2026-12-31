/**
 * What earlier runs did, read back from GitHub's own record of them. That is the only memory this automation has, so
 * nothing extra is stored: the jobs "Held back", "Needs your decision" and "Read upstream" each have a step named
 * "Remember (id id)". It's a step because GitHub's email lists job names, and those are for the owner to read.
 */
import { DAY } from './lib.mjs';

const API = process.env.GITHUB_API_URL ?? 'https://api.github.com';
export async function github(path) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`${API}/${path}`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'auto-update', ...(process.env.GH_TOKEN ? { authorization: `Bearer ${process.env.GH_TOKEN}` } : {}) },
        signal: AbortSignal.timeout(60_000),
      });
      if (!r.ok) throw new Error(`GitHub answered ${r.status} for ${path.split('?')[0]}`);
      return await r.json();
    } catch (e) {
      if (i >= 3) throw e;
      await new Promise((done) => setTimeout(done, Number(process.env.RETRY_MS ?? 5_000) * 2 ** i));
    }
  }
}

/** Earlier runs on main, newest first, each with its finished jobs. */
export async function* pastRuns(limit = 100) {
  const repo = process.env.GITHUB_REPOSITORY;
  const { workflow_runs: runs } = await github(`repos/${repo}/actions/workflows/auto-update.yml/runs?branch=main&per_page=${limit}`);
  for (const run of runs) {
    if (String(run.id) === process.env.GITHUB_RUN_ID || run.status !== 'completed') continue;
    const { jobs } = await github(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=50`);
    yield { at: Date.parse(run.created_at), jobs: jobs.filter((j) => j.conclusion !== 'skipped') };
  }
}

/** What a job remembered. Runs from before 2027 had it in the job's own name. */
function remembered(job) {
  const name = job.steps?.map((s) => s.name).find((n) => n.startsWith('Remember (')) ?? job.name;
  return /\(([0-9a-f ]+)\)$/.exec(name)?.[1].split(' ') ?? [];
}

/** The ids that jobs with this name carried in the last week. The half day of slack lets a weekly retry happen. */
export async function recentIds(prefix, days = 6.5) {
  const found = new Set();
  for await (const run of pastRuns(days > 30 ? 100 : 30)) {
    if (run.at < Date.now() - days * DAY) break;
    for (const job of run.jobs) if (job.name.startsWith(prefix)) remembered(job).forEach((id) => found.add(id));
  }
  return found;
}

/** Parts of this automation whose last three tries all failed. */
export async function brokenParts(names) {
  const tries = Object.fromEntries(names.map((n) => [n, []]));
  for await (const run of pastRuns(30)) {
    for (const n of names) {
      const job = run.jobs.find((j) => j.name.startsWith(n));
      if (job && tries[n].length < 3) tries[n].push(job.conclusion);
    }
    if (names.every((n) => tries[n].length === 3)) break;
  }
  return names.filter((n) => tries[n].length === 3 && tries[n].every((c) => c !== 'success'));
}

/** Whether the run before this one also couldn't reach WhatsApp. */
export async function refusedLastTime() {
  for await (const run of pastRuns(5)) {
    const steps = run.jobs.find((j) => j.name === 'Try WhatsApp')?.steps ?? [];
    return steps.some((s) => s.name === 'WhatsApp refused' && s.conclusion === 'success');
  }
  return false;
}

/** The upstream commit the last successful reading went up to, or null. */
export async function upstreamReadTo() {
  for await (const run of pastRuns(100)) {
    const job = run.jobs.find((j) => j.name.startsWith('Read upstream') && j.conclusion === 'success');
    if (job) return remembered(job)[0] ?? null;
  }
  return null;
}
