# AIWS — AI Software Factory (V1, Claude Code first)

**Language:** English · [Tiếng Việt](README.vi.md)

AIWS turns a requirement into tested code through controlled phases with human gates:

```
discover (once) ─► analysis ─► design + test spec ─► design review ─► [HUMAN approves design] ─► planning
   ─► implementation (per task: developer → build → unit test → commit) ─► review ─► [HUMAN merges PR] ─► knowledge update ─► done
```

- **Core** (`aiws/config`, `agents`, `skills`, `templates`) defines *what* to do. It is Markdown/YAML and neutral to any AI tool.
- **Orchestrator** (the `aiws` CLI in `aiws/adapters/cli`) decides *when* something may run: it owns `state.yaml`, runs phases, validates contracts, enforces diff-scope and commits.
- **Adapter** decides *which AI* does the work. V1 ships `claude` (headless Claude Code) and `scripted`, a deterministic adapter for tests and demos that costs no tokens.

New to AIWS? The [handbook](docs/handbook.md) walks through one requirement, from writing it to the merged pull request; this guide is the reference. Original specification: [docs/spec-v1.md](docs/spec-v1.md). Rules for AI agents: [../AGENTS.md](../AGENTS.md).

---

## 1. Installation

Requirements: Node.js ≥ 22, Git, and Claude Code (`claude`) signed in.

From npm, for a new workspace: the package `aiws-factory` carries the `aiws` command and the kit of its release.

```bash
npm install -g aiws-factory
aiws init my-project          # config, agents, skills, templates, docs and AGENTS.md of this release
cd my-project && git init
```

From a clone of this repository (the repository itself is a workspace):

```bash
cd aiws/adapters/cli
npm install          # required: the guard hook runs from this folder
npm link             # optional: puts `aiws` on your PATH
```

Without `npm link`, run `node aiws/adapters/cli/bin/aiws.js <command>` from the workspace root. A workspace made by `aiws init` has no CLI of its own: the guard hook calls the `aiws` on PATH.

**Updating to a new release.** Install the new CLI (`npm install -g aiws-factory`), then run `aiws upgrade` in the workspace, with `--dry-run` first to see what it would do. It brings the kit (`aiws/config`, agents, skills, templates, docs and `AGENTS.md`) to the one the CLI ships: files you left alone are replaced, files you changed are kept, with the kit's version beside them as `<file>.aiws-new` when the release changed them too (`--force` takes the kit's version instead). Nothing is committed: review it with `git diff`, commit, then run `aiws sync claude`. The [handbook](docs/handbook.md) has the details.

## 2. Getting started with a real project

1. **Bring the code in** (any language, see section 2a).
   - `source-fe/`, `source-be/`: the new target repositories, as plain folders of the workspace repository or as git
     submodules (remove the placeholder first: `git rm -q source-be/.gitkeep && git submodule add <url> source-be`).
     With a submodule, `aiws new` also creates the branch `aiws/REQ-xxx` inside it; each task is committed in the
     submodule first, then the moved submodule pointer in the workspace, with the same trailers. With
     `pull_request` set, the draft pull request opens in the submodule repository first: merge that one first, with a
     merge commit (not squash), then the workspace one; `aiws approve REQ pr` checks both. Not supported: `--worktree`
     and a submodule that has submodules of its own (`aiws new` refuses both), and a submodule added after `aiws new`.
     `source-legacy/` may be a submodule too.
     You can add more sides, for example `source-mobile/` or `source-worker/`.
   - `source-legacy/`: the old system, read-only.
2. **Declare build/test commands**: run `aiws detect` to see the proposal, then `aiws detect --write` to merge it into `aiws/config/policies.yaml` (`sides`, `source_paths`, `commands`). Review the result. Commands run from the workspace root and may differ per OS: `{windows: ..., posix: ...}`.
3. **Pin down conventions**: open Claude Code at the root, on `main`, and ask: *"Read source-fe/ and fill aiws/skills/fe-conventions/SKILL.md with the REAL conventions in use, each with an example file; mark anything uncertain with [CẦN XÁC NHẬN]"*. Do the same for `be-conventions`, then review and correct them.
4. **Generate the Claude configuration**: `aiws sync claude` writes `CLAUDE.md`, `.claude/agents`, `.claude/skills` and `.claude/settings.json` (deny rules and the guard hook). Re-run it whenever `aiws/` changes.

   **Other tools.** The same agents and skills can be generated for three more tools, for interactive work beside Claude Code or instead of it. Each reads `AGENTS.md` by itself.

   | Command | Writes | Guard |
   | --- | --- | --- |
   | `aiws sync codex` | `.codex/agents/<id>.toml`, a marked block in `.codex/config.toml` (the rest of that file is left alone), skills in `.agents/skills/` | off by default: its sandbox (read-only for an agent without a write tool) and `aiws check diff-scope` check a run. With `codex.guard_hook: true` in `runtime.yaml`, a PreToolUse entry in `.codex/hooks.json` (others' entries stay) runs `aiws guard --from codex` on every shell command and every `apply_patch`, and a phase with a shell may run on Codex; a run that used tools while the hook never ran fails. Codex reads files through the shell only, so `read_deny` rests on the command check |
   | `aiws sync opencode` | `.opencode/agents/<id>.md` with `permission` from the agent's tools, skills in `.agents/skills/`, `.opencode/plugins/aiws-guard.js` | the plugin asks `aiws guard` before a file is read or written and before a command runs |
   | `aiws sync antigravity` | `.agents/agents/<id>/agent.md`, skills in `.agents/skills/`, its own entry in `.agents/hooks.json` (other entries are kept) | the hook runs `aiws guard --from antigravity` |

   The guard applies the same rules whatever tool calls it: the write scope of the phase, protected paths, secrets, and the commands only a human runs. These folders are themselves protected: no agent working on a requirement may write `.claude/`, `.codex/`, `.opencode/` or `.agents/`. Only files the sync wrote are replaced or removed, so agents and hooks of your own in those folders stay. `aiws run` still drives `claude` or `codex` only; OpenCode and Antigravity are for interactive sessions.
5. **Discovery**: run `aiws discover`, then review and correct `aiws/knowledge/*` and commit. Later, after code changes, `aiws discover --since` updates the knowledge base for the source files changed since the last knowledge commit only (no AI run when nothing changed). The result is committed on the current branch. When that branch is protected, run `aiws discover --branch` instead: the knowledge base goes to a new `aiws/discover-YYYYMMDD` branch (or `--branch=NAME`), which you push and merge through a pull request before the first `aiws new`.
6. **Write a requirement** in `requirements/REQ-001-<name>.md` and commit it.

## 2a. Any language, international standards

AIWS does **not** depend on the language of the frontend, backend or legacy code. The orchestrator only needs three things:

1. **Build/test commands** for each side in `policies.yaml` that exit non-zero on failure. `aiws detect` recognises Java (Maven/Gradle), .NET, Node.js (npm/pnpm/yarn), Python, Go, PHP, Ruby, Rust and Dart/Flutter; declare anything else by hand.
2. **The folder of each side** (`sides`). Any number of sides is supported. The `{side}_build` check and the headless Bash permissions are derived from them (a .NET project may run `dotnet test`, a Go project `go`, and so on).
3. **Test case ids in tests**: the orchestrator recognises `TC-3`, `TC_3`, `tc3` and `test_tc_3` in display names, tags, traits, markers or comments, the way each framework attaches metadata.

Discovery receives the detected stacks (including a file-extension summary of legacy code such as `.cbl` or `.frm`) and describes every folder in terms of its own technology (skill `legacy-analysis`).

All AI output must follow **common international standards** and must **not break the existing structure** (skill `coding-standards`, loaded for the architect, test designer, developer and reviewer):

| Area | Standard |
| --- | --- |
| Acceptance criteria | Given/When/Then (Gherkin); requirement quality per ISO/IEC/IEEE 29148 |
| Test specification | ISO/IEC/IEEE 29119-3 (id, objective, priority, traceability, preconditions, test data, steps, expected result); ISTQB test design techniques |
| Unit tests | Arrange-Act-Assert; names follow the framework's convention; TC ids via standard metadata (`@DisplayName`/`@Tag`, `[Trait]`, `pytest.mark`, `t.Run`...) |
| Code | The project's own conventions first, then the language's official style guide (Google Java Style, .NET conventions, PEP 8, Effective Go, PSR-12, Effective Dart...) |
| API | OpenAPI 3.x, HTTP semantics per RFC 9110; RFC 9457 problem details when the project has no error format; ISO 8601 / RFC 3339 timestamps |
| Security | OWASP Top 10 / ASVS |
| Commits | Conventional Commits (`feat(REQ-001): be - … (T1)`, `fix(REQ-001): …`, `chore(REQ-001): …`) plus git trailers |
| Structure | No renaming, moving, deleting or reformatting of files, folders or public APIs outside the approved design; tests live where the ecosystem expects them. The reviewer reports violations as `major` or `critical`. |

## 3. Lifecycle of a requirement

```bash
aiws new REQ-001                 # creates aiws/work/REQ-001 and branch aiws/REQ-001 (--team T with roles, section 3a)
aiws run REQ-001                 # analysis → design → test spec → design review, stops at the design gate
#   read 02-design-review.md, 01-analysis.md, 02-design.md, 03-test-spec.md, api-contract.yaml
aiws approve REQ-001 design      # or: aiws reject REQ-001 design -m "change X because Y"
aiws run REQ-001                 # planning → every task → review, stops at the PR gate
git push -u origin aiws/REQ-001  # a HUMAN pushes, opens the PR, reviews and merges
aiws approve REQ-001 pr          # after the merge: switches to aiws/REQ-001-knowledge
aiws run REQ-001                 # updates aiws/knowledge → done; push that branch and open a small PR
aiws trace REQ-001               # AC → TC → task → commit → test matrix
```

**A requirement from a GitHub issue.** `aiws new REQ-001 --from-issue 12` first writes `requirements/REQ-001-<title>.md` from issue #12 of the repository of the workspace, then starts the requirement as above. The issue title becomes the heading, followed by a link back to the issue, its labels and its body; the file is committed on the current branch, like a requirement written by hand, and `state.yaml` records the issue URL. `owner/repo#12` or the issue's URL reads an issue of another repository. The issue is read with the GitHub CLI (`gh issue view`, signed in with `gh auth login`; `runtime.yaml -> pull_request.gh` names another path), and nothing is posted back to it. It is human-only: inside an AI session it refuses before reading the issue, because only a person writes `requirements/` (plain `aiws new` stays open to an assistant). Without gh, without a sign-in, or when the issue does not exist, `aiws new` says so and creates nothing. Read the file before `aiws run`: the analysis starts from it.

**A requirement from a Word, PDF or Excel document.** `aiws new REQ-001 --from-doc spec.docx` reads the document with [document-reader](https://github.com/vannt-dev/document-reader-skill-ai) and writes `requirements/REQ-001-<title>.md` from it, then starts the requirement as above: the first heading of the document becomes the title, followed by a line naming the file and its sha256, then the text as Markdown (Word with every tracked change accepted, tables as tables). Formats: `.docx`, `.pdf`, `.xlsx`, `.xlsm`, `.pptx`, `.html`, `.htm`, `.txt`, `.csv`, `.tsv`. The file is committed on the current branch and `state.yaml` records the document name and hash. When the document changes after the design was approved, `aiws revise REQ-001 --from-doc spec-v2.docx -m "why"` writes the new text into the same requirement file and revises it: the analysis is shown the diff of the text, as for a file edited by hand (document-reader's own `query_cache.py --changes` lists the same change by requirement ID, if you want it beside the diff). Both are human-only, like `--from-issue`. AIWS installs nothing: document-reader must be installed (its `setup-document-reader` script puts it in `~/.agents/skills/document-reader`, `~/.claude/skills/...` or `~/.gemini/skills/...`, where aiws looks; `runtime.yaml -> document_reader` points elsewhere), with Python 3 and, for PDF, Excel and PowerPoint, the packages its `setup-python-env` script installs. Without it, `aiws new` says where to get it and creates nothing. Read the file before `aiws run`: the analysis starts from it, and a scanned PDF needs the OCR setup of document-reader.

When the orchestrator stops, `aiws status REQ-001` tells you why and what to run next:

| Situation | State | What the human does |
| --- | --- | --- |
| Analysis has `[blocking]` questions | `analysis / waiting_human` | `aiws answer REQ-001 -m "..."`, then `aiws run` |
| Design is ready | `design_approval / waiting_human` | `aiws approve … design` or `aiws reject … design -m` |
| A gate that needs several people has part of its votes (section 3a) | same gate, `waiting for: testlead (ha@…)` | the people named approve too; nothing to run for the others |
| Developer wrote `questions.md` | `design_change_requested` | `aiws answer … -m` (keep the design) or `aiws redesign … -m` (back to design, needs a new approval) |
| A task failed 3 times | `implementation / blocked` | fix or revert by hand, `aiws resume REQ-001`, then `aiws run` |
| The requirement will not be finished (stuck, or no longer wanted) | any but `done` | `aiws abandon REQ-001 -m REASON`: recorded with the reason and committed, the source lock released; the branch and `aiws/work/REQ-001` are kept, and no command runs it again |
| The text of the requirement must change after the design was approved, or after it was finished | any after the design approval, or `done` | edit `requirements/REQ-001-*.md`, then `aiws revise REQ-001 -m REASON`: revision 2 is recorded (who, when, why, and the commit holding the earlier text), `approvals/design-NN.yaml` gets the decision `revised` so the earlier approval no longer counts, and the requirement goes back to `analysis` with the diff of the text as feedback; the new design needs `aiws approve … design` again. It lists what was derived from the earlier text for a re-check (documents, done tasks, pull request) as a whole: nothing links a line of the requirement to an acceptance criterion, so it cannot say which of them the change touches. Done tasks the new plan keeps stay done, marked `done before revision 2` in `aiws status`. A finished requirement is revised from its base branch and reopened on a new branch `aiws/REQ-001-r2` (not when it worked in submodules). A requirement whose design was never approved is refused: edit the file and commit it |
| Review found a `[critical]` issue | back to `planning` automatically | nothing: the planner adds fix tasks. The review after them is a follow-up: it checks the earlier findings and reads in full only what changed since |
| Design review found a `[critical]` issue | back to `design` automatically | nothing: the architect and test designer fix it and the reviewer checks again. After 3 rounds (`max_rounds`) with blocking findings left, the run stops at the design gate with them listed, and you decide |
| The design changed after approval | back to `design_approval` automatically | approve again |
| The AI usage limit is reached | same phase, still `running` | nothing to approve: `aiws run REQ-001` again once the limit resets, or `aiws run REQ-001 --wait` to have it retried every 15 minutes |
| `aiws discover` has not run yet (`aiws new` says so) | `analysis / blocked` | `aiws discover`, then `aiws run REQ-001`: the block lifts by itself once the knowledge exists, no `aiws resume` |

Human-only commands (`gate`, `approve`, `reject`, `answer`, `redesign`, `revise`, `resume`, `abandon`, `unlock`, `assign`, `join`) **refuse to run inside an AI session** and ask you to retype the requirement id (in `aiws gate`, picking an option is the confirmation). Pass `--yes` in CI scripts. `aiws detect --write` (and `aiws new --from-issue` / `--from-doc`) also refuse inside an AI session: they write configuration or requirements, which people own. Run them one at a time in a terminal: called from a script, the confirmation prompt is easy to miss.

**Deciding from a menu.** When `aiws run` stops at a gate in your terminal, it shows what waits and a menu: approve, reject (you type what must change), answer a question, open the report, or decide later. Pick with the arrow keys or the number and Enter; choosing is the confirmation, so you do not retype the requirement id. `aiws gate REQ-001` opens the same menu later, and `aiws run --no-menu` skips it. At the design gate the menu shows the cost so far, the open design-review findings and the "Decisions to approve" of the design; at the PR gate the tasks done, the open review findings and the pull request, and once a pull request is recorded it also offers to request changes with its review comments (`--from-pr`, below). The menu needs a terminal and refuses inside an AI session, like the commands.

**One page for everyone.** `aiws board` writes `aiws/work/board.html`, one page over every requirement of `aiws/work/` (or `--out FILE`), for the people who follow the work without a terminal (a manager, a tester): the requirements waiting on a person come first, each with what it waits for (the design, the pull request, an answer) and the command to run, `aiws gate REQ-001`; then the stopped ones with the reason and `aiws resume`, the paused, running, not started, done and abandoned ones. Each row has the current phase, a small pipeline strip, the tasks done, the pull request, the AI runs, time and cost so far and the last activity, and links to the requirement's report, which `aiws board` writes fresh beside it. Totals per state and the total cost sit at the top. The page is one self-contained file (inline styles, no scripts, nothing loaded from the network), so it can be sent or put on a shared drive; its report links work where the reports sit beside it, in `aiws/work/`. `aiws board --serve` serves the same page on `http://127.0.0.1:4319` (`--port N` for another port): rendered again on every request, reloading every 10 seconds, and reachable from this computer only (it listens on 127.0.0.1 and answers only to the names 127.0.0.1 and localhost). The board is **read-only on purpose**: it has no approve or reject button and changes nothing; decisions stay in the terminal, where an AI session cannot take them and no sign-in is needed. **Several requirements at once, in several worktrees.** When each requirement runs in its own git worktree (`aiws new REQ-002 --worktree ../shop-REQ-002`, or a worktree tool), the board of any of them lists them all: it reads `aiws/work/` of every worktree of the repository (`git worktree list`), read-only. A requirement found in several checkouts is shown once, from the copy updated last (or the one a run is working in), with the worktree folder and branch it lives in. Its report is linked when that worktree already has one (the board writes nothing there; `aiws report` run in that worktree makes it), and `--serve` renders it on request like the others. A worktree missing on disk or that cannot be read is skipped with a note on the page. `--this-checkout` shows this checkout only. **A run under way shows as running from its start**: `aiws run` keeps a small marker in the git common directory while it works (`aiws-running-REQ-001.yaml`, with its process id and computer), so the first AI run of a requirement, which leaves its evidence only when it ends, is not shown as not started; a marker whose process is gone (a crash, a killed terminal) is ignored, and the next `aiws run` replaces it. `aiws stats` still counts this checkout only. An AI session may run the board, like `aiws status` and `aiws report`.

**Reminders for a wait nobody acted on.** `aiws run` tells people once that it stopped (`notify` in `runtime.yaml`); after that a gate stays silent. `aiws remind` lists every requirement that has waited for a person longer than 24 hours (`--older-than HOURS` for another limit, `0` for all of them): at the design or PR gate, at a question, or blocked. Each line has how long it waited, what it waits for, who can act and the command to run; with `roles.yaml` on, a gate that needs several roles names the roles still missing and the people who hold them, and the other waits name everyone who may take the step. Each line is also sent through the `notify` command or webhook as the event `reminder`, whatever `events` says (`events` chooses among the stops of `aiws run`); `--dry-run` lists and sends nothing. It reads this checkout, the other worktrees (`--this-checkout`: not those) and the requirement branches that only the remote has, as of your last `git fetch`, so a job on the main branch sees the requirements other people run. The wait is counted from the last step of the orchestrator; a vote that does not complete a gate does not restart it. `aiws remind` changes nothing and keeps no record of what it sent, so run it as often as people should hear about it, for example once every working morning from cron or a scheduled CI job (`git fetch && aiws remind`). Exit code 1 when something waited that long, 0 otherwise.

**Merging the PR:** any merge method works. `aiws approve REQ-001 pr` accepts the merge when the requirement branch is an ancestor of the base (merge commit or fast-forward), or when every file the requirement changed has the same content on the base (squash or rebase). When the local base cannot be updated (it is checked out in another worktree, or has commits of its own), `aiws approve` says so and checks the merge against the remote copy (`origin/main`), and the knowledge branch starts from it. After a squash or rebase the commit ids recorded in `state.yaml` no longer exist on the base, so `aiws trace` finds the task commits by their `Task:` trailer. A merge commit keeps one commit per task and is the best choice for traceability. When the work is merged in a way this check cannot see, `aiws approve REQ-001 pr --no-merge-check` skips it (and the update of the local base, and the check of the submodules); the knowledge branch then starts from the local base as it is.

**Reviewed with reviewproof before the merge:** `review_gate: reviewproof` in `workflow.yaml` (off by default) makes `aiws approve REQ-001 pr` ask for a [reviewproof](https://github.com/vannt-dev/reviewproof) round of the pull request: the last round in its ledger (`REVIEWPROOF_HOME`, default `~/.reviewproof`, read only) must have reviewed the head of the requirement branch (local or on the remote) and ended with verdict `pass`. The aiws review phase reads code and documents; a reviewproof round also runs the gates (tests, CI checks) at that head and measures what was read. Without a ledger, at another head, without a verdict or with `not-yet`, the approval is refused and nothing is recorded; the round is noted in the history of the merge. It needs `pull_request` in `runtime.yaml`, so the URL of the pull request is known. With the gate set, `aiws sync` also adds the run records aiws commits (`aiws/work/*/evidence/**`, `aiws/work/_discover/**`) to the `skip` list of `.reviewproof.json`, so reviewproof does not count them as unread; other keys and entries of that file are kept. See [aiws with lane and reviewproof](docs/recipes/lane-reviewproof.md).

**Changes asked on the pull request:** review it on the host as usual, then `aiws reject REQ-001 pr --from-pr` sends your review comments to the planner instead of a typed message: the review bodies, the conversation, and the inline comments as `file:line` with their replies (resolved threads are left out, and so are bots). It reads the draft pull request recorded at the gate, and those of the submodules, through the GitHub CLI (`gh`, signed in); `--from-pr=<url>` names a pull request you opened yourself, and `-m` adds a note in front. When nothing can be read (no pull request, `gh` missing or signed out, no comments yet) it says so and records nothing. A pending review is visible to its author only: submit it first. For another host, `runtime.yaml → pull_request.feedback_command` is a command that prints the comments (`{url}`, `{number}`, `{req}`, `{branch}` filled in).

**Pausing a run:** `aiws stop REQ-001`, from any terminal or worktree, asks the running `aiws run` to stop after its current step; `aiws run REQ-001` continues later, and no gate command is needed. If the process is killed instead (Ctrl+C, a closed terminal), the task it was working on stays `running` in `state.yaml`: the next `aiws run` keeps the partly written files of that task and tells the developer agent to review them first. Uncommitted files outside the task are still refused.

**AI usage limit:** when the AI answers that the usage limit of the account is reached (for example the session limit of a Claude subscription), the run pauses instead of failing. No attempt is counted and nothing is blocked; `aiws run` exits with code 75 and `aiws status` shows the message of the AI, which includes the reset time. Run `aiws run REQ-001` again once the limit resets: the same step starts over, its partial output is kept and the agent is told to review it first. `aiws discover` pauses the same way.

**Parallel work:** only one requirement may write source code at a time, from implementation until its PR is merged (the source lock). Other requirements can still run analysis and design, each in its own worktree:

```bash
aiws new REQ-002 --worktree ../ws-REQ-002
cd ../ws-REQ-002 && aiws run REQ-002
```

A worktree is also the simplest way to let an assistant coordinate a requirement: the main checkout stays on its branch, and the requirement runs next to it.

**The base of the pull request** is the branch `aiws new` runs on, except a local branch that tracks no remote (the task branch a worktree tool such as lane checks out per slot): then it is `base_branch` of `workflow.yaml`, and `aiws new` says so. `aiws new REQ-002 --base release/1.x` names it. A workspace without a remote keeps the current branch. See [aiws with lane and reviewproof](docs/recipes/lane-reviewproof.md).

**The guard hook must work before any agent starts.** A hook that crashes does not block anything, so `aiws run` and `aiws discover` first check it and refuse to start otherwise: `.claude/settings.json` must exist (`aiws sync claude`), and the hook command must be runnable. In a workspace that carries its own CLI (`aiws/adapters/cli`, as in this repository), the hook runs from that folder and needs its `node_modules`; every worktree has its own copy, which `aiws new --worktree` installs. In a project created with `aiws init`, the hook is `aiws guard` and `aiws` must be on PATH. Set `claude.guard_command` in `runtime.yaml` to use another command.

## 3a. Roles and teams

By default AIWS tells people from AI only: any person may run any human-only command. A project with several people (PM, owner, techlead, tester, BrSE...) can declare who holds which role, what each role may do and who must approve each gate. It is optional: without `aiws/config/roles.yaml` everything works as before.

```
aiws/config/roles.yaml          roles, project-wide members, gates (owned by the PM)
aiws/config/teams/team-1.yaml   one file per team: who holds which role in that team (owned by its techlead)
```

The kit ships `roles.example.yaml` and `teams/team-1.example.yaml`; rename them to turn the feature on. A shortened sample:

```yaml
# aiws/config/roles.yaml
roles:
  developer: { can: [new, run, resume, stop] }
  tester:    { can: [approve.pr] }
  testlead:  { inherits: [tester], can: [approve.design, reject] }
  brse:      { can: [new.from-issue, new.from-doc, answer] }
  techlead:  { inherits: [developer, testlead], can: [approve.design, reject, redesign, revise], final_say: true }
  owner:     { inherits: [techlead, brse], can: [abandon, unlock, assign] }
  pm:        { inherits: [owner], final_say: true }
members:                         # roles for every requirement
  pm:   [an@company.com]
  brse: [khoa@company.com]
gates:
  design: { needs: [techlead, testlead] }
  pr:     { needs: [techlead, tester] }
```

```yaml
# aiws/config/teams/team-1.yaml: roles for the requirements of team-1 only
techlead:  [binh@company.com]
testlead:  [ha@company.com]
tester:    [lan@company.com, ha@company.com]
developer: [dung@company.com, em@company.com]
```

- **Roles** have names you choose; the code gives no name a meaning of its own. `can` lists actions: `new`, `new.from-issue`, `new.from-doc`, `run`, `resume`, `stop`, `answer`, `approve.design`, `approve.pr`, `reject` (both gates; `reject.design` or `reject.pr` for one), `redesign`, `revise`, `abandon`, `unlock`, `assign`. `inherits` gives a role every action of another, transitively, and lets it stand for that role at a gate. `final_say: true` lets a holder settle a gate alone (below); a role that inherits it has it too, so `owner` here has final say through `techlead`.
- **People** are git emails, several per role; one person may hold several roles and be in several teams. `members` applies to every requirement, a team only to the requirements of that team. A team is declared in `roles.yaml` under `teams:` or in its own file, not both. Team names use letters, digits, `-` and `_`. A team file only assigns people to roles that `roles.yaml` declares, so it cannot create a permission.
- **Gates**: `gates.<design|pr>.needs` lists the roles that must each approve, one distinct person per role. Without it, one approval by someone with `approve.<gate>` is enough, as before.
- **Read-only commands** (`status`, `board`, `report`, `trace`, `stats`, `check`...) need no role.

**Identity.** A person is the email of `git var GIT_AUTHOR_IDENT` (your git email), compared case-insensitively. `AIWS_USER` is only the name shown in records; it grants nothing.

```bash
aiws join --email you@company.com   # once per machine: sets the git email of this repository, records that you
                                    # joined and prints your roles
aiws whoami                         # your email, your roles per team, what you may run, what waits on you
aiws board --mine                   # only the requirements waiting on you
aiws new REQ-001 --team team-1      # the requirement belongs to team-1 (also with --from-issue, --from-doc)
aiws assign REQ-001 --team team-2   # move it to another team (action assign)
aiws check roles                    # validate roles.yaml and teams/*.yaml: unknown roles or actions, cycles
```

Before `aiws join`, every command that changes something refuses with `You have no rights in this project yet: run aiws join ... first`, and the read-only ones (`status`, `board`, `report`, `trace`, `stats`) warn. The setup commands that write files (`sync`, `discover`, `upgrade`, `detect --write`) are no action of a role but still need someone who joined and holds a role. A bot that runs `aiws` in CI is listed under its email like a person and joins on its runner. A command your roles do not allow names the roles that may run it and who holds them. Without `--team`, a requirement of a project that has teams belongs to no team and only the project-wide roles apply (`aiws new` warns).

**A gate that needs several people.** With `design: { needs: [techlead, testlead] }`:

```bash
aiws approve REQ-001 design                     # binh (techlead): his vote counts for techlead
#   waiting for: testlead (ha@company.com)
aiws approve REQ-001 design                     # ha (testlead): the gate is complete, the run can go on
# variants:
aiws approve REQ-001 design --as testlead       # choose the role your vote counts for
aiws approve REQ-001 design --final -m "hotfix, approved alone"   # a final_say role settles the gate alone
```

A vote counts for the first missing role the person can stand for, directly or by inheritance; `--as <role>` chooses. The gate stays where it is until every needed role has a distinct person in the current round; `aiws status`, `aiws gate` and `aiws board --mine` show what is still missing. The same person voting twice in a round is refused, and so is a person who can stand for no missing role. A rejection by anyone allowed takes effect at once and ends the round: the earlier votes no longer count, and the design is approved again by everyone after it is redone. At the design gate every vote must match the current design files, so editing them after a first vote voids that vote too. `--final -m "reason"` is accepted from a holder of a `final_say` role within its scope (a `pm` in `members` for every requirement, a team's `techlead` for that team's requirements); without `--final` that person's approval is an ordinary vote, and `--final` without `-m` is refused. At the PR gate each approver's `aiws approve REQ-001 pr` checks the merge; the first one creates `aiws/REQ-001-knowledge` and records its vote there, and the knowledge update starts only once the gate is complete.

**Everything that waits for a person goes through the remote.** With `roles.yaml` on and a git remote, the person who runs a requirement and the people who decide work from their own machines:

1. `aiws run` commits and pushes the requirement branch every time it stops for a person: a gate to approve, a question in `questions.md`, a blocked task.
2. The person who may decide runs `aiws approve`, `aiws reject`, `aiws answer` or `aiws redesign` on their machine. The command fetches the requirement branch (at the PR gate, the knowledge branch once a first vote created it) and switches to it, refusing on a working tree with uncommitted changes. It records the decision, commits it and pushes it to the same branch, so an open pull request shows it.
3. The person who runs the requirement runs `aiws run` again. It pulls the branch first (fast-forward), so the decision is there and the run goes on.

A push refused because someone decided at the same moment is rebased and retried once; votes that complete a gate together are finished by that rebase (or by the next `aiws approve`). Without `roles.yaml` or without a remote, decisions are committed locally, as before.

**CI.** `aiws check approvals` (already a step of `.github/workflows/aiws-gates.yml`) reads `roles.yaml` and the team files **from the base branch**, never from the pull request, and checks every approval record the pull request adds: the commit's author email equals the email in the record, that person holds the recorded role for the requirement's team (or final say), and each gate passed has every needed role. A pull request that edits `roles.yaml` to give its author a role does not pass. The base is `<remote>/<base branch>` (fetched by the workflow), or `aiws check approvals --req REQ-001 --base main` names it. Without `--base`, on GitHub Actions and GitLab CI the target branch of the pull request comes from the CI environment (`GITHUB_BASE_REF`, `CI_MERGE_REQUEST_TARGET_BRANCH_NAME`), never from the `state.yaml` of the branch, so a workflow written before `--base` existed still checks against the real base. `aiws check roles` runs in the same workflow, before the approvals check. When the base branch has no `roles.yaml` the role check is off, so the pull request that first adds it is not checked against it.

Protect the files with CODEOWNERS, and require signed approvals:

```
# .github/CODEOWNERS
aiws/config/roles.yaml          @pm
aiws/config/teams/team-1.yaml   @techlead-of-team-1
```

```yaml
# aiws/config/policies.yaml
approvals:
  require_signed: true
```

**Limits.** The check in the CLI is a reminder, not security: anyone can change their local git email, and a commit author email can be set just as easily. The real gate is CI with CODEOWNERS on the base branch, plus signed commits (`require_signed`). `require_signed` checks that each approval commit carries a signature, not whose key made it, so tying a vote to its person also needs the host's view of who pushed (verified commits, branch protection). aiws cannot stop a plain `git commit` or `git push`: use repository permissions and branch protection on the host. The `pr` gate of aiws runs after the pull request is merged, so two people reviewing the code before the merge is the host's required reviewers. `run`, `stop`, `new` and the other commands that leave no approval record are checked by the CLI only; CI cannot see them.

## 4. Enforcement: four layers, each one still blocks if the previous one is bypassed

| Layer | Implementation |
| --- | --- |
| 1. Orchestrator | Agents of a locked phase are never called. Approvals carry the hash of 02/03/api-contract; editing those files invalidates the approval. Retries are capped; beyond the cap the requirement is `blocked`. |
| 2. Tool permissions | Headless: `claude -p --permission-mode dontAsk --allowedTools …` per contract. The reviewer has no Bash; the developer may only run the build/test commands, which its prompt lists in the exact form its shell accepts. |
| 3. Hook | `aiws guard` (PreToolUse for Edit/Write/Read/Bash/PowerShell) reads the `AIWS_*` environment or the `aiws/REQ-*` branch plus `state.yaml` and blocks writes outside the scope. Nested shells such as `bash -c`, `node …/aiws.js approve` or `git -C . push` are analysed too. Text that only mentions a denied command (a search pattern, a commit message, a here-document for `git commit`) is not blocked; anything that could run that text (shells, `eval`, pipes into an interpreter, `$(...)`, variables, aliases) still is. |
| 4. Git + diff-scope | After EVERY AI run the orchestrator compares git state before and after: files outside the scope are reverted and the run fails, however they were written. Commits carry trailers; `aiws check …` is meant for CI. |

Diff-scope is the real guarantee; the hook only blocks earlier. Diff-scope **cannot see files ignored by `.gitignore`**, so never keep logic in build output.

## 5. Configuration

| File | Content |
| --- | --- |
| `config/workflow.yaml` | Phases, order, gates, retries, routing on failure or critical findings. `language: vi|en` sets the language of every document the agents write; `git_language: vi|en` (the same by default) sets the language of task titles, which become commit subjects, so an English repository can get English commits while the documents stay in Vietnamese. `workflow.<name>.yaml` is a profile a requirement can run on (`aiws new --profile <name>`); `small` has one design step, with the test specification written by the architect. `runs: 2` on the `unit_test` step runs every suite twice: a suite that passes once and fails once fails the task as flaky, so a test that depends on timing or order does not pass by luck (each run has its own 30-minute limit). There is no "skip phase" command: change this file through review instead. |
| `config/policies.yaml` | `protected_paths`, `maintainer_editable`, `read_deny`, `phase_write_scope`, `sides`, `commands`, `bash_allow_extra`, `bash_denylist`, `limits`, `approvals.require_signed`. `commands` holds `<side>_build`, `<side>_test` and the optional `<side>_lint` (the lint/format checks of the project's CI; `aiws detect` proposes one for npm `lint`/`format:check` scripts, ruff and cargo fmt), which runs after every task and which the developer may run. The optional `api_contract_be` compares the requirement's `api-contract.yaml` with the routes of the backend code in the review phase: `aiws detect` proposes `npx --yes openapi-drift@0 check --spec aiws/work/{req}/api-contract.yaml --source <dir> --framework <nestjs|express|fastify|spring> --fail-on code --format json` when it finds one of those frameworks (npx fetches [openapi-drift](https://www.npmjs.com/package/openapi-drift) when the check runs, so it needs Node 22.18 and the network; AIWS installs nothing). Each operation of the contract that no route serves becomes a critical finding; routes the contract does not list, and routes under a prefix the contract leaves out, are not. Without the command nothing changes. The optional `api_contract_run` goes one step further and calls the backend: with [openapi-postman-test-generator](https://www.npmjs.com/package/openapi-postman-test-generator) the review turns the contract into a Postman collection and runs it against the backend at `--base-url` (the example is in `policies.yaml`); a failed request, a wrong status or a body that does not match the schema fails the check, and its exit code is the verdict. The reports (`report.html`, `junit.xml`, `newman.json`) land in `aiws/work/<REQ>/evidence/api-run/` and are committed with the review. The backend must be running before `aiws run` reaches the review; `aiws check api-contract`, meant for CI, does not run this command. On Windows with `core.autocrlf=true`, a Prettier check fails on every file checked out with CRLF: set `git config core.autocrlf false` in the workspace (or add `* text=auto eol=lf` to the project's `.gitattributes`). |
| `config/runtime.yaml` | Adapter per phase, `model_hint` → model mapping (`opus`/`sonnet`), timeout, `guard_command`, `wait` (retry pace of `--wait`), `notify` (command or webhook that tells you when a run stops: gate reached, blocked, 80% of the budget, paused by the usage limit), `pull_request` (at the PR gate, push the branch and run a command that opens a draft pull request, such as `gh pr create --draft`; off unless set, and a failure leaves the gate as it was; once the requirement is done, the knowledge update branch gets its pull request the same way; `gh` is the GitHub CLI that `aiws reject --from-pr` runs, default `gh`, and `feedback_command` replaces it for another host). |
| `config/roles.yaml`, `config/teams/<team>.yaml` | Optional: roles and what each may run, the people who hold them for the whole project or one team, and the roles each gate needs (section 3a). Absent: anyone may run the human-only commands. Rename the shipped `*.example.yaml` to use them. |
| `config/contracts/*.yaml` | Per phase: agent, skills, tools, reads, outputs (required headings, template), rules, checks, `max_attempts`. |
| `agents/*.md` | Roles: front matter `id`, `description`, `tools`, `skills`, `model_hint`; the body is the prompt. `{req}` and `{task}` are substituted. |
| `skills/*/SKILL.md` | Shared knowledge, copied to `.claude/skills` and embedded in headless prompts. |
| `templates/` | Output templates: the headings and id formats that the validator checks. `templates/en/` holds the English set, used when `language: en`. |

Built-in validator rules: `ac_numbered`, `no_blocking_questions`, `every_ac_has_tc`, `plan_valid`, `review_no_open_critical`, plus `format: openapi|yaml` for outputs. `plan_valid` also rejects an `allowed_files` entry that contains `..`, names a folder without a glob, or is ignored by git (its file would never reach the task commit).

## 6. Interactive use

Both modes share the same protection:

- **Automatic:** `aiws run`.
- **Interactive:** open `claude` on branch `aiws/REQ-001` and ask *"use the architect agent for REQ-001"*. The hook infers the phase from `state.yaml` and blocks writes that belong to another phase. Such a session may also run `aiws run` and `aiws stop`, and write its own notes outside the workspace; git commands and the gate commands stay blocked. Agents started by `aiws run` get none of these allowances.

On `main`, outside any requirement, you may use Claude to maintain `aiws/` itself (agents, skills, config). Claude can also coordinate the workflow by running `aiws new` (not with `--from-issue` or `--from-doc`), `aiws run` or `aiws status`; each run still stops at the human gates. `source-legacy/`, `requirements/`, `state.yaml` and `approvals/` stay locked. An AI can never run the gate commands `gate`, `approve`, `reject`, `answer`, `redesign`, `revise`, `resume`, `abandon`, `unlock` or `assign`, and inside a phase it cannot start a nested `aiws run` either.

To see the prompt an agent will receive: `aiws prompt REQ-001 design`.

## 7. Evidence, traceability, CI

- `aiws/work/REQ/evidence/runs/run-NNNN.json` and `.prompt.md` record the adapter, command, allowed tools, prompt hash, duration, turns, estimated cost, changed files, reverted violations and validation errors.
- `evidence/test-results/<task>-attempt-N.yaml` records the test command, exit code, a log excerpt and the task's test cases.
- `aiws report REQ-001` gathers all of the above into one HTML page (`aiws/work/REQ-001/report.html`, or `--out FILE`): status, the pipeline (one box per phase: done, running, waiting on you or stopped, with its runs, time, cost, review rounds and who decided at a gate), the pull request, trace, tasks, approvals, runs with cost, test runs, history and the documents.
- `aiws board` puts every requirement on one page (`aiws/work/board.html`, or `--out FILE`; `--serve` for a live page on 127.0.0.1): state, what waits for a person and the command to run, pull request, cost, time and last activity, with links to the reports, over every git worktree of the repository (`--this-checkout` for this one only; section 3).
- `aiws drift [REQ-001 ...]` checks that the design of finished requirements still holds (all of them when none is named). For each one, a fresh agent run compares the claims of `02-design.md`, `03-test-spec.md` and `api-contract.yaml` (decisions, endpoints, schemas, columns, files, functions, test cases) with the code as it is today, and answers with each claim the code no longer matches, with a `file:line` in the code as evidence, and a summary line. The orchestrator writes that answer to `aiws/work/REQ-001/drift/<date>.md` and commits nothing. The run is read-only: Claude gets only Read, Grep and Glob (no shell, no MCP tool), Codex runs in its read-only sandbox, the guard hook denies every write and diff-scope reverts any change and fails the run. An answer with no summary line, or a finding with no `file:line` in the code, is sent back once with the reason. Exit code 0 means no drift, 1 drift found, 2 a requirement could not be checked, 75 the AI usage limit: a scheduled CI job can run `aiws drift` and keep the reports as artifacts. `--dry-run` prints the prompt and runs nothing. The runs leave their evidence in `aiws/work/_drift/evidence/runs/`; `phases: {drift: {adapter: codex}}` in `runtime.yaml` runs it on Codex. A workspace made before this command gets its agent (`aiws/agents/drift-checker.md`) and contract (`aiws/config/contracts/drift.yaml`) from `aiws upgrade`.
- Task commits carry the trailers `REQ-ID`, `Task`, `Tests` and `AIWS-Run`; `git log --grep "REQ-ID: REQ-001"` lists every change of a requirement.
- CI runs `aiws check commit-trailer --req REQ-001`, `aiws check approvals --req REQ-001` (enable `require_signed` to require GPG/SSH-signed approvals via `aiws approve --sign`; with `roles.yaml` on the base branch it also checks each approver's role, section 3a), `aiws check roles`, `aiws trace REQ-001` and `aiws check build`. The last one re-runs every `<side>_lint`, `<side>_build` and `<side>_test` command of `policies.yaml`, so code about to be merged is rebuilt and retested outside the AI run.

## 8. Cost

`aiws status REQ-001` shows the number of AI runs, their total time and the cumulative cost of the requirement, broken down by phase, and the same pipeline as the report in text (`[x]` done, `[>]` running, `[?]` waiting on you, `[!]` stopped, `[ ]` not started). `cost_usd` in the evidence is the **API list-price equivalent** reported by Claude Code. With a Claude subscription (Pro/Max) it only counts against your plan's usage limits; with an API key or Console account it is real spend. Run `/status` in Claude Code to see which applies.

`aiws stats` shows the same for every requirement of `aiws/work/` at once, with totals and the cost of each phase across them (total and median per requirement). With Claude Code it also shows the tokens of each phase: turns, new input, written to and read from the prompt cache, and output. Every turn reads the conversation so far again, so the phases with many turns over a large context are where the cost goes; `aiws status` gives the total in one line. `aiws estimate` turns the finished requirements into an order of magnitude for the next one: median and range of cost and time, and the median per phase. It reports what finished requirements took, not a forecast; a requirement with more acceptance criteria or tasks costs more.

Real runs for reference. With Sonnet, a small requirement with 2 tasks cost about USD 1.30 equivalent over 8 runs. On the demo workspace, six requirements with 3 to 7 tasks each cost USD 25 to 41 equivalent and 60 to 90 minutes of AI time each, plus USD 2.40 for discovery. Rerun with 0.7.0 and its default models, REQ-004 cost USD 4.31 and 13 minutes up to the pull request gate instead of USD 23.78; the [handbook](docs/handbook.md#8-cost-and-time) lists them with the models each one used. `npm test` uses the `scripted` adapter and costs nothing.

Four controls keep cost in hand:

- **Lean runs** (on by default). Each `claude -p` run loads only the tools its phase may use, the settings of the project (with the guard hook) and no MCP server. Without that, the plugins, skills, MCP servers and hooks of your own Claude Code setup travel with every turn: on a test machine the fixed part of each turn went from about 30k to 9k tokens, and a short run on the same task cost 68% less. Set `claude.lean: false` in `runtime.yaml` if a run needs something from your user settings, such as an `apiKeyHelper` or `env`. Codex and the other tools are not affected.
  `claude.settings` passes extra Claude Code settings to every run. For long build or test logs, `bashOutputMaxChars: 8000` keeps 8,000 characters of a command's output in the conversation instead of 30,000 and saves the rest to a file the agent can read; a run that printed 24,000 characters went from 41k to 19k tokens. It is off by default because the end of a log, where test failures are, then needs one more read.
  To give agents an MCP server anyway, such as a code graph on a large repository, list it under `claude.mcp` in `runtime.yaml`: the servers, each tool by its full name (`mcp__<server>__<tool>`; a tool not listed is denied, so a server's write tools stay out) and optionally the phases. Keep the server's data folder (`.code-review-graph/`) in `.gitignore`, or the diff-scope check counts it as a write. It is off by default: on 18/10 a code graph made the same impact analysis no cheaper on repositories of 90 and 300 files (four runs each way on Sonnet, same answers); a much larger repository may differ.

- **Model per agent.** By default the developer, test designer, planner and design reviewer run on Sonnet, and so does the knowledge update; the analyst, architect and reviewer stay on Opus. On the demo those Sonnet steps cost 2 to 4 times less and each passed on the first attempt (handbook, section 8). `runtime.yaml → claude.models` maps each `model_hint` to a model, and `claude.agent_models` overrides it for one agent, for example `developer: sonnet` while design and review stay on Opus. Run `aiws sync claude` afterwards. `claude.phase_models` sets the model of one phase for `aiws run` and wins over both, so an agent can run cheaper in one phase only: `knowledge_update: sonnet` changes the knowledge update but not `aiws discover`, although both use the discovery agent.
- **Token-efficient rules** (on by default). Every run prompt, and every agent file `aiws sync` writes (`CLAUDE.md`, `.claude/agents`, `.codex`, `.opencode`, `.agents`), carries five short rules adapted from [token-efficient-work](https://github.com/vannt-dev/token-efficient-work): locate before reading and read only the range needed, no re-read after an edit that succeeded, checks in proportion to risk, reuse established facts, short reports. They add about 150 tokens to each run. Measured there, they saved tokens and tool calls on Codex and made no measurable difference on Claude Code (Opus 5.5), so they matter most when a phase runs on Codex. Set `token_efficient: false` in `runtime.yaml` to leave them out.
- **Budget per requirement.** `policies.yaml → limits.max_cost_usd_per_req` blocks a requirement before its next step once its AI runs reach the budget. Only a human continues: `aiws resume REQ-001` grants one more budget on top of what is spent, and `aiws resume REQ-001 --budget 80` sets a new limit. Runs that report no cost never count. The budget is off by default. It is checked before each step, never in the middle of one, so the step in progress can end above it. To avoid a stop in the middle of the implementation, raise it ahead of time: `aiws resume REQ-001 --budget 80` also works while the requirement waits at a human gate before the pull request, and from 80% of the budget `aiws run` says so when it stops at a gate. At the PR gate the branch must stay what the pull request merges, so there the budget is raised only after a block.

## 9. Intentional differences from spec V1

| Spec | Implementation | Reason |
| --- | --- | --- |
| Python CLI | Node.js CLI (ES modules, 2 dependencies) | No Python on the reference machine; fast hook start-up; the adapter interface is still `sync` / `runAgent`. |
| Developer commits | Orchestrator commits once build and tests pass | The AI needs no git rights, trailers are always correct and failing code is never committed. |
| `unit_test` phase run by a tester agent | Built-in step: the orchestrator runs the full suite of every touched side and checks each test case id appears in the tests | Test results are never taken on the AI's word. The `tester` agent remains for interactive use. |
| `aiws/work/.source-lock` | `<git-common-dir>/aiws-source-lock.yaml`, never committed | Shared by all worktrees, no git conflicts. |
| Lock released after knowledge_update | Released when the PR is merged (`approve pr`) | The knowledge update does not write source code. |
| Review criticals / PR change requests → implementation | → planning (the planner adds fix tasks, done tasks stay done) | Fix tasks need explicit `allowed_files`. |
| Parallel analysis/design | Through `aiws new --worktree` | A working tree can only check out one branch. |
| `permissions.deny` for every protected path | Static deny only for paths nobody edits through Claude; `maintainer_editable` is handled by the context-aware hook | Maintainers can still edit `aiws/` with Claude on `main`. |
| Hook matcher Edit/Write, Bash | Also Read and PowerShell | Claude Code on Windows has a PowerShell tool. |
| — | Approval hashes normalise CRLF → LF | Approvals do not break because of `core.autocrlf`. |
| — | Extra commands `answer`, `redesign`, `unlock`, `prompt`, `trace`, `check …`, `detect` | Needed to operate the gates and to support any language. |
| Example npm/Maven build commands | `commands` is empty; `aiws detect` proposes them per stack; any number of sides | Language-agnostic. |

## 10. Developing the CLI

```bash
cd aiws/adapters/cli
npm ci
npm run check                    # ESLint + Prettier check + all tests
npm test                         # all tests: e2e, guard, diff-scope, retry, gates, lock, init/sync, languages (several minutes)
AIWS_KEEP_TMP=1 npm test         # keep the temporary workspaces for inspection

### Packaging for npm

`npm pack` in `aiws/adapters/cli` bundles the kit (`aiws/config`, `agents`, `skills`, `templates`, `docs` and `AGENTS.md`) into `kit/` of the package (`tool/bundle-kit.mjs`, run by `prepack`; `postpack` removes it again), so that `aiws init` from an installed package creates a whole workspace. `aiws init` writes the release into `aiws/config/kit-version`, and `aiws run` / `aiws status` warn when the CLI and the kit of a workspace are different releases. The `Publish to npm` workflow (`.github/workflows/publish.yml`) publishes on every `v*` tag through npm trusted publishing (npmjs.com trusts this repository and that workflow file; no token in the repository), with provenance; the tag must equal the package version. Run by hand it is a dry run. So a release is: bump the version, update the changelog, commit, tag `vX.Y.Z`, push the tag.
```

CI (GitHub Actions) is a staged pipeline; each stage runs only if the previous one passed:

0. **Detect changes**: checks whether the CLI, the `aiws/` kit or `AGENTS.md` changed.
1. **Lint and format**: ESLint and Prettier, once.
2. **Test on Linux** with Node 22, the minimum supported version.
3. **Test on Windows and macOS** with Node 22, plus Linux with Node 24.
4. **CI result**: the single status required by branch protection on `main`.

Docs-only changes skip stages 1–3, and stage 4 still reports success so the pull request is not blocked. Branch protection on `main` requires `4. CI result` and `AIWS gates`, and blocks force pushes and branch deletion. A separate **AIWS gates** workflow re-checks commit trailers, approvals and the traceability matrix on pull requests from `aiws/REQ-*` branches, then runs the project's own build and tests with `aiws check build`. It sets up Java only when a Maven or Gradle project exists under `source-*`; add the toolchain steps your stack needs. See [.github/CONTRIBUTING.md](../.github/CONTRIBUTING.md).

The sample project used by the tests lives in `test/fixtures/sample`; the simulated agents live in `test/fixtures/scripted` (each agent is a Node script that writes its outputs like a well-behaved AI).

## 11. Open items

- [ ] Put real code into `source-fe/`, `source-be/`, `source-legacy/`; run `aiws detect --write` to fill `commands` in `policies.yaml` (currently empty).
- [ ] Finalise `fe-conventions` / `be-conventions` (currently skeletons marked `[CẦN XÁC NHẬN]`).
- [x] API contract tooling (spec §13), the part that needs no stack-specific tool: the contract is linted when written, and the review phase's builtin `api_contract` check compares it with the OpenAPI document the backend keeps in its source (`aiws check api-contract --req R` does the same). On NestJS, Express, Fastify and Spring backends the contract is also compared with the routes of the code, with no document needed: `aiws detect` proposes `commands.api_contract_be` running [openapi-drift](https://www.npmjs.com/package/openapi-drift), whose JSON report becomes one review finding per operation the code does not serve (section 5). Other stacks can still plug their own tool into `api_contract_be` / `api_contract_fe`.
- [ ] Trial DB migrations (spec §13, option A or B).
- [x] Codex adapter and cross-model review (`runtime.yaml → phases.review.adapter: codex`), for phases without a shell. `aiws sync antigravity` covers Google's tools (Antigravity replaced Gemini CLI), so no Gemini adapter is planned. A Codex run of a phase with a shell goes through the guard hook with `codex.guard_hook: true`.
