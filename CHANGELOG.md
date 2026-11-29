# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.19.0] - 2026-11-29

- `aiws remind [--older-than HOURS] [--dry-run]`: lists the requirements that have waited for a person longer
  than HOURS (default 24) at a gate, at a question or blocked, each with how long, what it waits for, who can
  act and the command to run, and sends each through `runtime.yaml -> notify` as the event `reminder`
  (whatever `events` says; without a channel it only lists). With `roles.yaml`, a gate that needs several
  roles names the roles still missing and the people who hold them. It reads this checkout, the other
  worktrees and the requirement branches only the remote has (as of the last `git fetch`), changes nothing
  and keeps no record, so cron or a scheduled CI job can run it; exit 1 when something waited that long.
- `notify.command`: the text put in for `{message}` no longer holds the characters a shell acts on (quotes,
  `$`, backticks, `\`, `%`, `!`, `^`, `&`, `|`, `;`, `<`, `>`, brackets, line breaks), so a block reason or a
  title written by an agent or pushed on another person's branch cannot run a command there.
  `AIWS_NOTIFY_MESSAGE` still carries the full text.

## [0.18.0] - 2026-11-29

- Roles and teams (off until `aiws/config/roles.yaml` exists; without it anyone may run the human-only
  commands, as before). `roles.yaml` names the roles (owner, techlead, testlead, tester, developer, BrSE or any
  other), the commands each may run (`can`), the lower roles it inherits (`inherits`) and who has the final say
  (`final_say`); `members` lists the people of each role, and `gates.design.needs` / `gates.pr.needs` the roles
  that must approve each gate. A large project splits people into teams, one file each in
  `aiws/config/teams/<team>.yaml` with names you choose; `aiws new REQ-001 --team T` and `aiws assign REQ-001
  --team T` put a requirement in a team. `aiws check roles` validates the files. See section 3a of the README.
- `aiws join --email E` is a new member's first command: it sets the git email of the repository and records
  that you joined. Until then every command that changes something is refused, with that hint. `aiws whoami`
  shows your email, your roles (project-wide and per team) and what waits on you; `aiws board --mine` lists
  only those requirements, also the ones that exist only on the remote. `join` and `assign` are human-only.
- A gate can need several people: one vote per role in `needs`, counted per round, so a rejection starts a new
  round and old votes no longer count. `aiws approve ... --as ROLE` picks the role a vote counts for, and a
  holder of `final_say` settles a gate alone with `--final -m REASON`.
- With roles on and a remote, everything that waits for a person goes through it: `aiws run` pulls first and
  pushes at every stop that waits for a person (a gate, a question, a block); `approve`, `reject`, `answer` and
  `redesign` pull before they act and push after. The developer only runs `aiws run` again to go on.
- `aiws check approvals --req R` on CI reads the roles from the branch the pull request goes into (`--base`,
  else `GITHUB_BASE_REF` or `CI_MERGE_REQUEST_TARGET_BRANCH_NAME`), never from the pull request's own
  `state.yaml`; it fails when that branch cannot be read. It checks that each vote's commit author is the
  person in the vote, that the person held the role or the final say for the requirement's team, that votes
  are only added (never edited or removed), that a team change was made by someone allowed to assign, and that
  a gate the requirement passed has every vote it needs. `.github/workflows/aiws-gates.yml` of this repository
  now runs `aiws check roles` and passes `--base origin/$BASE_REF`: a project that copied it earlier copies it
  again. Workspaces made before this release get `roles.example.yaml` and `teams/team-1.example.yaml` with
  `aiws upgrade`.

## [0.17.0] - 2026-11-24

- `aiws drift [REQ...]`: for each finished requirement (all of them when none is named), one read-only agent
  run compares the claims in its design, test spec and API contract with today's code and writes
  `aiws/work/<REQ>/drift/<date>.md`: each claim the code no longer matches, with file:line evidence, and a
  summary line. Exit 0 when nothing drifted, 1 when something did, 2 when a requirement could not be checked,
  75 at an AI usage limit. `--dry-run` prints the prompt. The run cannot write: Claude gets only Read, Grep and
  Glob, Codex runs in its read-only sandbox, the guard hook denies writes, and any change is reverted and fails
  the run. Workspaces made before this release get the drift agent and contract with `aiws upgrade`.

## [0.16.0] - 2026-11-23

- Codex can run a phase with a shell (implementation) behind the aiws guard: with `codex.guard_hook: true` in
  `runtime.yaml`, `aiws sync codex` adds a PreToolUse entry to `.codex/hooks.json` (the entries of others stay)
  that runs `aiws guard --from codex` on every shell command and every `apply_patch`, checking each file a patch
  adds, updates, deletes or moves to. `aiws run` starts Codex with `--dangerously-bypass-hook-trust`, since aiws
  wrote that hook, and fails a run that used tools while the hook never ran. Off by default: without it a phase
  with a shell is refused on Codex, as before. Tried against a live Codex run (codex-cli 0.164.0 on
  Windows): the hook sees shell commands and `apply_patch` with absolute paths, and a run whose hooks Codex did not
  trust is failed. `aiws sync codex` now says the hook is on instead of "Codex has no guard hook".
- The OpenCode plugin checks `apply_patch` the same way, reads `list`, `glob` and `grep` as reads, and takes a
  tool it does not know that names a file as a write.

## [0.15.1] - 2026-11-17

- Antigravity 1.4 renamed its file tools (`read_file`, `write_file`, `edit_file`, the file in `Path`), so the
  guard hook that `aiws sync antigravity` wrote no longer saw any file read or write: an agent could read
  `.env` and write outside its phase. The hook now gets every tool call, the guard reads the new names and the
  old ones, and a tool it does not know that names a file is taken as a write. Run `aiws sync antigravity`
  again to rewrite `.agents/hooks.json`. Checked with `agy` 1.4.6.

## [0.15.0] - 2026-11-17

- With `pull_request` in `runtime.yaml`, the knowledge update gets its pull request too: once the
  requirement is `done`, aiws pushes `aiws/REQ-001-knowledge` and runs the same command for it (title
  `docs(REQ-001): knowledge base after the requirement`), records `knowledge_pr_url` and says to merge it
  before the next requirement. A failure leaves the requirement done, with the old "push it and merge it" reason.
- `aiws --help` lists `aiws detect --write` under Human-only (it refuses inside an AI session). `aiws sync
  claude` says when the guard hook it writes will call an `aiws` of another version from PATH, or none, as
  `aiws run` already did before starting the agents.
- `aiws new` says at once when a prerequisite (`aiws/knowledge/system-map.md`, built by `aiws discover`) is
  missing, instead of the first run stopping at analysis. A run blocked on missing prerequisites goes on by
  itself once the files exist, with an `unblocked` line in the history; it no longer needs `aiws resume`.
- With `review_gate: reviewproof`, `aiws sync` adds the aiws run records (`aiws/work/*/evidence/**`,
  `aiws/work/_discover/**`) to the `skip` list of `.reviewproof.json`, keeping reviewproof's defaults and
  every key already there, so a review round does not count prompts and run logs as unread files.
- `aiws approve REQ-001 pr` in a worktree whose base branch is checked out elsewhere (the main clone of a
  worktree slot): git refused to update the local base and the merge check failed against the old one, without
  saying why. It now says so, checks the merge against `origin/<base>` and starts the knowledge branch from it.
- `review_gate: reviewproof` in `workflow.yaml` (off by default): `aiws approve REQ-001 pr` asks for a
  reviewproof round of the pull request whose last round reviewed the head of the requirement branch and
  ended with verdict pass; otherwise it refuses and records nothing. The round goes into the history.
- `aiws new` no longer takes a local branch that tracks no remote (the task branch of a worktree slot, for
  example lane's) as the base of the pull request: it uses `base_branch` of `workflow.yaml` and says so.
  `aiws new REQ-001 --base BRANCH` names the base. A workspace without a remote keeps the current branch.
- Token-efficient rules for the agents, on by default: every run prompt and every agent file `aiws sync`
  writes (`CLAUDE.md`, `.claude/agents`, `.codex`, `.opencode`, `.agents`) carry five short rules adapted
  from token-efficient-work (locate before reading, no re-read after a successful edit, checks in proportion
  to risk, reuse facts, short reports). `token_efficient: false` in `runtime.yaml` leaves them out.
- `commands.api_contract_run` (optional, review phase): run the requirement's `api-contract.yaml` against the
  running backend, for example with openapi-postman-test-generator (example in `policies.yaml`). A failed
  request, status or schema is a critical finding; the reports are committed under `evidence/api-run/`.
- `aiws new REQ-001 --from-doc spec.docx` (human-only): write the requirement from a Word, PDF, Excel,
  PowerPoint, HTML, text or CSV document read with document-reader (installed separately), commit it and
  start the requirement. `aiws revise REQ-001 --from-doc spec-v2.docx -m "why"` writes the edited document
  into the same requirement file and revises it. `runtime.yaml -> document_reader` points at the reader.

## [0.14.0] - 2026-11-16

- `aiws revise REQ-001 -m REASON` (human-only): change the text of a requirement whose design was approved,
  or that is finished. Edit `requirements/REQ-001-*.md`, then run it: the revision is recorded (who, when,
  why, the commit holding the earlier text), the earlier design approval no longer counts
  (`approvals/design-NN.yaml` with decision `revised`), analysis and design run again with the diff of the
  text, and the design gate applies again. It lists what was derived from the earlier text for a re-check
  (documents, done tasks, pull request), as a whole. A finished requirement is reopened on a new branch
  `aiws/REQ-001-r2`; a requirement whose design was never approved is refused. A workspace with its own
  copy of `.github/workflows/aiws-gates.yml` takes the new "Resolve requirement id" step, so the gates find
  the requirement of an `aiws/REQ-001-r2` pull request.

## [0.13.0] - 2026-11-08

- `aiws board` also lists the requirements of the other git worktrees of the repository (one per
  requirement branch, say), read from their `aiws/work/` and never written. A requirement found in several
  checkouts is shown once, from the copy updated last or the one a run is working in, with its worktree
  folder and branch. Its report is linked when that worktree has one; `--serve` renders it on request.
  A worktree missing on disk or unreadable is skipped with a note. `--this-checkout` shows this checkout
  only.
- The board shows a requirement as running from the start of its first AI run, not as not started until
  that run has left its evidence: `aiws run` keeps a marker in the git common directory while it works,
  with its process id and computer, and removes it when it returns. A marker whose process is gone (a
  crash, a killed terminal) is ignored, so a dead run does not show as running.

## [0.12.0] - 2026-11-08

One page over every requirement, for the people who follow the work without a terminal.

- `aiws board` writes `aiws/work/board.html` (or `--out FILE`): every requirement of `aiws/work/`, those
  waiting on a person first, with what each waits for and the command to run (`aiws gate REQ-001`), then the
  stopped ones with their reason, the paused, running, not started, done and abandoned ones. Each row has the
  phase, a small pipeline strip, the tasks done, the pull request, AI runs, time, cost and last activity, and
  links to the requirement's report, which it writes fresh beside it; totals per state and the total cost sit
  at the top. One self-contained file: inline styles, no scripts, light and dark, every string escaped.
- `aiws board --serve [--port N]` serves the same page on `http://127.0.0.1:4319`, rendered again on every
  request and reloading every 10 seconds, with each report at `/REQ-001/report.html`. It listens on
  127.0.0.1 only, answers only to 127.0.0.1 and localhost, serves nothing else and never reads a file named
  by the URL; a busy port is reported with another to try.
- The board is read-only on purpose: no approve or reject on the page, nothing changed; decisions stay in the
  terminal, where an AI session cannot take them and no sign-in is needed. Like `aiws status` and `aiws
  report`, an AI session may run it. Both generated files stay out of commits, like the report.

## [0.11.0] - 2026-10-29

A requirement can start from a GitHub issue.

- `aiws new REQ-001 --from-issue 12` writes `requirements/REQ-001-<title>.md` from a GitHub issue, then
  starts the requirement. The title becomes the heading, followed by a link back to the issue, its labels
  and its body; the file is committed on the current branch and `state.yaml` records the issue URL.
  `owner/repo#12` or the issue's URL reads an issue of another repository. It reads the issue with the GitHub
  CLI (`runtime.yaml -> pull_request.gh`) and posts nothing back. Without gh, without a sign-in, or when the
  issue does not exist, it says so and creates nothing. Human-only: since only a person writes
  `requirements/`, it refuses inside an AI session, before reading the issue; plain `aiws new` does not.

## [0.10.0] - 2026-10-28

A human can drop a requirement that will not be finished.

- `aiws abandon REQ-001 -m REASON` drops a requirement that will not be finished (stuck, or no longer
  wanted). Human-only, like `approve`. The decision and its reason go into the history and are committed on
  the requirement branch, the source lock it holds is released so the next requirement can write, and its
  branch and `aiws/work/REQ-001` are kept. Its status becomes `abandoned`; `run`, `resume`, `approve` and the
  other gate commands then refuse it, and the guard hook lets no AI write for it.

## [0.9.0] - 2026-10-21

The review checks the API contract against the backend code with openapi-drift, the pull request review
comments go back to the planner from the PR gate, and small follow-ups of the real runs.

### Added

- An optional `commands.api_contract_be` in `policies.yaml` runs in the review phase after the contract lint
  and the OpenAPI comparison. When it prints the JSON report of openapi-drift, each contract operation that no
  backend route serves becomes a critical finding; routes the contract does not list are ignored. `aiws detect`
  proposes it for NestJS, Express, Fastify and Spring backends (`npx --yes openapi-drift@0 ...`, nothing is
  installed), and `aiws check api-contract` runs it too. Any other command still fails on its exit code.
- `aiws reject REQ pr --from-pr` sends the review comments of the draft pull request (and of the submodule
  ones) to the planner as feedback: review bodies, the conversation, and unresolved inline threads as
  `file:line` with their replies, bots left out. `--from-pr=<url>` names a pull request opened by hand.
  It reads them through the GitHub CLI (`runtime.yaml -> pull_request.gh`); `pull_request.feedback_command`
  replaces gh for another host. Nothing to read: it says why and records nothing.
- The PR gate menu (`aiws gate`) offers the review comments as a third option once a pull request is
  recorded, and says why when there is nothing to send.
- The handbook (en, vi) has a section on code in git submodules: adding one, the project's hooks in each
  clone, `git_language`, the merge order at the PR gate, and what is not supported.
- `aiws stats` shows the cost of `aiws discover` on a line of its own, apart from the requirements.

### Changed

- At `done`, the run says to push the knowledge branch and merge it into the base, so the next
  requirement starts from it.
- An agent's prompt lists only its own outputs in the write scope: the architect is no longer shown the
  test designer's `03-test-spec.md` (what is enforced is still the phase's scope).
- Before a run, aiws says so when the guard hook would run another aiws version from PATH.

## [0.8.0] - 2026-10-19

Git submodules in `source-fe/` and `source-be/`, and what real runs on four projects showed: an optional
lint step, commits that pass commitlint, the language of commits, and fixes at the hooks and the PR gate.

### Added

- `source-fe/` and `source-be/` may be git submodules. `aiws new` creates the requirement branch inside each one
  (its base: the branch it is on, else the `branch` of `.gitmodules`, else its origin's default branch); a task is committed in the submodule first, then the moved pointer in the workspace, with the same trailers. Scope
  checks and reverts work on the files inside the submodule. The draft pull request opens in the submodule
  repository first, and `aiws approve REQ pr` waits until it is merged too. `--worktree` and nested submodules are
  refused with a clear message.
- An optional `<side>_lint` command in `policies.yaml` (the lint/format checks of the project's CI) runs after
  every task like the build, the developer may run it, and `aiws check build` runs it too. `aiws detect`
  proposes one for npm `lint` / `format:check` scripts, ruff (`[tool.ruff]`) and cargo fmt. Found when a
  copied project's own lint-staged did not run and a formatting error reached the pull request.
- `workflow.yaml -> git_language` (vi or en, `language` by default): the language of task titles, which become
  commit subjects. An English repository gets English commits while the documents stay in Vietnamese.

### Changed

- A note given with the design approval (`aiws approve REQ design -m "..."`) now reaches the planner, the
  developer and the reviewer as feedback to follow; before, only the approval record kept it.
- The draft pull request title is a Conventional Commits subject, `feat(REQ-001): user nickname`
  (`fix(...)` when every task is a fix), instead of `REQ-001: User nickname`, so a squash merge passes commitlint.

- A task commit is titled `feat(REQ-001): be - add the nickname (T1)`: the task id goes last, a capitalised
  first word starts lower case, no full stop, at most 100 characters. `feat(REQ-001): T1 ...` was refused by
  the common commitlint preset (`@commitlint/config-conventional`) of the projects that use one.

### Fixed

- `aiws detect` recognises the `.slnx` solution format of .NET 9, and prefers it when a folder also
  has an old `.sln`.
- An analysis that writes "no `[blocking]` question" no longer stops at a blocking question that is
  not there: the marker inside inline code is a mention, not a question.
- A submodule in `source-fe/` or `source-be/` no longer stops `aiws run` at the first task.
- A git hook that refuses a task commit (lint-staged, commitlint...) no longer stops `aiws run` with the
  requirement stuck in `running`: the attempt fails, the developer gets the hook's output on the next one,
  and the task is blocked after the last attempt, like a failing test.
- `aiws report` no longer blocks `aiws approve REQ pr` and `aiws new` with "Working tree is not clean":
  the page in the work folder is ignored in this clone (`.git/info/exclude`) and never committed.
- `aiws approve REQ pr` sees a pull request merged on the host: it fast-forwards the local base branch
  from the remote first (a base with local commits of its own is left alone), as it already did for submodules.
- The pull request title can no longer run anything in the shell of the `pull_request` command: quotes,
  backticks, `$`, `%`, `!` and backslashes of the requirement title are left out.
- A failed push at the PR gate reports what the hooks printed (lefthook writes to stdout), not only git's
  last line. When a hook of a submodule turned its repository bare (`core.bare = true`, for example tests
  that run `git init` with the `GIT_DIR` git gives hooks), aiws sets it back and says so.
- The pull request of a submodule has its own description: its commits and the workspace pull request it
  belongs to, without the workspace's commits and paths.
- The Python build that `aiws detect` proposes no longer compiles virtual environments (`.venv`, `.tox`,
  `site-packages`) inside the folder.
- The unit-testing skill and AGENTS.md list `test_tc_3` and a unittest row, and say new tests carry TC ids
  even when the project's existing tests have none.
- `aiws detect --write` names the commands it kept instead of always saying it kept some.
- `aiws detect` no longer counts dotfiles (`.git`, `.gitignore`, `.editorconfig`) among a folder's languages.

## [0.7.1] - 2026-10-19

Fixes found by real runs of 0.7.0, and its measured cost in the documentation.

### Changed

- The handbook, the operations guide and `aiws estimate` give the cost of REQ-004 rerun with 0.7.0:
  4.31 USD and 13 minutes up to the pull request gate, against 23.78 USD before.

### Fixed

- When a draft pull request was opened, the PR gate still said to open one; it now names the
  pull request. The gate menu counts the open review findings by severity.
- The turns in `aiws stats` and `aiws status` count only the runs that report tokens, so they match
  the token columns beside them; runs recorded before 0.7.0 have no token counts.

## [0.7.0] - 2026-10-18

An AI review of the design before you read it, a menu to decide at a gate, and runs that
carry about 20k fewer tokens per turn, with the tokens of each phase shown in `aiws stats`.

### Added

- `aiws gate REQ-001`, also opened by `aiws run` when it stops at a gate in a terminal: a summary of
  what waits and a menu to approve, reject, answer, open the report or decide later, picked with the
  arrow keys. Choosing is the confirmation. It refuses inside an AI session and without a terminal;
  `aiws run --no-menu` skips it.
- `claude.settings` in `runtime.yaml` passes extra Claude Code settings to every run, for example
  `bashOutputMaxChars: 8000` to keep long build and test logs short. Off by default.
- `claude.mcp` in `runtime.yaml` gives agents MCP servers, such as a code graph, in lean runs too:
  the servers, each allowed tool by its full name (others are denied) and optionally the phases.
  Off by default; on repositories of 90 to 300 files a code graph did not lower the cost.
- Lean Claude Code runs, on by default: each run loads only the tools of its phase, the project
  settings (with the guard hook) and no MCP server, instead of the plugins, skills, MCP servers and
  hooks of the user setup. The fixed part of each turn fell from about 30k to 9k tokens on a test
  machine. `claude.lean: false` in `runtime.yaml` restores the full setup.
- The evidence of a Claude Code run keeps its token counts (new input, cache write, cache read,
  output) and its model. `aiws stats` adds a table of tokens and turns per phase, and `aiws status`
  the total, so you can see where the cost of a requirement goes.
- `runs: 2` on the `unit_test` step of `workflow.yaml` runs every test suite twice. A suite that passes
  once and fails once fails the task as flaky, with both runs in the test evidence; the default stays
  one run.
- `pull_request` in `runtime.yaml`: at the PR gate the orchestrator pushes the branch and runs a
  command that opens a draft pull request (`gh pr create --draft` in the example), with a description
  listing the tasks and documents. The URL is kept in the state. Off unless set; a failed push or
  command is reported and the gate stays as it was.
- A design review phase between the design and the design gate: the `design-reviewer` agent checks
  the design, test specification and API contract against the requirement and the code and writes
  `02-design-review.md`. A `[critical]` finding sends the design back to the architect and test
  designer; after `max_rounds` (3) rounds with blocking findings left, the run stops at the design
  gate with them listed and a human decides. The `small` profile has no design review.
- A pipeline in `aiws report` (a row of boxes with a legend) and in `aiws status` (text): each phase
  done, running, waiting on you or stopped, with its runs, time, cost, review rounds, tasks done and
  who decided at a gate. The report also links the pull request when one was opened.

### Changed

- The default `runtime.yaml` runs the developer, test designer, planner and design reviewer on
  Sonnet, and the knowledge update too; the analyst, architect and reviewer stay on Opus. Existing
  workspaces keep their own `runtime.yaml`.

## [0.6.0] - 2026-10-13

A workspace follows the CLI to a new release with one command, and the
agents, skills and guard of a project reach Codex, OpenCode and Antigravity
as they reach Claude Code.

### Added

- `aiws sync codex`, `aiws sync opencode` and `aiws sync antigravity` generate
  what each of those tools reads of a project from `aiws/`, as `aiws sync
  claude` does for Claude Code: one agent per agent, the skills (in
  `.agents/skills/`, which all three read), and the guard. OpenCode gets a
  plugin and Antigravity a hook that ask `aiws guard`, so the write scope of a
  phase, protected paths and secrets hold there too; Codex has no hook, and
  its agents without a write tool run in the read-only sandbox. Only files
  the sync wrote are replaced or removed, and `.codex/config.toml` and
  `.agents/hooks.json` keep what was already in them. `aiws run` still drives
  `claude` and `codex`; the two others are for interactive sessions.
- `aiws guard --from antigravity` reads a tool call as Antigravity hands it
  to a hook and answers the way Antigravity expects.
- No agent working on a requirement may write the folders the tools are
  configured in (`.claude/`, `.codex/`, `.opencode/`, `.agents/`), whatever a
  workspace's `policies.yaml` lists; the kit's `policies.yaml` lists them too.
- `aiws upgrade [--dry-run] [--force]` brings the kit of a workspace (config,
  agents, skills, templates, docs, `AGENTS.md`) to that of the installed CLI.
  A file left as it was installed is replaced; a file the project changed is
  kept, and when the kit changed it too the kit's version is written beside it
  as `<file>.aiws-new`, to merge by hand. Files a release dropped are removed
  when untouched. Nothing is committed, and the working tree has to be clean.
  `aiws init` now records how each file was installed
  (`aiws/config/kit-manifest.json`); the CLI carries that record for 0.5.0,
  which wrote none, so a workspace made with 0.5.0 upgrades the same way.

### Changed

- The notice about a kit of another release now points to `aiws upgrade`.

## [0.5.0] - 2026-10-11

The CLI installs from npm, and a plan is checked against the workspace
before a developer follows it: every path in it has to be a place a commit
can reach.

### Added

- The CLI is on npm as `aiws-factory` (the command stays `aiws`; npm
  refuses the name `aiws` as too similar to existing packages):
  `npm install -g aiws-factory`, then `aiws init my-project`. `npm pack` bundles
  the kit (config, agents, skills, templates, docs, `AGENTS.md`) into the
  package, so `aiws init` from an installed package creates a whole
  workspace; `aiws init` records the release in `aiws/config/kit-version`
  and `aiws run` / `aiws status` say so when the CLI and the kit of a
  workspace are different releases. The `Publish to npm` workflow publishes
  on every `v*` tag through npm trusted publishing, with provenance; run by
  hand it is a dry run.
- `plan_valid` checks that every `allowed_files` entry names a place a
  commit can reach. It rejects a folder named without a glob and a path
  that git ignores, whose file would never be in the task commit. A file
  or folder that does not exist yet is still accepted.

### Changed

- The analyst and the developer write every blocking question in one pass,
  each with a recommended answer and what each choice leads to, and ask
  only when the answer changes the work. One round of questions costs one
  `aiws answer` and one more run.

### Fixed

- `plan_valid` accepted an `allowed_files` path that contains `..`: the
  scope matcher compares text, so `source-be/../aiws/config/x` passed as
  `source-be/**`. Such a path is now rejected.

## [0.4.0] - 2026-10-11

Eight features for the person who runs requirements, after the six demo runs:
what they cost, runs that need no watching, one page per requirement, a
cheaper profile, English documents, a review by another model, the API
contract checked against the backend, and a knowledge base that updates for
what changed.

### Added

- A handbook in `aiws/docs/`, `handbook.md` (English) and `handbook.vi.md`
  (Vietnamese): one requirement from writing it to the merged pull request,
  what to read at each human gate, what to do for each kind of stop, and the
  cost, time and model setup of six real requirements on the demo workspace.
  `aiws init` copies it into a new project with the rest of `aiws/docs/`.
- `aiws stats` lists every requirement of `aiws/work/` with its AI runs, time
  and cost, the totals, and the cost of each phase across requirements (total
  and median per requirement); `aiws estimate` gives the median and range of
  cost and time of the finished requirements, per phase too, as an order of
  magnitude for the next one. Neither needs a running requirement.
- `aiws run --wait[=MINUTES]` starts the run again by itself after a pause by
  the AI usage limit, every MINUTES (default `runtime.yaml -> wait.minutes`,
  15), for at most `wait.max_hours` (12); `aiws stop` ends the wait too.
- `runtime.yaml -> notify` tells a person why a run stopped: a shell `command`
  (`{message}`, `{req}`, `{event}` filled in, `AIWS_NOTIFY_*` in its
  environment) and/or a `webhook` that receives JSON (`${VAR}` is read from
  the environment, so no address sits in git). Events: `gate`, `blocked`,
  `budget` (80% of the budget reached at a gate), `paused`. A notification
  that fails only warns.
- `aiws report REQ-001 [--out FILE]` writes one HTML page of a requirement:
  status and why it stopped, cost per phase, the trace matrix, the tasks,
  the approvals, every AI run with its outcome and cost, the test runs, the
  history and the documents, with everything agents wrote shown as text.
  Default place: `aiws/work/REQ-001/report.html`.
- `aiws discover --since[=REV]` updates `aiws/knowledge/` for the source files
  changed since REV (default: the last commit that touched the knowledge base)
  instead of reading the whole codebase again, and makes no AI run at all when
  nothing changed there.
- A `codex` adapter: `runtime.yaml -> phases.review.adapter: codex` has the
  review made by the Codex CLI (`codex exec`, headless), so the code is
  reviewed by another model than the one that wrote it. It serves any phase
  whose contract has no shell; the sandbox (`read-only` or `workspace-write`
  by the contract) and diff-scope keep the scope, and a Codex run reports
  tokens, not USD. `codex.models`, `agent_models`, `phase_models` and
  `extra_args` work like their Claude counterparts. Not yet tried against
  the real CLI; the tests use a stand-in.
- API contract checks, without any dependency. A lint of
  `aiws/work/REQ/api-contract.yaml` (3.x version, operations, responses,
  declared path parameters, `$ref`s that resolve) runs when the architect
  writes it, so a malformed contract is sent back before the design gate. The
  review phase runs the builtin check `api_contract`: every path and method
  of the contract must be exposed by the OpenAPI 3 document the backend keeps
  in its source (prefix and parameter names aside); a missing one is a
  critical finding, so the planner adds a fix task. A backend without such a
  document is noted, not failed (`policies.yaml -> api_contract.require_spec`
  demands one; `api_contract.spec` pins it). `aiws check api-contract --req R`
  runs the same check from CI or by hand.
- `workflow.yaml -> language: vi|en` chooses the language of the documents
  the agents write. With `en`, the templates of `aiws/templates/en/` and the
  English headings of the contracts (`required_headings_en`) are used, every
  prompt says which language to write in, `aiws answer` writes `## Answer`,
  and the agent files `aiws sync claude` generates carry English notes. The
  prompts and skills of the kit stay Vietnamese. Default: `vi`, unchanged.
- A workflow profile per requirement: `aiws new REQ-001 --profile small` runs
  it on `aiws/config/workflow.small.yaml`, whose keys sit on top of
  `workflow.yaml`. The `small` profile has one design step: the architect
  writes the design, the API contract and the test specification in one run
  (`contracts/design-small.yaml`), which saves one run of the most expensive
  model on a requirement with a few acceptance criteria; gates, enforcement
  and the other phases are unchanged. The profile is recorded in `state.yaml`
  and shown by `aiws status`. Contracts may carry `notes:` that the prompt
  lists under "Notes for this phase".

### Changed

- The operations guide gives the cost range of the six demo requirements
  instead of one early run, and the current number of tests.

## [0.3.0] - 2026-10-07

Cost control and unattended runs, driven by the second real requirement run
on the demo workspace.

### Added

- `claude.phase_models` in `runtime.yaml` chooses the model of one phase for
  `aiws run`, ahead of `agent_models` and the `model_hint` mapping. An agent
  can then run on a cheaper model in one phase only, for example
  `knowledge_update: sonnet` while `aiws discover` keeps the model of the
  discovery agent.
- `aiws resume REQ --budget USD` also raises the budget ahead of time, while
  the requirement waits at a human gate before the pull request, so a run no
  longer has to stop in the middle of the implementation. From 80% of the
  budget, `aiws run` says so when it stops at a gate, and `aiws status` shows
  the percentage used.

### Changed

- A review that follows an earlier review of the same approved design (after
  fix tasks, or after changes requested on the pull request) is a follow-up:
  the reviewer is given the files and commits changed since the earlier
  review, checks that its critical findings are fixed, and reads in full only
  what changed. A first review, and a review after the design was approved
  again, still read everything.

### Fixed

- Reaching the AI usage limit (for example the session limit of a Claude
  subscription) no longer burns the retries of a step and blocks the
  requirement. The run pauses: no attempt is counted, the state stays
  `running`, `aiws run` and `aiws discover` exit with code 75, and
  `aiws status` shows the message of the AI with the reset time. The next
  `aiws run` starts the same step again and tells the agent about partial
  output; no human gate command is needed.
- The developer agent could not run the build and the tests itself when it
  spelled the command differently from `policies.yaml` (for example
  `./mvnw.cmd` in Git Bash on Windows), because only the configured prefixes
  are allowed. Its prompt now lists the exact commands it may run, in the form
  its shell accepts and only for the sides its task touches, and the
  forward-slash form of a Windows command is allowed too.

## [0.2.0] - 2026-10-04

Hardening release driven by the first real requirement run on the demo
workspace (a Java backend, a JavaScript frontend and a PHP legacy system).

### Added

- `aiws status` shows the AI runs of a requirement: how many, their total time
  and the cumulative cost (list-price equivalent) per phase.
- `aiws check build` runs every configured `<side>_build` and `<side>_test`
  command. The AIWS gates workflow runs it on `aiws/REQ-*` pull requests and
  sets up Java only when a Maven or Gradle project exists.
- `aiws stop REQ` asks a running `aiws run` to stop after its current step,
  through a marker file, so it works the same on Windows, macOS and Linux.
  Agents inside a phase cannot run it.
- Interrupted runs are resumable: a task is saved as running before its agent
  starts, and the next `aiws run` continues it and tells the developer that
  the task's files may contain partial work.
- Cost budget per requirement: `limits.max_cost_usd_per_req` in `policies.yaml`
  blocks a requirement before its next step once its AI runs reach the budget.
  Only a human continues, with `aiws resume REQ [--budget USD]`; `aiws status`
  shows the budget. Off by default; runs that report no cost never count.
- `claude.agent_models` in `runtime.yaml` chooses the model of one agent, for
  example `developer: sonnet`, overriding the `model_hint` mapping.
- `aiws discover --branch[=NAME]` commits the knowledge base on a new branch
  (default `aiws/discover-YYYYMMDD`) to be merged through a pull request, for
  workspaces whose base branch is protected. Without the flag nothing changes.

### Fixed

- The guard no longer blocks Bash commands that only mention a denied command
  in literal text, such as a search pattern, a commit message or a
  here-document for `git commit`. Anything that could run that text (shells,
  `eval`, interpreters, `$(...)`, variables, aliases, unbalanced quotes) and
  every PowerShell command is still matched as a whole. Assignments (`X=...`)
  and git aliases (`!...`) are now recognised as command starts.
- Agents never start without a working guard hook. `aiws run` and
  `aiws discover` refuse to start when `.claude/settings.json` is missing, when
  the workspace's own CLI has no `node_modules` (a new git worktree), or when
  `aiws` is not on PATH. A crashing hook exits 1, which does not block, so
  agents used to run with diff-scope as their only check.
- `aiws new --worktree` installs the CLI dependencies of the new worktree.
- `aiws sync claude` writes `aiws guard` as the hook command in projects that do
  not carry the CLI (created with `aiws init`); before, the hook pointed to a
  file that does not exist there.
- `aiws approve REQ pr` accepts squash and rebase merges: besides the ancestor
  check it passes when every file the requirement changed has the same content
  on the base. It no longer checks out the base branch, so it works when the
  base is checked out in another worktree. `aiws trace` falls back to the
  `Task:` trailer when a recorded commit id is not on the base.
- `aiws detect` proposes Maven test commands without `-q` (`-B -ntp` instead),
  so the test evidence keeps the "Tests run: N" summary. Existing policies keep
  their commands until `aiws detect --write --force`.
- `aiws detect` now proposes `.\mvnw.cmd` on Windows. A bare `mvnw.cmd` is not
  found by cmd.exe when `NoDefaultCurrentDirectoryInExePath` is set, which
  Claude Code does.
- Headless Bash permissions include the prefixes of both the `windows` and the
  `posix` form of each command, because Claude Code's Bash tool on Windows is
  Git Bash.
- `aiws detect --write` no longer reformats `policies.yaml`. It rewrites only
  the `source_paths`, `sides` and `commands` blocks that actually change,
  writes them in block style, merges with existing values instead of replacing
  them, and does nothing when the file is already up to date. Comments and
  alignment elsewhere stay byte-for-byte.

### Changed

- The `requirement-analysis` and `unit-testing` skills, and the analyst and
  test-designer agents, now guide granularity: one acceptance criterion per
  behaviour with its data variants listed inside it, and one parameterised test
  case per behaviour. The demo requirement produced 22 criteria and 43 test
  cases; the effect of the new guidance has not been measured yet.
- A Claude Code session outside any requirement phase may now drive
  `aiws new` and `aiws run`, so an assistant can coordinate the workflow. Inside
  a phase they stay blocked, so an agent cannot start a nested run. The gate
  commands `approve`, `reject`, `answer`, `redesign`, `resume` and `unlock`
  remain human-only everywhere, enforced by the guard hook and by static deny
  rules.
- An interactive session on an `aiws/REQ-*` branch may also run `aiws new`,
  `aiws run` and `aiws stop`, and may write outside the workspace. Agents
  started by the orchestrator (`AIWS_PHASE` set) keep every restriction; write
  scopes, the git denylist and the gate commands are unchanged for both.
- CI runs as a staged pipeline: change detection → lint and format → Linux tests
  (Node 22) → Windows, macOS and Node 24 tests → a single `4. CI result` status.
  Each stage runs only if the previous one passed; lint runs once instead of in
  every job.
- Docs-only changes skip the lint and test stages while `4. CI result` still
  reports success, so it can be a required check.
- The AIWS gates check moved to its own workflow; Dependabot updates are grouped
  into one pull request per ecosystem.
- Branch protection on `main` requires `4. CI result` and `AIWS gates` and blocks
  force pushes and branch deletion.

## [0.1.0] - 2026-09-26

### Added

- AIWS workspace layout from spec V1: `requirements/`, `source-fe/`, `source-be/`,
  `source-legacy/` (read-only) and `aiws/` (config, agents, skills, templates,
  knowledge, work, adapters).
- `aiws` orchestrator CLI (Node.js ≥ 22): `init`, `detect`, `sync claude`, `discover`,
  `new`, `run`, `status`, `prompt`, `approve`, `reject`, `answer`, `redesign`,
  `resume`, `unlock`, `trace`, `check diff-scope | commit-trailer | approvals`,
  `guard`, `--version`.
- Deterministic state machine: analysis → design + test spec → design approval →
  planning → per-task implementation with unit tests → review → PR approval →
  knowledge update.
- Four enforcement layers: orchestrator gates with hashed approvals, per-run tool
  permissions, `PreToolUse` guard hook (Edit/Write/Read/Bash/PowerShell) and
  diff-scope with automatic revert.
- Claude Code adapter (headless `claude -p`) and a scripted adapter for token-free
  tests and demos.
- Language-agnostic stack detection (Java, Kotlin, .NET, Node.js, Python, Go, PHP,
  Ruby, Rust, Dart/Flutter) and any number of sides.
- Traceability AC → TC → task → commit with Conventional Commits and git trailers
  (`REQ-ID`, `Task`, `Tests`, `AIWS-Run`).
- Eight agent roles and eight skills, including `coding-standards` (ISO/IEC/IEEE
  29119-3 test specifications, Gherkin acceptance criteria, language style guides,
  OpenAPI 3, RFC 9457, OWASP).
- Landing page on GitHub Pages, MIT license, contribution guidelines, code of conduct,
  security policy, CI on Windows, Linux and macOS, Dependabot, issue and PR templates.

[Unreleased]: https://github.com/vannt-dev/aiws-factory/compare/v0.19.0...HEAD
[0.19.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.15.1...v0.16.0
[0.15.1]: https://github.com/vannt-dev/aiws-factory/compare/v0.15.0...v0.15.1
[0.15.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/vannt-dev/aiws-factory/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/vannt-dev/aiws-factory/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/vannt-dev/aiws-factory/releases/tag/v0.1.0
