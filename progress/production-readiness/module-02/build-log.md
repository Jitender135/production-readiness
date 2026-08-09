\# Module 02 Build Log



\## Repo setup

Discovered a pre-existing .git repo scoped to the entire home directory (C:/Users/Jitender singh), showing thousands of unrelated files as untracked. Did not delete it (unknown origin, risky to remove blind) -- instead ran `git init` inside production-readiness specifically, correctly scoping a new repo to just this project. Verified via `git rev-parse --show-toplevel`.



Pushed to a real GitHub repo: https://github.com/Jitender135/production-readiness



\## Chunk 1: Lint + Test pipeline

Set up real ESLint (not a placeholder) and a real integration-style test that spawns the actual server process and curls /live and /ready -- mirrors the manual verification done throughout Module 01.



Real bug found immediately: initial ESLint config flagged `process` and `console` as undefined (no-undef errors) because Node.js globals weren't declared in eslint.config.js. This was a config bug, not an app bug -- fixed by adding globals: { process, console, setTimeout } to the config.



Verified locally before pushing: `npm run lint` and `npm test` both pass clean.



Wrote .github/workflows/ci.yml with checkout -> setup-node (with npm cache) -> npm ci -> lint -> test, triggered on push to main.



Pushed commit 5a795f8. Confirmed via GitHub Actions UI: CI #1 ran and passed in 25 seconds on real GitHub infrastructure, not simulated locally.



\## PAUSE: Fail-fast drill



Intentionally added an unused variable to src/server.js, pushed. Real GitHub Actions run (CI #2, commit 750c1e5) failed in 14s total, with the lint step alone taking 11s -- the test step never ran at all, confirming fail-fast behavior works correctly in a sequential pipeline.



GitHub's own annotation pinpointed the exact error: src/server.js#L23, "'unusedVariable' is assigned a value but never used" -- matching the local ESLint output exactly.



Unprompted bonus finding: GitHub flagged a real, current warning -- "Node.js 20 is deprecated. The following actions target Node.js 20 but are being forced to run on Node.js 24." This wasn't part of the intentional break; it surfaced because the workflow's setup-node version (20) was already stale against GitHub's runner requirements. Fixed by reverting the lint violation and pinning node-version to 24 in the same commit.



Verified fix: CI #3 (commit 058103f) passed clean in 10s, deprecation warning gone.

## Chunk 2: Docker build stage with SHA tagging

Added a build job gated on lint-and-test via `needs: lint-and-test`. Confirmed via GitHub Actions UI (CI #4, commit 4f1460c) that build only started after lint-and-test succeeded -- jobs ran sequentially as expected, not in parallel, consistent with the sequential pipeline shape chosen in DECIDE.

Real proof from the "Confirm image built" step log:
notification-service   4f1460c7f290c250826f6b4452f900edce79bf4c   71313c5d6f9d   1 second ago   136MB

Image tagged with the full git commit SHA (github.sha), matching commit 4f1460c pushed to trigger the run. Size (136MB) is consistent with the Alpine-based multi-stage Dockerfile established in Module 01 -- confirms the same production-hardened image builds correctly in CI, not just locally.

## Chunk 3: Push to registry with secrets

Used GitHub Container Registry (ghcr.io) with the auto-provided GITHUB_TOKEN secret -- no manual secret creation needed, since GitHub Actions provisions this automatically per-run with scoped permissions (packages: write declared explicitly in the workflow's permissions block).

Push gated to main branch only via `if: github.ref == 'refs/heads/main'`, matching the module's requirement that feature branches lint/test but never push images.

Real proof: package "notification-service" now visible at github.com/Jitender135?tab=packages, published by Jitender Singh in Jitender135/production-readiness. Full push log shows every image layer transitioning Preparing -> Waiting -> Pushed, ending with a real digest: sha256:eb3e43840338e0f2a99853800553b6807ac4ab28a8e9aae433f9ad7e342f24ee, size 2192 (manifest size, not image size).

Confirmed no secrets ever appeared in the workflow file or logs -- GITHUB_TOKEN is referenced via ${{ secrets.GITHUB_TOKEN }} and never printed directly; only the final image tag was echoed in the "Print image tag" step, which is a safe confirmation, not a credential dump.


## Chunk 4: Hardening

Added timeout-minutes: 15 to both jobs. Added npm dependency caching via cache: 'npm' in setup-node (already present since Chunk 1). Added an image size threshold guardrail (200MB) that runs docker image inspect, computes size in MB, and fails the job if it exceeds the threshold -- runs BEFORE the push step, so an oversized image never reaches the registry.

Real proof (CI #6, commit cdd44b7): "Image size: 129MB" -- correctly under threshold, guardrail passed genuinely rather than being untested. Total pipeline time: 30s.

## BREAK: Three injected bugs, real evidence for each

### Symptom 1: Secret exposure via echo
Added a "Debug print token" step: echo "Using token ${{ secrets.GITHUB_TOKEN }}". Pushed on feature/break-test (CI #9). Real result: GitHub's automatic secret masking caught it -- log showed "Using token ***", not the actual value. Important nuance: this is GitHub auto-masking a recognized GITHUB_TOKEN pattern, not the echo command being safe. A manually-created secret with an unusual value, or a token transformed before printing (concatenated, encoded), could bypass this masking. The echo itself remains the real bug regardless of whether masking caught it this time -- masking is a safety net, not a fix, and should never be relied on as the actual defense.

### Symptom 3: Unintended deployment from feature branch
Changed trigger from branches: [main] to branches: ['**'] and removed the if: github.ref == 'refs/heads/main' gate from the push step. Pushed on feature/break-test (CI #9). Real result: build-and-push ran and succeeded in 14s, confirmed via the job graph showing both jobs green on a non-main branch -- an actual image was pushed to the registry from unmerged, unreviewed code.

### Symptom 2: Cache misconfiguration
Set cache-dependency-path to a nonexistent file (wrong-directory/package-lock.json). Pushed on main (CI #10). Real result differed from the module's described symptom: instead of a silent 3-4x slowdown, the pipeline hard-failed in 9s with "Error: Some specified paths were not resolved, unable to cache dependencies."

This is a genuinely more precise finding than the generic symptom description: actions/setup-node@v4 treats an UNRESOLVABLE cache path as a fatal setup error, not a silent degraded-but-working state. The slowdown symptom the module describes would require a path that resolves successfully but points at the WRONG lockfile (cache key never matches the real dependency state, forcing a full reinstall every run without ever failing outright) -- a subtler, harder-to-notice bug than what was actually reproduced here. Both are real cache misconfiguration failure modes; this one is more visible (hard fail) and therefore arguably less dangerous than the quieter slowdown variant, since a hard failure gets noticed immediately while a silent 3x slowdown might be tolerated for weeks before anyone investigates.

### Cleanup
Reset main to the last known-good commit (2d46453), force-pushed to overwrite the broken cache-path commit on origin, deleted feature/break-test both locally and remotely. Confirmed clean state via git log and git status before proceeding to FIX.

## FIX: Verified all three issues resolved with real evidence

Confirmed via direct file inspection (commit 3be9ba5) that main's workflow already had: no debug echo of secrets, the branch gate present on the push step, and no cache-path override.

Issue 1 (secrets): confirmed by inspection -- no echo of secrets.GITHUB_TOKEN anywhere in the file.

Issue 2 (cache): re-ran on main (commit 3be9ba5). Setup Node.js log showed "Cache hit for: node-cache-Linux-x64-npm-2b368bea..." and "Cache restored successfully" -- genuine cache hit confirmed, not just absence of error.

Issue 3 (branch gate): first verification attempt revealed a NEW real bug -- the workflow trigger was still `branches: [main]` from Module 02's original BUILD chunk, meaning feature branches got NO CI runs at all (not even lint-and-test), which is stricter than intended and defeats the purpose of pre-merge feedback. Confirmed by pushing an empty commit to feature/verify-fix and finding zero matching runs in the Actions list.

Fixed by changing the trigger to `branches: ['**']` (all branches) while keeping the step-level `if: github.ref == 'refs/heads/main'` gate on the push step specifically -- this is the correct combination the module actually intends: lint+test run everywhere for fast feedback, only main triggers a registry push.

Re-verified (CI #14, commit 0159f56, feature/verify-fix branch): lint-and-test ran normally, build-and-push ran and succeeded in 16s, with "Push image to registry" showing the skip icon and 0s runtime while every other step (build, size check, print tag) executed normally. This proves the fix precisely: the branch builds and validates but the actual push is gated correctly.

## Cleanup
Deleted feature/verify-fix branch after verification.