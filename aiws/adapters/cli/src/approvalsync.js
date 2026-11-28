// Votes from several machines: at a gate that needs several people, `aiws approve` / `aiws reject` first bring
// the branch that holds the votes up to the remote, and push the vote after recording it. Without a remote
// nothing here runs and the vote stays a local commit, as before.
import * as G from './git.js';
import { AiwsError, warn } from './util.js';

/** The remote votes travel through (`runtime.yaml -> pull_request.remote`, default origin), or null. */
export function remoteFor(ws) {
  const name = ws.runtime.pull_request?.remote ?? 'origin';
  return G.remotes(ws.root).includes(name) ? name : null;
}

/** True when `branch` exists on `remote` (fetched into refs/remotes/<remote>/<branch>). */
export function fetchBranch(ws, branch, remote) {
  const res = G.git(ws.root, ['fetch', '-q', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], { allowFail: true });
  return res.status === 0;
}

/**
 * Switches to `branch` and brings it up to its copy on `remote`: creates it from the remote when this machine
 * does not have it, refuses to switch over uncommitted changes, fast-forwards, and refuses a branch that went
 * another way than the remote. Does nothing when the remote does not have the branch.
 */
export function pullBranch(ws, branch, remote) {
  if (!fetchBranch(ws, branch, remote)) return false;
  const remoteRef = `${remote}/${branch}`;
  if (G.currentBranch(ws.root) !== branch) {
    const dirty = G.dirtyFiles(ws.root);
    if (dirty.length) {
      throw new AiwsError(
        `The votes of this gate are on ${branch}, and switching to it needs a clean working tree. Commit or stash:\n  ${dirty.join('\n  ')}`
      );
    }
    if (G.branchExists(ws.root, branch)) G.git(ws.root, ['switch', '-q', branch]);
    else G.git(ws.root, ['switch', '-q', '-c', branch, '--track', remoteRef]);
  }
  if (G.isAncestor(ws.root, remoteRef, 'HEAD')) return true; // up to date, or ahead with commits of its own
  const ff = G.git(ws.root, ['merge', '-q', '--ff-only', remoteRef], { allowFail: true });
  if (ff.status !== 0) {
    throw new AiwsError(
      `${branch} has commits that ${remoteRef} does not have, and the other way round: bring them together ` +
        `(git pull --rebase ${remote} ${branch}) and approve again.`
    );
  }
  return true;
}

/**
 * Pushes the vote just committed on `branch`. A push refused because another vote reached the remote first is
 * rebased onto it and pushed once more; a rebase that conflicts is undone and reported.
 */
export function pushVote(ws, branch, remote, { sign = false } = {}) {
  const push = () => G.git(ws.root, ['push', '-q', '-u', remote, branch], { allowFail: true });
  const first = push();
  if (first.status === 0) return;
  // only a remote that moved on is rebased onto; any other refusal (rights, network) is reported as it is
  if (!/\[rejected\]|non-fast-forward|fetch first/.test(first.stderr + first.stdout)) {
    throw new AiwsError(`Your vote is committed on ${branch} but git push ${remote} ${branch} failed:
${(first.stderr || first.stdout).trim()}`);
  }
  fetchBranch(ws, branch, remote);
  // a signed vote stays signed: the rebase writes the commit again
  const rebase = G.git(ws.root, ['rebase', '-q', ...(sign ? ['--gpg-sign'] : []), `${remote}/${branch}`], { allowFail: true });
  if (rebase.status !== 0) {
    G.git(ws.root, ['rebase', '--abort'], { allowFail: true });
    throw new AiwsError(
      `Your vote is committed on ${branch} but could not be pushed: someone changed the same requirement at the ` +
        `same time (${(rebase.stderr || rebase.stdout).trim().split('\n')[0]}). Run \`aiws status\` after ` +
        `\`git pull --rebase ${remote} ${branch}\`, then push.`
    );
  }
  const again = push();
  if (again.status !== 0) {
    throw new AiwsError(
      `Your vote is committed on ${branch} but git push ${remote} ${branch} failed:\n${(again.stderr || again.stdout).trim()}`
    );
  }
}

/** The push after `aiws run` stops at a gate with several people: a warning, never a failure of the run. */
export function pushForGate(ws, branch) {
  const remote = remoteFor(ws);
  if (!remote) return;
  const res = G.git(ws.root, ['push', '-q', '-u', remote, branch], { allowFail: true });
  if (res.status !== 0) warn(`could not push ${branch} to ${remote} for the other approvers: ${(res.stderr || res.stdout).trim()}`);
}
