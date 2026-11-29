import fs from 'node:fs';
import path from 'node:path';
import { AiwsError, log } from './util.js';
import { Workspace, PKG_ROOT } from './workspace.js';
import * as C from './commands.js';
import { runHook } from './guard.js';

const HELP = `aiws - AI Software Factory orchestrator (V1, Claude Code first)

Usage: aiws <command> [options]        aiws --version | --help

Setup
  aiws init [dir]                      create workspace skeleton (copies the aiws/ kit into a new project)
  aiws upgrade [--dry-run] [--force]   bring the kit of this workspace (config, agents, skills, templates, docs,
                                       AGENTS.md) to this CLI's: files you left alone are replaced, files you
                                       changed are kept, with the kit's version beside them as *.aiws-new when
                                       it changed too (--force replaces those instead); nothing is committed
  aiws detect [--write] [--force]      recognise the stack of each source-* dir (any language) and propose
                                       sides + build/test commands (and the optional api_contract_be for
                                       NestJS/Express/Fastify/Spring); --write merges them into policies.yaml
                                       (--write is human-only, see below)
  aiws sync <claude|codex|opencode|antigravity>
                                       generate what the tool reads of a project from aiws/: its agents, the skills
                                       and the guard hook (claude: CLAUDE.md + .claude/; codex: .codex/, hook with codex.guard_hook;
                                       opencode: .opencode/; antigravity: .agents/). Default: claude
  aiws discover [--branch[=NAME]] [--since[=REV]]
                                       build aiws/knowledge/ from source-* (run once, and after big changes);
                                       --branch commits on a new branch, for a pull request; --since updates
                                       only for the source files changed since REV (default: the last
                                       knowledge commit), and skips the AI run when nothing changed

Requirement lifecycle
  aiws new REQ-001 [--worktree PATH] [--profile NAME] [--from-issue N|URL | --from-doc FILE] [--base BRANCH] [--team T]
                                       create aiws/work/REQ-001 and branch aiws/REQ-001; its pull request goes
                                       into the current branch, or into base_branch of workflow.yaml when the
                                       current one is a local branch without an upstream (a worktree slot's
                                       task branch), or into --base BRANCH; --profile runs it on
                                       aiws/config/workflow.NAME.yaml ("small": one design step, no separate
                                       test designer); --from-issue first writes requirements/REQ-001-*.md from
                                       a GitHub issue (12, owner/repo#12 or its URL; read with gh: title,
                                       a link back, labels, body) and commits it on the current branch;
                                       --from-doc writes it from a Word/PDF/Excel/PowerPoint/HTML document
                                       read with document-reader (installed separately; Python 3);
                                       both are human-only: they refuse inside an AI session
  aiws run REQ-001 [--once] [--wait[=MIN]]
                                       run phases until the next human gate / block / done; exit 75 when the
                                       AI usage limit paused it (run it again once the limit resets, or let
                                       --wait do that every MIN minutes, default 15)
  aiws stop REQ-001                    ask a running \`aiws run\` to stop after its current step
  aiws status [REQ-001]              phase, tasks, recent history, source lock
  aiws stats                           every requirement with its AI runs, time and cost; cost per phase across them
  aiws estimate                        cost and time of the finished requirements, as an order of magnitude for the next
  aiws prompt REQ-001 PHASE [--task T] print the prompt an agent would receive
  aiws drift [REQ-001 ...] [--dry-run]
                                       for finished requirements (all of them when none is named): a fresh,
                                       read-only agent run compares the claims of the design documents with
                                       today's code and writes aiws/work/REQ-001/drift/<date>.md, each claim the
                                       code no longer matches with file:line evidence; exit 1 when drift is
                                       found, 2 when a requirement could not be checked (for CI); --dry-run
                                       prints the prompt and runs nothing
  aiws report REQ-001 [--out FILE]     one HTML page: status, trace, tasks, approvals, runs, cost, documents
                                       (default aiws/work/REQ-001/report.html)
  aiws board [--out FILE]              one read-only HTML page over every requirement: state, what waits for you
                                       and the command to run, pull request, cost, time, last activity, with links
                                       to the reports, refreshed beside it (default aiws/work/board.html); also
                                       lists the requirements of the other git worktrees of the repository, read
                                       only (--this-checkout: this checkout only)
  aiws board --serve [--port N]        the same page live on http://127.0.0.1:4319 (or port N), this computer
                                       only, rendered on every request and reloading every 10 s; Ctrl+C stops it
  aiws board --mine                    only the requirements waiting on you: at a gate (design, pr) your roles
                                       may approve, or at a question you may answer (with --out or --serve too)
  aiws whoami                          your git email, whether you joined, your roles (project-wide and per
                                       team), what you may run and the requirements waiting on you
  aiws remind [--older-than HOURS] [--dry-run]
                                       the requirements that have waited for a person longer than HOURS (default
                                       24): at a gate, at a question or blocked, with how long, who can act (with
                                       roles.yaml: the roles a gate still misses and their people) and the command;
                                       each is sent through runtime.yaml -> notify as the event \`reminder\`,
                                       whatever its \`events\` says. Also reads the other worktrees and the
                                       requirement branches only the remote has (run git fetch first). Changes
                                       nothing, so a scheduled job can run it; exit 1 when something waited
                                       that long; --dry-run lists and sends nothing

Human-only (refuse to run inside an AI session; confirm interactively or pass --yes)
  aiws gate REQ-001                    the decision that waits, as a menu: approve, reject, answer, open the
                                       report or decide later (also offered when \`aiws run\` stops at a gate in
                                       a terminal; --no-menu on run skips it)
  aiws approve REQ-001 design|pr [-m NOTE] [--sign] [--no-merge-check] [--as ROLE] [--final -m REASON]
  aiws reject  REQ-001 design|pr -m FEEDBACK [--sign]
  aiws reject  REQ-001 pr --from-pr[=URL] [-m FEEDBACK]
                                       send the review comments of the draft pull request (inline ones with
                                       file:line, unresolved threads only) to the planner, after -m if given
  aiws answer  REQ-001 -m ANSWER       answer blocking questions / a developer question (design unchanged)
  aiws redesign REQ-001 -m REASON      developer question needs a design change -> back to design
  aiws revise  REQ-001 -m REASON [--sign] [--from-doc FILE]
                                       the text of a requirement changed after its design was approved, or
                                       after it was finished: edit requirements/REQ-001-*.md, then run this.
                                       The revision is recorded (who, when, why, the commit of the earlier
                                       text), the earlier approval no longer counts, analysis and design run
                                       again and the design gate applies again; lists what was derived from
                                       the earlier text and needs a re-check. A finished requirement is
                                       reopened on a new branch aiws/REQ-001-r2. Refuses a draft
  aiws resume  REQ-001 [-m NOTE] [--budget USD]
                                       continue after a block you have fixed, or raise the cost budget
                                       (with --budget also ahead of time, while waiting at a gate before the PR)
  aiws abandon REQ-001 -m REASON       drop a requirement that will not be finished: recorded with the reason,
                                       its source lock released, its branch and work kept; nothing runs it again
  aiws unlock                          release a stale source lock
  aiws assign REQ-001 --team T         move a requirement to another team of aiws/config/roles.yaml
  aiws join [--email E]                a new member's first command when aiws/config/roles.yaml is on: sets the
                                       git email of this repository (with --email), records that you joined on
                                       this machine and shows your roles; until then every command that changes
                                       something refuses (no confirmation asked)
  aiws detect --write [--force]        merge the detected sides and commands into policies.yaml (configuration
                                       people own; no confirmation asked, but refused inside an AI session)

Checks (for CI and debugging)
  aiws trace REQ-001                   AC -> TC -> task -> commit -> test matrix (exit 1 on gaps)
  aiws check diff-scope --req R [--phase P] [--task T] [--base REV]
  aiws check commit-trailer --req R [--range A..B]
  aiws check approvals --req R [--base REV]   roles are read from REV (default: <remote>/<base branch>)
  aiws check roles                     validate aiws/config/roles.yaml and aiws/config/teams/*.yaml
  aiws check api-contract --req R      lint api-contract.yaml and compare it with the backend's OpenAPI document,
                                       and with its code when commands.api_contract_be is set (as the review does)
  aiws check build                     run every <side>_build and <side>_test command of policies.yaml
  aiws guard [--bash] [--from antigravity|codex]
                                       the PreToolUse hook the tools call (reads the tool call as JSON on stdin)
`;

export function version() {
  return JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')).version;
}

const VALUE_FLAGS = new Set([
  '-m',
  '--message',
  '--task',
  '--req',
  '--phase',
  '--base',
  '--range',
  '--worktree',
  '--budget',
  '--out',
  '--profile',
  '--from',
  '--from-issue',
  '--from-doc',
  '--port',
  '--team',
  '--as',
  '--email',
  '--older-than',
]);

export function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (VALUE_FLAGS.has(a)) {
      if (i + 1 >= argv.length) throw new AiwsError(`${a} needs a value`);
      flags[a === '-m' ? 'message' : a.slice(2)] = argv[++i];
    } else if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      flags[k] = v ?? true;
    } else pos.push(a);
  }
  return { pos, flags };
}

export async function main(argv) {
  const { pos, flags } = parseArgs(argv);
  const [cmd, a1, a2] = pos;
  if (!cmd && flags.version) {
    log(version());
    return 0;
  }
  const human = {
    yes: Boolean(flags.yes),
    message: flags.message,
    sign: Boolean(flags.sign),
    fromPr: flags['from-pr'],
    as: flags.as,
    final: Boolean(flags.final),
  };

  switch (cmd) {
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      log(HELP);
      return 0;
    case 'version':
    case '--version':
    case '-v':
      log(version());
      return 0;
    case 'init':
      C.init(a1);
      return 0;
    case 'upgrade':
      C.upgrade({ dryRun: Boolean(flags['dry-run']), force: Boolean(flags.force) });
      return 0;
    case 'sync':
      C.sync(a1 ?? 'claude');
      return 0;
    case 'discover':
      C.discover({ branch: flags.branch, since: flags.since });
      return process.exitCode ?? 0;
    case 'detect':
      C.detect({ write: Boolean(flags.write), force: Boolean(flags.force) });
      return 0;
    case 'new':
      C.newReq(a1, {
        worktree: flags.worktree,
        profile: flags.profile,
        fromIssue: flags['from-issue'],
        fromDoc: flags['from-doc'],
        base: flags.base,
        team: flags.team,
      });
      return 0;
    case 'run':
      await C.run(a1, { once: Boolean(flags.once), wait: flags.wait, menu: !flags['no-menu'] });
      return process.exitCode ?? 0;
    case 'stop':
      C.stop(a1);
      return 0;
    case 'status':
      C.status(a1);
      return 0;
    case 'stats':
      C.stats();
      return 0;
    case 'estimate':
      C.estimate();
      return 0;
    case 'prompt':
      C.prompt(a1, a2, { task: flags.task });
      return 0;
    case 'drift':
      return C.drift(pos.slice(1), { dryRun: Boolean(flags['dry-run']) });
    case 'report':
      C.report(a1, { out: flags.out });
      return 0;
    case 'board':
      await C.board({
        out: flags.out,
        serve: Boolean(flags.serve),
        port: flags.port,
        thisCheckout: Boolean(flags['this-checkout']),
        mine: Boolean(flags.mine),
      });
      return 0;
    case 'whoami':
      C.whoami();
      return 0;
    case 'remind':
      return C.remind({
        olderThan: flags['older-than'],
        dryRun: Boolean(flags['dry-run']),
        thisCheckout: Boolean(flags['this-checkout']),
      });
    case 'join':
      C.join({ email: flags.email });
      return 0;
    case 'gate':
      await C.gate(a1);
      return 0;
    case 'approve':
      await C.approve(a1, a2, { ...human, mergeCheck: !flags['no-merge-check'] });
      return 0;
    case 'reject':
      await C.reject(a1, a2, human);
      return 0;
    case 'answer':
      await C.answer(a1, human);
      return 0;
    case 'redesign':
      await C.redesign(a1, human);
      return 0;
    case 'revise':
      await C.revise(a1, { ...human, fromDoc: flags['from-doc'] });
      return 0;
    case 'resume':
      await C.resume(a1, { ...human, budget: flags.budget });
      return 0;
    case 'assign':
      await C.assign(a1, { ...human, team: flags.team });
      return 0;
    case 'abandon':
      await C.abandon(a1, human);
      return 0;
    case 'unlock':
      await C.unlock(human);
      return 0;
    case 'trace':
      C.trace(a1);
      return process.exitCode ?? 0;
    case 'check':
      if (a1 === 'diff-scope') C.checkDiffScope(flags);
      else if (a1 === 'commit-trailer') C.checkCommitTrailers(flags);
      else if (a1 === 'approvals') C.checkApprovals(flags);
      else if (a1 === 'roles') C.checkRolesCmd();
      else if (a1 === 'build') C.checkBuild();
      else if (a1 === 'api-contract') C.checkApiContractCmd(flags);
      else throw new AiwsError(`Unknown check '${a1}'. Use diff-scope | commit-trailer | approvals | roles | build | api-contract`);
      return process.exitCode ?? 0;
    case 'guard': {
      let ws;
      try {
        ws = Workspace.open();
      } catch {
        return 0; // not an AIWS workspace: nothing to guard
      }
      return runHook(ws, { bash: Boolean(flags.bash), from: typeof flags.from === 'string' ? flags.from : 'claude' });
    }
    case 'where':
      C.where();
      return 0;
    default:
      throw new AiwsError(`Unknown command '${cmd}'. Run \`aiws help\`.`);
  }
}
