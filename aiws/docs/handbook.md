# AIWS handbook

**Language:** English · [Tiếng Việt](handbook.vi.md)

This handbook walks you through one requirement, from writing it to the merged pull request, and tells you what to do each time the workflow stops. It is for the person who runs AIWS on a project: a developer or a tech lead.

The [operations guide](https://github.com/vannt-dev/aiws-factory/blob/main/aiws/README.md) is the reference for installation, configuration and enforcement. This handbook does not repeat it; it links to the section you need.

The examples and numbers come from six real requirements run on the demo workspace of the [aiws-factory](https://github.com/vannt-dev/aiws-factory) repository (a Java backend, a JavaScript frontend and a PHP legacy system). You can read all of their documents on its [`demo` branch](https://github.com/vannt-dev/aiws-factory/tree/demo/aiws/work).

## What you do and what the AI does

| You | The AI, driven by the `aiws` orchestrator |
| --- | --- |
| Write the requirement | Analyses it into acceptance criteria |
| Read the design and the test specification, then approve or send them back | Writes the design, the API contract and the test specification |
| | Plans small tasks, writes the code and the unit tests task by task, reviews the result |
| Review and merge the pull request | Updates the knowledge base after the merge |

You run two approval commands for each requirement. The AI cannot run them: they refuse to start inside an AI session.

**A note on language.** `workflow.yaml → language` chooses the language of the documents: `vi` (the default) or `en`. With `en` the analysis, design, test specification, review and knowledge base come out in English, from the templates in `aiws/templates/en/` and the English headings of the contracts (`required_headings_en`), and `aiws answer` writes its answer under `## Answer`. The agent prompts and the skills of the kit are written in Vietnamese either way; the models read them fine, and every prompt says which language to write in. The handbook quotes the Vietnamese headings, such as `Quyết định cần duyệt` ("Decisions to approve").

## 1. Before the first requirement

Set the workspace up once. The operations guide has the details in [sections 1 and 2](https://github.com/vannt-dev/aiws-factory/blob/main/aiws/README.md#1-installation).

1. Install the CLI: `npm install -g aiws-factory` (then `aiws init my-project` for a new workspace), or from a clone `cd aiws/adapters/cli && npm install && npm link`.
2. Put your code into `source-fe/`, `source-be/` and `source-legacy/`.
3. Run `aiws detect --write` and check the build and test commands it wrote to `aiws/config/policies.yaml`.
4. Fill in `aiws/skills/fe-conventions` and `aiws/skills/be-conventions` with the real conventions of your code.
5. Run `aiws sync claude` (or `codex`, `opencode`, `antigravity` for those tools; see `aiws/README.md`), then `aiws discover`, and correct what discovery wrote in `aiws/knowledge/`.

Before you go on, run `aiws check build`. It runs every configured build and test command. If it fails now, every task will fail later for the same reason.

On Windows without `npm link`, type `node aiws\adapters\cli\bin\aiws.js` wherever this handbook says `aiws`.

### When your code is in git submodules

`source-fe/` and `source-be/` may be git submodules of the workspace, each one its own repository.

- Add one with `git rm -q source-be/.gitkeep && git submodule add -b <branch> <url> source-be`. Each requirement starts from the branch the submodule is on, else the `branch` that `.gitmodules` names, else the default branch of its origin.
- The project's own git hooks run on every commit and push that aiws makes inside the submodule, so install them in each clone the way the project says (for a repository standardised with repokeeper, `npx --yes lefthook@<version> install`). A hook that refuses a task commit fails that attempt, and the developer is given what the hook printed.
- If the repository is written in English, set `git_language: en` in `aiws/config/workflow.yaml`: the commit subjects come out in English while the documents stay in the workspace language.
- At the pull request gate, merge the submodule's pull request first, with a merge commit (not squash), then the workspace's. `aiws approve REQ-001 pr` fetches both and checks both, so you do not update your local branches by hand. The submodule is then left detached on the merged commit, as `git submodule update` leaves it.
- Not supported: `--worktree`, a submodule that has submodules of its own, and a submodule added after `aiws new`.

### When you join a project that has roles

A project may declare who does what in `aiws/config/roles.yaml`, with one file per team in `aiws/config/teams/` ([operations guide, section 3a](https://github.com/vannt-dev/aiws-factory/blob/main/aiws/README.md#3a-roles-and-teams)). If it does, do this once on your machine, with the email the project listed for you:

```bash
aiws join --email you@company.com   # sets the git email of this repository and prints your roles
aiws whoami                         # your roles per team, what you may run, what waits on you
```

Until you join, every command that changes something refuses with "You have no rights in this project yet: run aiws join ... first"; `aiws status`, `aiws board` and the other read-only commands only warn. If `aiws join` prints no role, ask the person who keeps `roles.yaml` (usually the PM) or your team's file (usually its techlead) to add your email. `aiws board --mine` lists the requirements that wait on you.

A requirement belongs to a team when it is created with `aiws new REQ-001 --team team-1`; your team roles count only for that team's requirements.

## 2. Write the requirement

A requirement is a short Markdown file that a person writes and commits: `requirements/REQ-001-short-name.md`. The AI may read this folder but can never write to it.

There is no template. A requirement that worked well on the demo had three parts: the context, what must be true when the work is done, and what is out of scope. This is REQ-003, shortened and translated ([original](https://github.com/vannt-dev/aiws-factory/blob/demo/requirements/REQ-003-customer-status.md)):

```markdown
# REQ-003 — Deactivate and reactivate a customer

## Context

The new system shows the status of a customer (active / inactive) but has no way to change it.
The old system (`source-legacy`) keeps the status in the `status` column and has a rule:
a phone number only has to be unique among **active** customers.

## Requirements

- Staff can switch an active customer to inactive, and back.
- Deactivating does not delete the customer and does not change the name, email or phone number.
- A customer cannot be reactivated while another active customer uses the same phone number.
  The error must be clear and the status must not change.
- The list screen has a way to change the status of each customer, and refreshes after the change.

## Out of scope

- Deleting customers.
- Filtering or searching the list by status.
```

What helped:

- **Say what must be true, not how to build it.** The design is the architect's job, and you approve it.
- **Name the rules that must match the old system.** The analyst reads `source-legacy/` and quotes the lines it relied on.
- **Write the "out of scope" list.** It keeps the design from growing.
- **Keep a requirement small.** The six demo requirements produced 4 to 22 acceptance criteria and 3 to 7 tasks each. When the analyst finds a requirement too large, it says so in its open questions.
- **Point at earlier documents by path** when a requirement follows up on another one, for example `aiws/work/REQ-003/05-review.md`.

If something is unclear, the analyst does not guess silently. It writes an open question. A `[blocking]` question stops the run until you answer it with `aiws answer REQ-001 -m "..."`. A `[non-blocking]` question comes with the assumption the analyst made, and you check it at the design gate.

## 3. Start the run

```bash
aiws new REQ-001          # creates aiws/work/REQ-001 and the branch aiws/REQ-001
                          # a small requirement: aiws new REQ-001 --profile small (one design step, no separate test designer)
aiws run REQ-001          # runs until the next point that needs you
```

`aiws run` prints one line when an agent starts and one when it ends. This is the start of a real run:

```
[REQ-003] analysis / analyst (attempt 1/3)
  ok -> design
[REQ-003] design / architect (attempt 1/3)
  ok -> design
[REQ-003] design / test-designer (attempt 1/3)
  ok -> design_review
[REQ-003] design_review / design-reviewer (attempt 1/2)
  ok -> design_approval (waiting_human)
```

You do not have to watch it. On the demo, the run reached the design gate after about 30 to 60 minutes. At any time, `aiws status REQ-001` shows the phase, the tasks, the cost so far and the reason for the last stop. `aiws stop REQ-001` asks the run to stop after its current step, and `aiws run REQ-001` continues later.

To keep your own checkout free while a requirement runs, give it a worktree of its own: `aiws new REQ-001 --worktree ../ws-REQ-001`, then run the other commands from that folder.

## 4. The design gate

The run stops with `phase=design_approval status=waiting_human`. Nothing is coded yet. This is the cheapest moment to change direction, so take the time to read.

The documents are in `aiws/work/REQ-001/`. Read them in this order:

`aiws report REQ-001` puts the documents, the trace and the cost so far on one page, `aiws/work/REQ-001/report.html`, if you would rather read them in a browser. `aiws board` (or `aiws board --serve`) shows every requirement on one page, with what each waits for.

0. **`02-design-review.md`.** Before you see the design, an AI reviewer has checked it against the requirement, the test specification and the code. A `[critical]` finding sent the design back to be fixed, up to 3 rounds, so what you read has passed that review. Read the `[major]` and `[minor]` findings: they are left for you. If blocking findings are still open after 3 rounds, `aiws status` says so and lists them; decide whether to approve, or reject with a note.
1. **`02-design.md`, the last section, "Quyết định cần duyệt" (decisions to approve).** The architect lists every choice that needs your judgement, with the alternatives it rejected. Statements it could not verify are marked `[CẦN XÁC NHẬN]` ("to be confirmed").
2. **`01-analysis.md`.** Check that each acceptance criterion (`AC-1`, `AC-2`, ...) says what you meant, and read the assumptions under "Câu hỏi mở" (open questions).
3. **`03-test-spec.md`, the last section, "Ma trận AC" (AC matrix).** Every acceptance criterion must have test cases. Read a few test cases in full: they should name concrete data and expected results.
4. **`api-contract.yaml`**, if the requirement changes an API.

Questions worth asking while you read:

- Does the design differ from the old system on purpose anywhere, and do you agree?
- Did the architect choose the simple option where you wanted the strict one, or the other way round?
- Did anything from your "out of scope" list come back in?
- Is something left to be checked by hand only? On the demo, page wiring without unit tests was listed as manual steps for the reviewer of the pull request.

Then decide. If `aiws run` stopped in your terminal, a menu is already open: pick "Approve the design", or "Reject it" and type what must change. Later, `aiws gate REQ-001` opens it again. The commands do the same:

```bash
aiws approve REQ-001 design
# or send it back with a reason; the design is written again, and you approve again
aiws reject REQ-001 design -m "Use option C for the double click, and return 409 for a duplicate"
```

`aiws approve REQ-001 design -m "..."` approves with a condition: the note goes to the planner, the developer and the reviewer as feedback they must follow on top of the design. For a change to the design itself, reject instead, so the design is written again.

You may also correct the documents by hand before you approve. The approval records a hash of the design, the test specification and the API contract. If one of them changes afterwards, the approval is no longer valid and the requirement returns to this gate.

Sometimes the design asks you to choose. In REQ-005 the design listed three ways to handle a double click while a filter is on, and was written for the first; approving it as it stood accepted that default, and a reject with a note would have selected another.

**When the gate waits for another person.** If `roles.yaml` says the design gate needs, for example, a techlead and a testlead, your approval is one vote and the gate waits:

```
$ aiws approve REQ-001 design
waiting for: testlead (ha@company.com)
```

Tell the person named; nothing else needs to run. They approve from their own machine: with a git remote, `aiws approve` fetches the requirement branch, switches to it (commit or set aside their own changes first) and pushes their vote, and when the last needed role has voted the gate opens and `aiws run REQ-001` goes on. Your vote counts for the first missing role you can stand for; `--as testlead` picks another. Voting twice is refused. If anyone rejects, the votes so far no longer count, and everyone approves the redone design again; editing the design files after a vote also voids it. A person with final say (the PM, or the team's techlead) can settle the gate alone with `aiws approve REQ-001 design --final -m "why"`; without `--final` their approval is an ordinary vote.

**If the cost is already high**, raise the budget now, before you approve. From 80% of the budget, `aiws run` says so when it stops at a gate. `aiws resume REQ-001 --budget 55` works at this gate; after the approval the requirement is running again, and the budget can only be raised once it has blocked the requirement.

## 5. While the AI implements

After the approval, run `aiws run REQ-001` again. You are not needed until the pull request.

- The planner splits the design into tasks. Each task names the files it may change and the test cases it must cover.
- For each task, the developer agent writes the code and the unit tests. The orchestrator then runs the build and the full test suites itself, and commits only when they pass. A failing task gets up to three attempts, each new one with the failure in its prompt.
- The reviewer compares the whole change with the design, the API contract and the test specification, and writes `05-review.md`.

Two things can happen on the way without you:

- **A critical review finding.** The workflow goes back to planning by itself, adds a fix task, and reviews again. The second review is a follow-up that reads in full only what changed. On the demo this happened once, when the developer built something the design had explicitly rejected.
- **A question from the developer.** If the design is wrong or incomplete, the developer does not improvise: it writes `questions.md` and the run stops. Answer with `aiws answer REQ-001 -m "..."` to keep the design, or `aiws redesign REQ-001 -m "..."` to go back to the design phase, which then needs a new approval.
- **The requirement itself changes.** After the design was approved, or after the requirement was finished, edit `requirements/REQ-001-*.md` and run `aiws revise REQ-001 -m "why"`. The revision is recorded with the commit that holds the earlier text, the earlier approval no longer counts, and analysis and design run again with the diff of the text; you approve the new design as before. The command lists everything derived from the earlier text (documents, done tasks, the pull request) for a re-check; it cannot say which of them the change touches. A finished requirement is reopened on a new branch `aiws/REQ-001-r2`, cut from the base branch.

## 6. The pull request gate

The run stops with `phase=pr_approval status=waiting_human`. From here the steps are yours.

1. **Push the branch and open a pull request**, as you would for any change: `git push -u origin aiws/REQ-001`.
2. **Read `05-review.md` and `trace.md`.** The review lists findings by severity. Minor ones are left for you to decide. The trace matrix links every acceptance criterion to its test cases, task and commit. Then review the diff itself.
3. **If you want something changed, say so before you merge:**

   ```bash
   aiws reject REQ-001 pr -m "TC-137 and TC-138: compare the values directly, not through a boolean"
   aiws run REQ-001
   ```

   If you already wrote your review on the pull request, `aiws reject REQ-001 pr --from-pr` sends its comments instead (inline ones as `file:line`, resolved threads left out), through the GitHub CLI; add `-m` for a note of your own. Submit the review first: a pending one is visible to you only.

   The planner adds a fix task, the developer does it, and a follow-up review runs. Push again and the pull request updates. On the demo, such a cycle for a four-line change took 7 minutes of AI time and cost 3.39 USD.
4. **Merge the pull request.** Any merge method works; a merge commit keeps one commit per task, which is best for traceability.
5. **Confirm the merge.** Update your local base branch first, then run `aiws approve REQ-001 pr`. The command checks that the branch really is merged, records the approval and switches to a new branch, `aiws/REQ-001-knowledge`. When the gate needs several people, each of them runs `aiws approve REQ-001 pr` after the merge, and the knowledge update starts when the last one has voted, as at the design gate (section 4). Two people reviewing the code before the merge is a rule of your git host (required reviewers), not of aiws.
6. **Finish.** `aiws run REQ-001` updates `aiws/knowledge/` for what the requirement changed. Push `aiws/REQ-001-knowledge` and merge it through a small pull request of its own. The requirement is now `done`.

The budget cannot be raised ahead of time at this gate, because the requirement branch must stay exactly what the pull request merges.

Keep in mind what the review can and cannot tell you. The reviewer reads code and documents; it does not click through your application. Where code has no automated test, the design lists manual steps, and somebody has to run them.

To run the requirement in a [lane](https://github.com/vannt-dev/lane) slot and review the pull request with [reviewproof](https://github.com/vannt-dev/reviewproof) (tests run at the head, every changed file read, one note), follow [the recipe](recipes/lane-reviewproof.md).

## 7. When the run stops

`aiws status REQ-001` always gives the reason. These are the stops you are likely to meet. The operations guide has the complete table in [section 3](https://github.com/vannt-dev/aiws-factory/blob/main/aiws/README.md#3-lifecycle-of-a-requirement).

| What `aiws status` says | What it means | What you do |
| --- | --- | --- |
| `design_approval` / `waiting_human` | The design is ready | Section 4 |
| `pr_approval` / `waiting_human` | The code is ready for a pull request | Section 6 |
| A gate with `waiting for: <role> (<email>)` | The gate needs more people and only part of them approved | The people named approve; section 4 |
| `analysis` / `waiting_human`, blocking questions | The analyst cannot go on without an answer | `aiws answer REQ-001 -m "..."`, then `aiws run` |
| `design_change_requested` | The developer asked a question in `questions.md` | `aiws answer` or `aiws redesign`, then `aiws run` |
| `blocked`, "failed 3 attempts" | A step failed on every attempt it is allowed: three, or two for the review and the knowledge update | Read the reason and the last file in `evidence/runs/`. Fix the cause or revert by hand, then `aiws resume REQ-001` and `aiws run` |
| `blocked`, "budget exceeded" | The AI runs reached the budget | `aiws resume REQ-001` grants one more budget; `--budget 80` sets a new limit |
| `running`, "paused by the AI usage limit" | The AI account reached its usage limit; `aiws run` exited with code 75 | Nothing to approve. Run `aiws run REQ-001` again after the reset time in the message `aiws run REQ-001 --wait` waits and retries by itself, every 15 minutes; `runtime.yaml -> notify` can tell you when a run stops (operations guide, section 5). |

Some errors appear before a run starts:

| Message | What you do |
| --- | --- |
| "Working tree has uncommitted changes outside REQ-001's scope" | Commit or stash those files. The orchestrator must be able to tell its own changes from yours |
| "Source lock is held by REQ-002" | Only one requirement may write source code at a time. Finish and merge the other one. If the lock is stale, `aiws unlock` |
| "The guard hook cannot start" | Run `aiws sync claude`; in a worktree, run `npm ci --omit=dev` in its `aiws/adapters/cli` |
| An approval command refuses to run | It was started inside an AI session. Run it in your own terminal |
| "You have no rights in this project yet: run aiws join ... first" | `aiws join --email you@company.com` (section 1) |
| "'you@company.com' may not run 'approve.design' ..." | Your roles do not allow it; the message names the roles that may and who holds them. `aiws whoami` lists what you may run |

`aiws resume`, like every approval command, asks you to retype the requirement id. Pass `--yes` to skip the question in a script.

## 8. Cost and time

`aiws status` shows the cost of a requirement by phase. The number is the **list-price equivalent** that Claude Code reports. With an API key it is real spend. With a Claude subscription it only counts against the usage limits of your plan.

These are the six demo requirements. They are small features on a small codebase, so treat them as an order of magnitude, not a forecast.

Once a few requirements of your own are done, `aiws estimate` gives their median and range instead of these numbers, and `aiws stats` lists them all with the cost of each phase.

| Requirement | AC → TC | Tasks | AI time | Cost (USD) | Models |
| --- | --- | --- | --- | --- | --- |
| REQ-001 customer phone | 22 → 43 | 5 | 74 min | 32.15 | Opus everywhere |
| REQ-002 edit customer | 14 → 38 | 7 | 90 min | 40.65 | Sonnet for the developer; one fix cycle |
| REQ-003 status change | 10 → 26 | 6 | 69 min | 27.22 | also Sonnet for the knowledge update |
| REQ-004 harden a button | 4 → 10 | 3 | 60 min | 24.92 | also Sonnet for planning |
| REQ-005 filter by status | 5 → 20 | 5 | 86 min | 31.69 | also Fable for the review |
| REQ-006 finish the filter | 6 → 15 | 7 | 61 min | 27.91 | also Sonnet for the test designer; one change request |

From REQ-004 on, the analysis and the design are 55% to 67% of the cost, and the analyst and the architect still run on Opus. Writing the code is the cheap part: 0.3 to 1.4 USD for a task on Sonnet.

What each change of model did on the demo:

| Step | Before | After | Result |
| --- | --- | --- | --- |
| Developer, per task | Opus: 1.7 to 3.1 USD, 2 to 9 min | Sonnet: 0.3 to 1.4 USD, 4 min or less | Every task passed on the first attempt |
| Planning | Opus: 1.9 to 3.6 USD, 3 to 7 min | Sonnet: 0.8 to 1.2 USD, 2 to 4 min | Four plans, each accepted on the first attempt |
| Test designer | Opus: 3.6 to 6.9 USD, 11 to 22 min | Sonnet: 2.34 USD, 9 min | One run; accepted on the first attempt |
| Review | Opus: 4.1 to 5.1 USD, 9 to 15 min | Fable: 3.4 to 4.4 USD, 4 to 6 min | Two runs; no way to tell yet whether it finds more |
| Knowledge update | Opus: 4.5 to 5.1 USD, 10 to 11 min | Sonnet: 1.1 to 2.1 USD, 3 to 7 min | Matched the code in each spot check |

**Since 0.7.0.** REQ-004 was run again on the same workspace with 0.7.0 and its default models (Opus for the analyst, architect and reviewer, Sonnet for the rest), up to the pull request gate: 4.31 USD and 13 minutes of AI time, against 23.78 USD and about an hour before. The analysis and the design took 2.84 USD instead of 16.72, design review included. The documents were about half as long, with the same 5 acceptance criteria and 12 test cases instead of 10, and the 3 tasks passed on the first attempt. Lean runs and the cheaper default models account for most of the difference; one requirement is a sample, not a forecast.

One caution from REQ-002: a cheaper developer once built an alternative the design had rejected. The review caught it, and the fix cycle cost about 7.5 USD, about twice the six developer runs before it together (3.55 USD). Since version 0.3.0 the developer is given the exact build and test commands and runs them itself before it hands a task in, and this has not happened again.

The two controls are in the operations guide, [section 8](https://github.com/vannt-dev/aiws-factory/blob/main/aiws/README.md#8-cost):

- **A budget for each requirement**: `limits.max_cost_usd_per_req` in `aiws/config/policies.yaml`. The demo uses 40.
- **A model for each agent or phase** in `aiws/config/runtime.yaml`. This is the setup of the demo after six requirements:

  ```yaml
  claude:
    models:
      strong-reasoning: opus     # analyst, architect and everything not listed below
      strong-coding: opus
      fast: sonnet
    agent_models:
      developer: sonnet
      test-designer: sonnet
    phase_models:
      planning: sonnet
      review: claude-fable-5-1
      knowledge_update: sonnet
  ```

  Run `aiws sync claude` after you change `agent_models`.

## 9. Questions people ask

**Can the AI approve its own design or merge its own code?**
No. The approval commands refuse to run inside an AI session, a hook blocks the attempt before that, and the pull request is merged by a person on your git host. See [section 4](https://github.com/vannt-dev/aiws-factory/blob/main/aiws/README.md#4-enforcement-four-layers-each-one-still-blocks-if-the-previous-one-is-bypassed) of the operations guide.

**What if an agent changes a file it should not touch?**
After every AI run the orchestrator compares the files with the write scope of the phase. Anything else is reverted and the run counts as failed. In the 79 AI runs of the demo this never had to happen.

**Do I have to watch the run?**
No. It stops by itself at the two gates and when it needs you. `aiws status` tells you where it is.

**Can two requirements run at the same time?**
Their analysis and design can, each in its own worktree. Only one requirement at a time may write source code, from its first task until its pull request is merged.

**Does it work with my language?**
The orchestrator only needs a build command and a test command for each source folder that exit with an error when they fail. See [section 2a](https://github.com/vannt-dev/aiws-factory/blob/main/aiws/README.md#2a-any-language-international-standards) of the operations guide.

**How do I see what an agent was told?**
`aiws prompt REQ-001 design` prints the prompt a phase would get. After a run, `aiws/work/REQ-001/evidence/runs/` holds the prompt, the cost and the changed files of every run.

**How do I know the tests really pass?**
The orchestrator runs the full test suites itself after each task and does not take the AI's word. In CI, `aiws check build` builds and tests the pull request again.

**Can I use another AI tool?**
The default is Claude Code. The Codex CLI can take the phases that need no shell, the review above all: `runtime.yaml → phases: {review: {adapter: codex}}` has the code reviewed by another model than the one that wrote it. Under Codex the limits are its sandbox and diff-scope (there is no guard hook), and the cost of those runs is not known in USD. The agents, skills and rules in `aiws/` are plain Markdown and YAML, so a Gemini adapter can reuse them too; it is not written yet.

**A new release of aiws is out. How do I bring my workspace up to date?**
Update the CLI (`npm install -g aiws-factory`), then run `aiws upgrade` in the workspace, with `--dry-run` first to see what it would do. It brings the kit (`aiws/config`, agents, skills, templates, docs and `AGENTS.md`) to that of the CLI. A file you left as it was installed is replaced. A file you changed, such as your build commands in `policies.yaml`, is kept; when the new release changed that file too, its version is written beside yours as `<file>.aiws-new`, for you to merge by hand and delete. Nothing is committed: review it with `git diff`, commit, then run `aiws sync claude`. The working tree has to be clean before it starts. A workspace made before aiws kept a record of what it installed gets the careful treatment for every file that differs; `--force` takes the kit's version instead.
