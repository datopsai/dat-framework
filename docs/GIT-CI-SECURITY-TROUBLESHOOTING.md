# Handling Security Check Failures on GitHub

A beginner-friendly guide for understanding and fixing the red X marks that appear on your Git commits.

---

## Table of Contents

1. [What Are These Red X Marks?](#1-what-are-these-red-x-marks)
2. [How Our Security Scan Works](#2-how-our-security-scan-works)
3. [Reading a Failure Report](#3-reading-a-failure-report)
4. [Common Failures and How to Fix Them](#4-common-failures-and-how-to-fix-them)
5. [Step-by-Step Fix Workflow](#5-step-by-step-fix-workflow)
6. [Old Commits Still Show Red — Is That Normal?](#6-old-commits-still-show-red--is-that-normal)
7. [Dependabot Pull Requests](#7-dependabot-pull-requests)
8. [Trivy Container Scanning](#8-trivy-container-scanning)
9. [Quick Reference Commands](#9-quick-reference-commands)
10. [FAQ](#10-faq)

---

## 1. What Are These Red X Marks?

When you push code to GitHub, automated checks run against your code. You'll see icons next to each commit:

| Icon | Meaning | What to Do |
|------|---------|-----------|
| ✅ Green check | All checks passed | Nothing — everything is fine |
| ❌ Red X | One or more checks failed | Investigate and fix (see below) |
| 🟡 Yellow dot | Checks are still running | Wait a minute and refresh |

### Plain English

Think of it like a building inspector. Every time you submit new work (push a commit), an inspector (GitHub Actions) automatically reviews it. A red X means the inspector found a problem. A green check means everything passed.

### Technical

GitHub Actions runs our `.github/workflows/security.yml` workflow on every push to `main`. This workflow has 4 jobs:
1. **Root Workspace Audit** — checks the top-level lockfile
2. **Service Audits (16 parallel)** — checks each microservice's dependencies
3. **Trivy Config Scan** — scans Dockerfiles for misconfigurations
4. **Trivy Image Scan** — scans base Docker images for known vulnerabilities

---

## 2. How Our Security Scan Works

### The Pipeline (What Happens When You Push)

```
You push code to main
        ↓
GitHub detects the push
        ↓
GitHub Actions starts 4 jobs:
        ↓
┌──────────────────────────────────────────────┐
│  Job 1: Root Workspace Audit                 │
│    1. Downloads your code                    │
│    2. Runs "npm ci" (strict install)         │
│    3. Runs "npm audit" (vulnerability check) │
├──────────────────────────────────────────────┤
│  Job 2: Service Audits (x16 in parallel)     │
│    Same as above, but for each microservice  │
├──────────────────────────────────────────────┤
│  Job 3: Trivy Config Scan                    │
│    Scans Dockerfiles for security issues     │
├──────────────────────────────────────────────┤
│  Job 4: Trivy Image Scan (x4 in parallel)    │
│    Scans base images: node, postgres, etc.   │
└──────────────────────────────────────────────┘
        ↓
Results appear as ✅ or ❌ next to your commit
```

### Key Concept: `npm ci` vs `npm install`

| Command | What It Does | When It Fails |
|---------|-------------|---------------|
| `npm install` | Reads `package.json`, installs packages, **updates** `package-lock.json` | Rarely fails |
| `npm ci` | Reads `package-lock.json` exactly, **refuses** to update it | Fails if lockfile is out of sync |

**Why does this matter?** GitHub Actions uses `npm ci` (the strict one). So if your `package-lock.json` doesn't perfectly match `package.json`, the check fails — even though `npm install` would work fine on your machine.

### Plain English

`npm install` is forgiving — it figures things out and adjusts. `npm ci` is strict — if anything is out of place, it refuses to continue. CI (Continuous Integration) servers use the strict one to catch problems early.

---

## 3. Reading a Failure Report

### How to Check What Failed

**From GitHub website:**
1. Go to your repository on GitHub
2. Click the ❌ next to a commit, or go to the **Actions** tab
3. Click the failed workflow run
4. Click the red failed job to see the log

**From command line:**
```bash
# List recent workflow runs
gh run list --limit 5

# View the failed log for a specific run
gh run view <RUN_ID> --log-failed
```

### Example Output (What You'll See)

```
npm error `npm ci` can only install packages when your package.json
and package-lock.json or npm-shrinkwrap.json are in sync.
Please update your lock file with `npm install` before continuing.

npm error Missing: @dat/agent-registry-service@1.0.0 from lock file
npm error Missing: @dat/org-webhook-service@1.0.0 from lock file
npm error Missing: express@4.18.2 from lock file
```

### How to Read This

| Error line | What it means |
|-----------|--------------|
| `npm ci can only install packages when...in sync` | The lockfile doesn't match package.json |
| `Missing: @dat/agent-registry-service@1.0.0 from lock file` | A package listed in package.json isn't in the lockfile |
| `Missing: express@4.18.2 from lock file` | A dependency of that package is also missing |

---

## 4. Common Failures and How to Fix Them

### Failure Type 1: Lockfile Out of Sync

**What happened:** You added a new service or package to `package.json` (or its workspaces) but didn't run `npm install` to update the lockfile.

**Symptoms:**
```
npm error `npm ci` can only install packages when your package.json
and package-lock.json are in sync.
npm error Missing: <package-name> from lock file
```

**Fix:**
```bash
# Step 1: Regenerate the lockfile
npm install

# Step 2: Check what changed
git diff --stat package-lock.json

# Step 3: Commit and push
git add package-lock.json
git commit -m "Sync package-lock.json with workspace packages"
git push
```

**How to avoid it:** Always run `npm install` at the project root after adding new workspace packages or editing any `package.json`.

---

### Failure Type 2: Vulnerability Found (npm audit)

**What happened:** A dependency has a known security vulnerability.

**Symptoms:**
```
6 vulnerabilities (2 moderate, 3 high, 1 critical)
```

**Fix options (from safest to most aggressive):**

```bash
# Option A: Auto-fix (safe — only patches and minor bumps)
npm audit fix

# Option B: See what would change first
npm audit fix --dry-run

# Option C: Force fix (risky — may include major version bumps)
npm audit fix --force

# Option D: Ignore if it's a dev-only or low-risk issue
# (document the decision in your PR description)
```

**When to ignore:** If the vulnerability is only in a dev dependency (like a test tool) and doesn't affect production, you can note it and move on. Critical vulnerabilities in production dependencies should always be fixed.

---

### Failure Type 3: Trivy Config Scan Failed

**What happened:** Trivy found a security issue in a Dockerfile or docker-compose file.

**Symptoms:**
```
CRITICAL: Running as root user
HIGH: No HEALTHCHECK defined
```

**Common Trivy findings and fixes:**

| Finding | Fix |
|---------|-----|
| `Running as root` | Add `USER node` at end of Dockerfile |
| `No HEALTHCHECK` | Add `HEALTHCHECK CMD wget -q -O- http://localhost:PORT/health` |
| `COPY with --chown missing` | Use `COPY --chown=node:node . .` |
| `Using latest tag` | Pin to specific version: `FROM node:20-alpine` not `FROM node:latest` |

---

### Failure Type 4: Trivy Image Scan Failed

**What happened:** A base Docker image (e.g., `node:20-alpine`) has known CVEs.

**Symptoms:**
```
node:20-alpine (alpine 3.19.1)
Total: 3 (HIGH: 2, CRITICAL: 1)

┌──────────────┬────────────────┬──────────┐
│ Library      │ Vulnerability  │ Severity │
├──────────────┼────────────────┼──────────┤
│ libcrypto3   │ CVE-2024-XXXXX │ CRITICAL │
└──────────────┴────────────────┴──────────┘
```

**Fix:** These are usually fixed by waiting for the base image maintainers to release a patched version. You can:
1. Check if a newer tag is available: `docker pull node:20-alpine` and see if it's updated
2. Rebuild your images to pick up the fix: `docker compose build --no-cache`
3. These jobs have `continue-on-error: true`, so they won't block your other checks

---

## 5. Step-by-Step Fix Workflow

When you see a red X on your commit, follow this flowchart:

```
See ❌ on commit
      ↓
Run: gh run list --limit 3
      ↓
Find the failed run ID
      ↓
Run: gh run view <ID> --log-failed
      ↓
Read the error message
      ↓
┌─────────────────────────────────────────┐
│ "package-lock.json are in sync" error?  │
│    → npm install                        │
│    → git add package-lock.json          │
│    → git commit + push                  │
├─────────────────────────────────────────┤
│ "X vulnerabilities" from npm audit?     │
│    → npm audit fix                      │
│    → Test your app still works          │
│    → git add + commit + push            │
├─────────────────────────────────────────┤
│ Trivy config scan failed?               │
│    → Fix the Dockerfile issue           │
│    → git add + commit + push            │
├─────────────────────────────────────────┤
│ Trivy image scan failed?                │
│    → Usually wait for upstream fix      │
│    → These have continue-on-error: true │
│    → Won't actually block you           │
└─────────────────────────────────────────┘
      ↓
Verify fix: gh run list --limit 1
      ↓
See ✅ → Done!
```

### Complete Example: Fixing a Lockfile Sync Issue

```bash
# 1. You pushed code and see a red X
# 2. Check what failed
gh run list --limit 3

# Output:
# completed  failure  Update docs  Security Scan  main  push  21843183409

# 3. See the error details
gh run view 21843183409 --log-failed

# Output: "Missing: @dat/agent-registry-service@1.0.0 from lock file"

# 4. Fix it
npm install

# 5. Verify the fix locally
grep -c "agent-registry-service" package-lock.json
# Should output a number > 0

# 6. Commit and push
git add package-lock.json
git commit -m "Sync package-lock.json with workspace packages"
git push

# 7. Wait ~60 seconds, then verify
gh run list --limit 1
# Output: completed  success  ✅
```

---

## 6. Old Commits Still Show Red — Is That Normal?

**Yes, this is completely normal.**

### Plain English

Each commit's check result is a snapshot in time. It records what happened when that specific code was tested. Old commits that were tested with a broken lockfile will always show ❌ — they can't be retroactively changed. It's like a grade on a test you already took; you can't go back and change it.

### Technical

GitHub Actions check runs are immutable records tied to a specific commit SHA. The status (success/failure) is stored permanently. Even if you fix the issue in a later commit, the old commit's status stays as it was when the workflow ran.

### What matters

Only the **latest commit** status matters. If your most recent push shows ✅, you're good. A history of ❌ followed by ✅ simply means you found and fixed the problem.

```
❌ commit A  (lockfile broken)      ← permanent, can't change
❌ commit B  (still broken)         ← permanent, can't change
❌ commit C  (still broken)         ← permanent, can't change
✅ commit D  (lockfile fixed!)      ← this is all that matters
✅ commit E  (new work, passes)     ← all future commits pass too
```

---

## 7. Dependabot Pull Requests

Dependabot automatically creates pull requests when it finds outdated or vulnerable dependencies.

### What to Do When You See a Dependabot PR

```
1. Read what package it's updating and why
      ↓
2. Check the version change type:
   • Patch (1.0.0 → 1.0.1): Almost always safe. Bug fix or security patch.
   • Minor (1.0.0 → 1.1.0): Usually safe. New features, no breaking changes.
   • Major (1.0.0 → 2.0.0): Potentially breaking. Review release notes.
      ↓
3. Check if the CI checks pass on the PR
      ↓
4. Decide:
   • @types/* packages: Safe to merge (these are just TypeScript definitions)
   • Security patches: Merge promptly
   • Major bumps: Review release notes, test locally, consider impact
      ↓
5. Merge or close with reason
```

### Common Dependabot Commands

Comment these on a Dependabot PR:

| Command | What It Does |
|---------|-------------|
| `@dependabot rebase` | Rebase the PR against main (use when there are conflicts) |
| `@dependabot merge` | Merge the PR if CI passes |
| `@dependabot close` | Close the PR (e.g., you're deferring this upgrade) |
| `@dependabot ignore this major version` | Stop PRs for this major version |

### Lockfile Conflicts Between Dependabot PRs

Merging one Dependabot PR can break another's lockfile. If you see conflicts:
1. Comment `@dependabot rebase` on the conflicting PR
2. Wait for Dependabot to update the PR automatically
3. Review and merge as normal

---

## 8. Trivy Container Scanning

Trivy scans two things in our pipeline:

### Config Scan (Dockerfiles)

Checks your Dockerfiles and compose files for security best practices. Failures here mean your Docker configuration has an issue you should fix in your code.

### Image Scan (Base Images)

Checks base images (`node:20-alpine`, `postgres:16-alpine`, etc.) for known CVEs. These are upstream issues — you can't fix them directly. They're marked `continue-on-error: true` so they don't block your work.

### Plain English

Config scan = "Is your recipe written safely?" (you control this)
Image scan = "Are your ingredients free from contamination?" (the supplier controls this)

---

## 9. Quick Reference Commands

### Check Status

```bash
# See recent workflow runs (✅ or ❌)
gh run list --limit 5

# See failed logs for a specific run
gh run view <RUN_ID> --log-failed

# See all jobs in a run (which passed/failed)
gh run view <RUN_ID>

# Watch a running workflow
gh run watch
```

### Fix Lockfile Issues

```bash
# Regenerate lockfile
npm install

# Verify a package is in the lockfile
grep -c "<package-name>" package-lock.json

# Commit the fix
git add package-lock.json
git commit -m "Sync package-lock.json"
git push
```

### Fix Vulnerability Issues

```bash
# See all vulnerabilities
npm audit

# Auto-fix safe ones
npm audit fix

# See what fix would do without doing it
npm audit fix --dry-run

# Check a specific service
cd src/services/<name>
npm audit
```

### Dependabot

```bash
# List open Dependabot PRs
gh pr list --label dependencies

# View a specific PR
gh pr view <PR_NUMBER>
```

---

## 10. FAQ

### Q: The security scan failed but my code works fine locally. Why?

**A:** The CI environment uses `npm ci`, which is stricter than `npm install`. Your local machine may have packages installed that aren't recorded in the lockfile. Run `npm install` locally, commit the updated `package-lock.json`, and push.

### Q: Should I fix every `npm audit` vulnerability?

**A:** Prioritize:
- **Critical/High in production deps** → Fix immediately
- **Moderate in production deps** → Fix soon
- **Any severity in dev-only deps** → Fix when convenient
- **Vulnerabilities with no fix available** → Document and monitor

### Q: My fix didn't make the old commits turn green. Did I do something wrong?

**A:** No. Old commit statuses are permanent historical records. Only the latest commit's status matters. See [Section 6](#6-old-commits-still-show-red--is-that-normal).

### Q: What does `continue-on-error: true` mean in the workflow?

**A:** It means the job runs and reports results, but a failure won't block the overall workflow. We use this for Trivy image scans (upstream issues we can't control) and service-level audits (informational).

### Q: I see "ERESOLVE" errors in the CI log. What does that mean?

**A:** Dependency resolution conflict. Two packages need different versions of the same dependency. Usually happens after merging a Dependabot PR that bumped one package but not its companion. Fix:
```bash
# Delete lockfile and regenerate
rm package-lock.json
npm install
git add package-lock.json
git commit -m "Regenerate lockfile to resolve dependency conflicts"
git push
```

### Q: The scan runs on a schedule (Monday/Thursday at 6 AM UTC). Why?

**A:** New vulnerabilities are discovered daily. Scheduled scans catch issues in dependencies even when no code changes were made. If a scan fails on schedule, it means a new CVE was published for one of our dependencies since the last push.

### Q: How do I know if a failure is blocking me?

**A:** Check the workflow file. Jobs with `continue-on-error: true` are informational only. Jobs without it will make the overall status ❌. Currently:
- **Root Workspace Audit** → informational (`continue-on-error: true`)
- **Service Audits** → informational (`continue-on-error: true`)
- **Trivy Config Scan** → **blocking** (`exit-code: '1'`)
- **Trivy Image Scan** → informational (`continue-on-error: true`)

---

## Glossary

| Term | Plain English | Technical Definition |
|------|-------------|---------------------|
| **CI** | Automatic testing that runs when you push code | Continuous Integration — automated build and test pipeline |
| **GitHub Actions** | GitHub's built-in automation system | Workflow automation platform triggered by repository events |
| **Workflow** | A set of automated steps defined in a YAML file | A configurable automated process in `.github/workflows/` |
| **Job** | One task within a workflow | A set of steps that execute on the same runner |
| **npm ci** | Strict package installer (fails if lockfile is wrong) | Clean install from lockfile with zero tolerance for mismatches |
| **npm audit** | Checks your packages for known security problems | Scans dependency tree against the npm advisory database |
| **Lockfile** | Records the exact version of every package installed | `package-lock.json` — deterministic dependency tree |
| **CVE** | A cataloged security bug | Common Vulnerabilities and Exposures — unique ID for each known vulnerability |
| **Trivy** | A tool that scans Docker images for security issues | Open-source vulnerability scanner by Aqua Security |
| **Dependabot** | GitHub's automatic dependency updater | Bot that creates PRs when newer/safer versions of packages are available |
| **Workspace** | Our monorepo groups multiple packages together | npm workspaces — multiple `package.json` files in one repository |
| **ERESOLVE** | Two packages disagree on which version of something to use | npm dependency resolution failure — version constraint conflict |

---

*Document version: 1.0 — February 2026*
*For the DAT Platform (datops.ai)*
