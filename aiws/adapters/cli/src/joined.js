// Who has run `aiws join` on this machine: `<git common dir>/aiws/joined.json`, an array of { email, at }.
// Kept outside the working tree, so every worktree of the repository shares it and nothing is committed.
import fs from 'node:fs';
import path from 'node:path';
import { nowIso } from './util.js';
import * as G from './git.js';

const norm = (email) =>
  String(email ?? '')
    .trim()
    .toLowerCase();

/** The joined.json of the repository of `root`, or null outside a git repository. */
export function joinedFile(root) {
  if (!G.isRepo(root)) return null;
  return path.join(G.commonDir(root), 'aiws', 'joined.json');
}

/** Every { email, at } recorded; empty when the file is missing or unreadable. */
export function listJoined(root) {
  const file = joinedFile(root);
  if (!file || !fs.existsSync(file)) return [];
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(list) ? list.filter((e) => e && typeof e.email === 'string') : [];
  } catch {
    return [];
  }
}

/** The record of `email`, or null when it has not joined on this machine. */
export function joinedEntry(root, email) {
  const e = norm(email);
  return (e && listJoined(root).find((j) => norm(j.email) === e)) || null;
}

export function hasJoined(root, email) {
  return Boolean(joinedEntry(root, email));
}

/** Records `email` (lower-case) as joined; an email already there keeps its first date. Returns its record. */
export function recordJoined(root, email) {
  const e = norm(email);
  const known = joinedEntry(root, e);
  if (known) return known;
  const file = joinedFile(root);
  const entry = { email: e, at: nowIso() };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([...listJoined(root), entry], null, 2) + '\n');
  return entry;
}
