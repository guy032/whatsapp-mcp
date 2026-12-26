# Automatic updates

Keeps this copy's packages patched without anyone watching. It runs once a day in GitHub Actions
(`.github/workflows/auto-update.yml`) and emails the owner only when something serious can't be settled without them.

## What goes in by itself

| | When | Needs |
| --- | --- | --- |
| **Security fix** | A flaw in the public advisory database affects an installed package | Checks, and the AI review doesn't hold it. It takes the longest-published release that clears the flaw. Releases under three days old are used only for serious flaws that nothing older clears. |
| **Other update** | Mondays, one of the three packages that talk to WhatsApp and Claude | Two weeks in public use, checks, and the AI review calls it essential. Otherwise it's skipped. |
| **Baileys, to stay connected** | WhatsApp refuses the version this copy announces | Two weeks in public use, checks, and the new version gets through to WhatsApp. |
| **Baileys, urgent** | WhatsApp refuses the version and the server's own fallback too | Off unless the repository variable `BAILEYS_FAST_LANE` is `on`. Then the two weeks are skipped, and everything else still applies. |

Serious means critical, or high in a package that runs in the server. Everything goes in as one commit on `main`, which
Cloudflare deploys. If Cloudflare can't build it, the commit is taken back out, and the server keeps running the
version before it.

New commits in [finereli/whatsapp-mcp](https://github.com/finereli/whatsapp-mcp) are read too, and never merged. The
owner hears about them only if one fixes something that matters for a private copy.

## What stops a bad update

- **Fixed rules** (`guard.mjs`), checked when the change is made and again from `main` right before it's committed: only
  version numbers in `package.json` and `package-lock.json` change; no jump that is meant to break things; everything
  comes from the official registry with its hash; no package starts running code at install; exact versions stay exact;
  a package that was published with build proof still is.
- **Checks**: registry signatures, types, tests, and a build without a deploy.
- **AI review**: reads the published differences and can only hold a change back. It has no tools, its key is in no job
  that runs package code, and a missing or unclear answer counts as a hold.
- **Separation**: no job that runs package code has a secret or can write. Nothing from outside can start the workflow.
  The actions it uses are pinned to exact commits.

## When the owner gets an email

GitHub emails about a failed run, so the job "Needs your decision" fails on purpose. The reason is on the run's page.
The same reason comes back at most once a week.

- A serious flaw has no fix, or its fix was held back or failed the checks.
- WhatsApp refused the connection two days in a row.
- An update didn't build and couldn't be taken back, or Cloudflare never confirmed it.
- Upstream fixed something that matters here.
- The lock in front of the server is open (daily until it's closed; only if `SERVER_URL` is set).
- Part of this automation failed three times in a row.

## Switching it on

1. Merge this, then open the **Actions** tab and enable workflows. GitHub keeps them off in a fork until then.
2. **Settings > Environments > New environment**, named `auto-update`, limited to the `main` branch. Add the secret
   `ANTHROPIC_API_KEY` and the variable `REVIEW_MODEL` (a model name from Anthropic's model list). Without them nothing
   goes in, and serious flaws still send an email.
3. Optional, in **Settings > Secrets and variables > Actions**: the secret `SERVER_URL`, to have the lock checked daily,
   and the variable `BAILEYS_FAST_LANE`.
4. In the **Actions** tab, open Automatic updates and press **Run workflow** once.

To switch it off, open the same page and choose **Disable workflow**.

## What it can't do

- See whether signing in and reading WhatsApp still work after an update: the lock keeps it out too. If something
  breaks, roll back in Cloudflare under the Worker's **Deployments**.
- Know about a flaw before it's published, or see everything in a very large package. The review is told what it
  wasn't shown.
- Run on time every day: GitHub can start timed workflows late. It also stops them after 60 quiet days in a public
  repository, so after 45 a small dated commit goes in.
