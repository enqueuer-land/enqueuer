# Enqueuer revival and rebrand

**Prepared:** December 2026
**Purpose:** A maintainer decision document based on a codebase review, package checks, and local checkout search. The plan is proposed work; no product rename or public release has been made.

## Executive assessment

Enqueuer addresses a real, still relevant problem: verifying a business journey that crosses synchronous APIs and asynchronous messages. Its task, actuator, and sensor model gives the project a coherent foundation, and its documentation already demonstrates an AMQP-to-HTTP callback scenario. I would preserve the idea and architecture, but I would not recommend it as a dependable default for a new production test suite until several execution lifecycle defects and release-contract gaps are fixed.

The opportunity is a focused, open-source runner for asynchronous integration journeys: trigger actions, observe correlated responses, and explain failures across service boundaries. The existing project has a companion GUI, Stacker, so a GUI rewrite is not the missing first step. Competitors and familiar tools can cover parts of this work; Enqueuer needs to prove that one complete journey is easier to run and diagnose, not claim that YAML or a broad plugin list is inherently better.

**Recommendation:** fund a small reliability revival, publish a verified reference workflow, then decide whether to launch under a new name. A new identity can make the idea easier to explain, but it cannot substitute for trustworthy cancellation, assertions, cleanup, and releases.

## Current status

The review examined source commit [`97cbb6d`](https://github.com/enqueuer-land/enqueuer/tree/97cbb6d815b80a3cf4d7c7340ecd86ef1d52f0f6). The codebase is a moderate-sized TypeScript project: approximately 130 non-test source files and 7,000 lines, alongside 82 test files and about 8,400 test lines. The architecture has useful choices worth keeping: sensors have a lifecycle, the reporter mounts listeners before outbound actions, tasks compose sequentially or in parallel, and plugins integrate through managers.

In the prior isolated audit, all 82 suites and 439 tests passed, and current source built under Node 22.14. These results show a workable foundation, not complete protocol reliability: coverage excludes sensors, actuators, and the CLI, and external broker integration was not exercised. Three lifecycle bugs were reproduced against unchanged source using controlled dependencies:

| Finding | Practical impact | Evidence |
|---|---|---|
| A task timeout returns without cancelling its work. | A timed-out scenario may still perform delayed actions and affect later tests. | [`TaskRunner`](https://github.com/enqueuer-land/enqueuer/blob/97cbb6d815b80a3cf4d7c7340ecd86ef1d52f0f6/src/task-runners/task-runner.ts#L107-L138) |
| Report publication awaits an array from `map`, rather than awaiting the individual promises. | The runner can report completion while asynchronous output is still pending. | [`EnqueuerRunner`](https://github.com/enqueuer-land/enqueuer/blob/97cbb6d815b80a3cf4d7c7340ecd86ef1d52f0f6/src/enqueuer-runner.ts#L43-L65) |
| `StreamSensor.onEnd` marks itself finished before checking whether it is unfinished. | The timed stream completion path can resolve a payload without running message hooks, assertions, or stores. | [`StreamSensor`](https://github.com/enqueuer-land/enqueuer/blob/97cbb6d815b80a3cf4d7c7340ecd86ef1d52f0f6/src/sensors/stream-sensor.ts#L165-L214) |

The checks above demonstrate specific control-flow failures, not that every adapter is broken. Fix them first because they undercut the runner's central promise: that a completed scenario means its work and verification actually completed.

The latest published npm version found was **6.0.5**, published June 10, 2025. A clean 6.0.5 install passed import, CLI help, and protocol-list smoke checks on Node 22.14. This corrects a broader earlier concern: the latest package is loadable. The older 6.0.0 package does have a missing-module failure. There is a separate compatibility gap: current core exports Actuator/Sensor interfaces while the MQTT plugin still uses Publisher/Subscription interfaces. The checked-in Travis configuration targets Node 12/14 and calls a lint script that is not present. Passing documentation builds do not establish engine or adapter integration health. See the [technical evaluation](../../reports/Enqueuer%20technical%20evaluation.md) for scope and detail.

The concept remains interesting, with a clear boundary: test-runner and adapter compatibility are the product; rebuilding broker infrastructure, expanding every protocol, or adding another GUI are not prerequisites. Treat plugins as supported only when their compatibility is demonstrated against a stated core version.

## Revival implementation status

The working tree now contains fixes for the three lifecycle findings: task deadlines signal cancellation and stop later scheduling; report output is awaited and failures are surfaced; stream message hooks run through a single completion path. It also adds CI for Node 24 and 26, plus a clean packed-package smoke check for imports, declarations, CLI aliases, and HTTP protocol discovery. The package's `types` path now matches `typings`, and `prepublishOnly` no longer formats source or links globally. Node 24 and 26 are currently listed as LTS lines in the [Node.js release schedule](https://nodejs.org/en/about/previous-releases).

**Validation on the available Node 25.8.2 environment:** `npm run build` passed; full coverage passed with 84 suites and 453 tests; the four focused regression suites passed with 19 tests; and `npm run listsDescriptions` passed after removing its global `nqr` dependency. The full example command could not complete because this sandbox blocks its TCP/UDP listener binds (`EPERM`). The packed-package smoke check reached a local npm cache permission error first; after isolating its cache, the clean consumer install could not complete because registry access is restricted here. The workflow itself has not run remotely, so Node 24/26 CI and the consumer install remain to be confirmed. The deadline can stop follow-on work and ignore late results, but cannot reverse network I/O an adapter already dispatched. Existing public package, repository, CLI, and Enqueuer class names remain unchanged; the only source rename is a private task variable clarified as `rootTask`.

The next requested phase is dependency modernization, including major-version upgrades and repair of any resulting breakage. It has not started; complete it after this reliability change is committed.

## Technical priorities

### 1. Make execution lifecycle semantics reliable

- Specify what a timeout means: stop scheduling work, signal cancellation to in-flight operations where possible, wait for bounded cleanup, and report any operation that cannot be cancelled.
- Await report output before returning success or failure. Define how multiple output failures are surfaced.
- Repair stream completion so each accepted message gets the documented hooks and assertions exactly once, including end-of-stream and timeout cases.
- Add deterministic regression tests for timeout during delayed work, cleanup completion, unresolved/rejected reporters, stream end, and repeated completion signals.
- Audit listener removal, stores, and state between sequential and concurrent runs. The static review raised lifecycle questions here; treat them as investigation items until verified.

### 2. Establish a real release and plugin contract

- State the supported Node LTS lines and a support policy that can be updated as Node versions change.
- Run formatting, lint, typecheck/build, unit tests, adapter contract tests, and CLI smoke tests in CI using the committed lockfile.
- Test the exact packed npm artifact from a clean consumer: import and public types, CLI commands, required runtime files, and one runnable scenario.
- Publish a core/plugin compatibility matrix. Migrate the MQTT plugin API deliberately and test it against the packed artifact before calling it supported.
- Publish only the artifact that passed those gates; keep legacy or community adapters clearly identified as unverified until they pass.

### 3. Make one reference journey excellent

Use a local HTTP → AMQP → callback scenario already close to the project's documented strengths. Give each run a unique correlation ID and isolated queue/state; start listeners before triggering actions; use bounded deadlines; verify the callback and event; and clean up listeners and queues on both success and failure. Provide a readable event timeline and actionable failure output, including the last observed event and cleanup result. Redact secrets and make payload capture opt-in where it might expose sensitive data.

Add negative cases for a wrong correlation ID, absent message, malformed payload, broker disconnect, deadline expiry, and failed assertion. Run repeated and concurrent scenarios to detect state bleed and leaked resources. These checks should be measured and reported; a fixed repetition count is a smoke gate, not proof of reliability.

## Revival roadmap

Estimates below are focused engineering days for one maintainer familiar with the code. They are planning ranges, not commitments; calendar time will be longer when broker setup, plugin owners, or review availability is involved.

| Milestone | Estimate | Exit gate |
|---|---:|---|
| **1. Lifecycle correctness** | 3–6 days | Regression tests reproduce the three findings before fixes and pass after; cancellation, completion, and cleanup semantics are documented. |
| **2. CI and artifact contract** | 4–7 days | Supported Node lines pass clean CI; the packed artifact works in a fresh consumer; advertised official adapters pass a versioned compatibility matrix. |
| **3. Reference journey and diagnostics** | 5–10 days | The HTTP-to-AMQP-to-callback journey and negative variants behave as specified; concurrent runs are isolated; resources are cleaned up. |
| **4. Rebrand preview and migration** | 3–6 days | The chosen identity completes collision checks; old and new install/CLI/configuration paths are documented; fresh-install preview users can run the example. |

**Total: 15–29 focused engineering days**, with some documentation and naming work able to run alongside implementation. Plugin migration breadth and external-service surprises could increase this. Keep each milestone reviewable and resist turning the first release into a broad rewrite.

### Defer until the gates pass

- Expanding the protocol catalog beyond a small, explicitly supported set.
- Rebuilding Stacker or adding a second GUI.
- Cloud scheduling, load testing, and a language rewrite.
- Marketing claims about adoption, speed, or ease before user evidence exists.

These are sequencing decisions. They do not imply those features lack value; they keep the first revival testable.

## Rebrand direction

No remembered naming document was found in the current checkout, the available Git history, or the local repository locations searched. CopperBox is the user's selected creative direction, not a recovered prior decision. The search was bounded; this does not establish that no such file exists elsewhere on the computer.

**Chosen direction: CopperBox.** The name combines the copper of circuit boards with the “box” in black-box and white-box testing. It gives the product a useful visual world—circuits, instruments, and a small robot exploring a test box—while suggesting tests from the outside and inside. Because the name alone does not explain asynchronous integration testing, pair it with a plain descriptor such as **“End-to-end testing for connected systems.”** A supporting line could be **“Test from the outside in.”**

The name is selected as the creative direction, but it has not been cleared or reserved. Before changing public identifiers, check exact and similar names across software products, GitHub, npm, domains, social handles, and relevant trademark databases. A web search alone is not legal clearance. Keep the Enqueuer Task / Actuator / Sensor vocabulary where it maps to the code; CopperBox is the product identity, not a reason to rename stable APIs. Stacker could later become “CopperBox Studio” only as a separate decision. The earlier brainstorming and collision research are summarized in the [brand research notes](../../research_notes/Enqueuer%20revival%20and%20rebrand/brand.md).

Preserve the existing Task / Actuator / Sensor vocabulary where it explains the code. Introduce scenarios in user-facing material, with simple descriptions (“send an action,” “listen for a response”). Avoid renaming configuration keys in the first branded release.

### Migration principles

1. Record the final name and checks before changing public identifiers; release the first reliability milestone under Enqueuer if that reduces migration risk.
2. Publish a new package/CLI only with a clear relationship to the old package. Keep `enqueuer` and `nqr` as documented compatibility entry points for an announced migration window where technically feasible.
3. Preserve YAML and plugin compatibility in the first brand release. Document the old Publisher/Subscription and current Actuator/Sensor APIs with before/after examples; do not promise blind automated conversion of JavaScript hooks.
4. Keep one runtime instance if old and new packages act as wrappers, to avoid split global state. Use SemVer for behavioral/API breaks and publish a tested core/plugin matrix.
5. Update package metadata, docs, examples, Stacker references, redirects, and migration guide from a single checklist. Rename repositories or deprecate old packages only after the preview passes and the maintainer accepts the name.
6. Ask a few integration engineers to install from scratch and run the reference journey. Fix installation blockers and observe where correlation and failure diagnostics remain confusing before claiming usability improvements.

## Immediate next actions

1. Add focused regression coverage for task cancellation, stream completion hooks, and asynchronous report outputs; the first source fixes are in the working tree but remain unverified.
2. Run the build, existing coverage suite, and packed-package smoke check locally, then resolve any failures. The Node 24/26 CI workflow is in place but has not run.
3. Agree on the first supported adapter set; use HTTP plus one message broker as the release target, then migrate and validate MQTT separately.
4. Build the reference journey with correlation, deadlines, cleanup, negative cases, and a readable event timeline.
5. Complete the CopperBox name and identifier checks; document what is available before reserving anything.
6. Develop a small robot/circuit visual direction and test whether the descriptor makes the product category clear to a few integration engineers.
7. Ship a public preview only when the reference journey runs from a fresh install and the migration path is explicit.

## Checkout and scope notes

No pre-existing Enqueuer source checkout was found in the local repository locations searched. A folder with that name exists inside an unrelated work repository, but it contains integration fixtures and was left untouched. A movable source checkout is available at [`enqueuerland/enqueuer`](.). Its remote is `https://github.com/enqueuer-land/enqueuer.git`, with local `master` tracking `origin/master`.

This session could not create the requested sibling directory `~/Projects/Dev/Side Projects/enqueuerland/enqueuer` because filesystem permissions restrict writes to the current `tactical-squad` workspace. The checkout and report are together here so the folder can be moved when that destination is writable. The working tree contains the revival report, source fixes, package script/type metadata changes, a package smoke script, and a CI workflow. None are committed or published; no GitHub repository, npm package, public brand, or public package/CLI identifier was changed.
