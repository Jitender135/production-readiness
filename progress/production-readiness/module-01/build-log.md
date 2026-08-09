\# Module 01 Build Log



\## Base image decision

Debian Slim (node:20-slim) — chosen for glibc compatibility with provider SDKs (SendGrid/Twilio/Firebase) and easier debugging (bash/curl available), given this service isn't deploying frequently enough for Alpine's size savings to matter more than debugging ease.



\## Chunk 1: Single-stage build

Image size: 290MB disk usage / 71.4MB content size.

Endpoints verified working: GET /live -> {"status":"alive"}, GET /ready -> {"status":"ready"}.



\## Chunk 2: Multi-stage refactor

Real bug hit during refactor: build failed at COPY --from=builder /app/node\_modules because package.json has zero dependencies, so npm ci --omit=dev never creates a node\_modules directory at all. Fixed with `RUN mkdir -p node\_modules` in the builder stage before the copy.



Image size after multi-stage refactor: 290MB disk usage / 71.4MB content size -- IDENTICAL to single-stage.



Honest finding: multi-stage produced zero size savings here, and that's expected, not a failure of the technique. This service currently has no dependencies at all in package.json, so there was no dev-dependency bloat, no build toolchain output, and no compiled artifacts to strip out between stages. Almost the entire 71.4MB content size is the node:20-slim base image itself, which is identical in both stages. Multi-stage build's value is proportional to how much a project accumulates in devDependencies/build tools that the runtime doesn't need -- for a bare service with zero deps, there's nothing to discard, so the two approaches converge to the same result.



This matters as a real lesson: multi-stage builds are still the right default going forward (this service will grow real dependencies -- SendGrid/Twilio/Firebase SDKs, testing libraries), but the technique's benefit is not guaranteed or automatic; it's proportional to what's actually being discarded. A team seeing "multi-stage saved us nothing" on a trivial service should not conclude the technique doesn't work -- they should check whether there was meaningful bloat to remove in the first place.


## Chunk 3: Security hardening

### Non-root user
Added groupadd/useradd + USER appuser to the runtime stage. Verified directly: `docker exec myservice-test whoami` returned "appuser", not root.

### HEALTHCHECK - real bug found and fixed
Initial healthcheck used curl, per the module's Debian-track instructions. Container got stuck in "starting" / never went healthy. Diagnosed with `docker inspect --format='{{json .State.Health}}'`, which showed the actual healthcheck log: "/bin/sh: 1: curl: not found" (ExitCode 1) across multiple retries.

Root cause: the module's instructions only warned that Alpine lacks curl by default and needs `apk add curl` -- but node:20-slim (Debian-based) ALSO does not ship curl by default. This is a real gap in the module's own guidance, not a mistake in following it. Fixed by adding `RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*` to the runtime stage before HEALTHCHECK.

Verified fix: rebuilt, waited past start-period + one interval, `docker ps` showed "Up 24 seconds (healthy)" -- confirmed working, not assumed.

Size cost of adding curl: 290MB -> 307MB disk (+17MB), 71.4MB -> 76MB content (+4.6MB). Small, quantified, worth it for a working healthcheck plus having curl available for future debugging (part of the original Debian-over-Alpine reasoning from DECIDE).

### .dockerignore
Added standard ignore patterns (.git, node_modules, .env, tests, etc.).

## Failure-first drill
Not yet run -- planned as final verification step before BUILD submission.

## Failure-first drill results

Ran the drill for real: renamed .dockerignore away, rebuilt, compared to a normal build.

Without .dockerignore: build context transferred = 4.26kB, image = 307MB/76MB
With .dockerignore: build context transferred = 532B, image = 307MB/76MB

Honest finding: image size was identical both times, same pattern as the multi-stage result. Root cause: this is a freshly scaffolded project folder with no .git directory (never ran git init) and no local node_modules (package.json has zero dependencies, nothing installed locally to leak into the build context). The build context difference is real and measurable (4.26kB vs 532B, an 8x difference) but both are trivially small in absolute terms, so it doesn't show up in the final image size.

This confirms rather than contradicts the module's lesson: .dockerignore's impact is proportional to what's actually sitting in the project folder. In a real project with git history and a populated node_modules, the difference would be dramatic (hundreds of MB, per the module's own example). Here, with nothing local to exclude, the drill demonstrates the mechanism works (measurably smaller context transferred) without demonstrating the dramatic payoff, because the payoff only exists when there's bloat present to strip.

## Summary of Module 01 findings
Three chunks, three honest results, two real bugs found and fixed with proof:
1. Multi-stage build: no size difference (zero dependencies to strip) -- documented why, not treated as a failure.
2. Curl missing from node:20-slim for HEALTHCHECK: real bug, found via docker inspect health log showing "curl: not found", fixed with apt-get install, verified via docker ps showing (healthy).
3. .dockerignore drill: no final image size difference (no .git, no local node_modules to exclude) -- but build context transfer size difference (4.26kB vs 532B) proves the mechanism works; payoff is proportional to what's present to exclude.


## VERIFY: Investigating the 200MB target miss

Real image size: 307MB, over the checklist's 200MB target.

Layer breakdown via docker history:
- Debian base layer: 85.3MB
- Node.js runtime install: 126MB
- Yarn install (baked into node:20-slim by default): 7.32MB
- Our curl install: 11.9MB
- Our appuser creation: 41kB
- Our actual application code + node_modules + package.json: ~41kB total

Base node:20-slim image cost before we add anything: ~211MB+ (85.3 + 126 + minor layers). Our own additions across all 3 chunks total roughly 12MB, almost entirely the curl install for the healthcheck.

Conclusion: the 200MB target was not realistically achievable with node:20-slim as the base image -- the base image itself already exceeds it before any application code or hardening is added. This is a direct consequence of the DECIDE-step base image choice, not a mistake made during BUILD or VERIFY. Alpine (~5MB base vs Debian's ~211MB baked-in runtime cost) would have hit the 200MB target comfortably, which is exactly the tradeoff articulated in DECIDE: Alpine wins decisively on size, Debian wins on glibc compatibility and debugging ease (bash/curl availability, fewer musl-related surprises with provider SDKs).

This is a genuine tension worth naming honestly rather than silently missing the checklist: the module presents both a base-image tradeoff (DECIDE) and an absolute size target (VERIFY) that are not simultaneously satisfiable with the Debian choice for this runtime. Given the choice again with this specific 200MB constraint now known, Alpine would be the better fit for this Notification Service -- the SendGrid/Twilio/Firebase SDKs are used via HTTP API calls, not necessarily requiring native compiled dependencies, so the musl compatibility risk flagged in DECIDE may have been overweighted relative to the concrete, now-measured cost of Debian's runtime size.


## BREAK investigation

Reproduced the described symptom test directly: made a comment-only change to src/server.js and timed a rebuild with --progress=plain.

Result: symptom did NOT reproduce. Full build took 8.2s. Critically, the main `RUN npm ci` install step showed CACHED even after the source change -- only COPY . . and the lightweight steps after it re-ran, which is correct, expected behavior. .dockerignore is present and correctly configured (verified via cat).

Honest conclusion: our current Dockerfile already avoids this failure class, because package.json + lockfile are copied and installed BEFORE COPY . . -- exactly the caching-correct order established in BUILD. This is not a failure to find a bug; it confirms the structure already in place is doing its job.

Diagnosed the general failure mode the module describes, even without reproducing it locally:
1. Slow rebuilds: caused by COPY . . being placed BEFORE the package.json copy + install step. Any source change would then invalidate the install layer and force a full dependency reinstall every time.
2. Sensitive files in the image: caused by a missing, deleted, or broken .dockerignore (e.g. a typo like .evn instead of .env), which would let the full build context -- including real .env secrets, .git history -- get copied into the image via COPY . . .
3. Likely correlated root cause: a single bad Dockerfile edit that both reordered COPY instructions AND dropped or broke .dockerignore in the same change (e.g. a rushed fix, a bad merge) -- which is why both symptoms would appear together in a real incident rather than independently.


## FIX: Switched base image from Debian Slim to Alpine

Reopened the DECIDE-step base image choice, acted on the VERIFY-step finding that Debian's baked-in Node runtime (126MB) + base layer (85.3MB) made the 200MB target unreachable regardless of anything done in BUILD.

Verified this service has no native/compiled dependencies (zero deps in package.json, pure Node http module) -- meaning the musl-vs-glibc risk flagged in the original DECIDE reasoning doesn't actually apply here, making Alpine safe to adopt.

First attempt: switched to node:20-alpine, kept curl for the healthcheck (matching the Debian approach). Result: 201MB -- still 1MB over target. Investigated via docker history: curl added 5.37MB on top of Alpine's baked-in Node runtime (130MB) + base (9.11MB) + yarn (5.48MB, unused but included in the official image).

Second attempt: switched HEALTHCHECK from curl to wget --spider (the module's documented Alpine alternative), removing the explicit curl install entirely since wget ships free in Alpine's busybox. Result: 193MB -- under the 200MB target.

Full re-verification passed cleanly:
- Build succeeds
- GET /live and /ready both return successful responses
- docker exec whoami returns appuser (non-root)
- Image size: 193MB (under 200MB target)
- docker ps shows "Up 22 seconds (healthy)" -- healthcheck genuinely passing

Lesson: the DECIDE-step reasoning (Debian for glibc safety) was sound in the abstract, but should have been checked against this service's actual dependency profile before committing -- a service with zero native dependencies doesn't need Debian's compatibility guarantees, and the cost (100MB+ baked-in runtime overhead) wasn't worth paying for a risk that didn't apply. Decisions made without full information should be revisited once real constraints (the 200MB target) surface, not defended after the fact.


# Module 02 Build Log

## Repo setup
Discovered a pre-existing .git repo scoped to the entire home directory (C:/Users/Jitender singh), showing thousands of unrelated files as untracked. Did not delete it (unknown origin, risky to remove blind) -- instead ran `git init` inside production-readiness specifically, correctly scoping a new repo to just this project. Verified via `git rev-parse --show-toplevel`.

Pushed to a real GitHub repo: https://github.com/Jitender135/production-readiness

## Chunk 1: Lint + Test pipeline
Set up real ESLint (not a placeholder) and a real integration-style test that spawns the actual server process and curls /live and /ready -- mirrors the manual verification done throughout Module 01.

Real bug found immediately: initial ESLint config flagged `process` and `console` as undefined (no-undef errors) because Node.js globals weren't declared in eslint.config.js. This was a config bug, not an app bug -- fixed by adding globals: { process, console, setTimeout } to the config.

Verified locally before pushing: `npm run lint` and `npm test` both pass clean.

Wrote .github/workflows/ci.yml with checkout -> setup-node (with npm cache) -> npm ci -> lint -> test, triggered on push to main.

Pushed commit 5a795f8. Confirmed via GitHub Actions UI: CI #1 ran and passed in 25 seconds on real GitHub infrastructure, not simulated locally.