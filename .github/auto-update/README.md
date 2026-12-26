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
- **AI review**: reads the published differences and can only hold a change back. It has no tools, no job that runs
  package code can sign in to it, and a missing or unclear answer counts as a hold.
- **Separation**: no job that runs package code has a secret, can write, or can sign in anywhere. Nothing from outside
  can start the workflow. The actions it uses are pinned to exact commits.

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
2. **Settings > Environments > New environment**, named `auto-update`, limited to the `main` branch.
3. Let the AI review sign in without a stored key. In the Claude Console, open
   [Workload identity](https://platform.claude.com/keys/workload-identity), press **Connect workload** and pick
   **GitHub Actions**. Make the rule as narrow as it goes: audience `https://api.anthropic.com`, scope
   `workspace:inference`, ten minutes, one workspace, and these claims, all of them:

   | Claim | Value |
   | --- | --- |
   | `repository_id` | the number from `https://api.github.com/repos/OWNER/REPO` |
   | `ref` | `refs/heads/main` |
   | `environment` | `auto-update` |

   The number stays the same if the repository is renamed, and nobody else can ever get it. If the Console asks for a
   subject, it is `repo:OWNER@OWNER-ID/REPO@REPO-ID:environment:auto-update` for a repository made after July 15, 2026,
   and `repo:OWNER/REPO:environment:auto-update` for an older one.
4. Back in the `auto-update` environment, add these **variables**. None of them is a secret: they only work together
   with GitHub's signature for this repository. Without them nothing goes in, and serious flaws still send an email.

   | Variable | Value |
   | --- | --- |
   | `ANTHROPIC_FEDERATION_RULE_ID` | the rule's ID, starting with `fdrl_` |
   | `ANTHROPIC_ORGANIZATION_ID` | the ID on the Console's [Organization](https://platform.claude.com/settings/organization) page |
   | `REVIEW_MODEL` | a model name from Anthropic's model list |
   | `ANTHROPIC_WORKSPACE_ID` | only if the rule covers more than one workspace |

5. Optional, in **Settings > Secrets and variables > Actions**: the secret `SERVER_URL`, to have the lock checked daily,
   and the variable `BAILEYS_FAST_LANE`.
6. In the **Actions** tab, open Automatic updates and press **Run workflow** once.

To switch it off, open the same page and choose **Disable workflow**.

## What it can't do

- See whether signing in and reading WhatsApp still work after an update: the lock keeps it out too. If something
  breaks, roll back in Cloudflare under the Worker's **Deployments**.
- Know about a flaw before it's published, or see everything in a very large package. The review is told what it
  wasn't shown.
- Run on time every day: GitHub can start timed workflows late. It also stops them after 60 quiet days in a public
  repository, so after 45 a small dated commit goes in.
