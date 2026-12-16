// SPDX-License-Identifier: Apache-2.0
// Recent searches, kept in localStorage (newest first, no duplicates, capped). Storage can
// be missing, blocked or full, and reading the property can throw: every access is guarded
// and a page without storage simply shows no history.

import { getCurrentUser } from "./auth.js";

export const RECENT_KEY = "filesearch.recent";
export const RECENT_MAX = 8;

const defaultStorage = () => window.localStorage;

/**
 * The key of the current user's list. Each signed-in user has a list of their own, so that a
 * session that ended without a logout does not show theirs to whoever is next; a guest's list
 * is under the plain key. The user name itself is not stored.
 */
function slot(store, base) {
  const user = getCurrentUser();
  const name = user && (user.name || user.username || user.user_id);
  if (!name) return base;
  let hash = 2166136261;
  for (const c of name) hash = Math.imul(hash ^ c.codePointAt(0), 16777619);
  const key = base + ":" + (hash >>> 0).toString(36);
  // Another user's list goes, and one under the plain key becomes this user's.
  for (let i = store.length - 1; i >= 0; i--) {
    const other = store.key(i);
    if (other.startsWith(base + ":") && other !== key) store.removeItem(other);
  }
  const plain = store.getItem(base);
  if (plain !== null) {
    if (store.getItem(key) === null) store.setItem(key, plain);
    store.removeItem(base);
  }
  return key;
}

/** Remove the guest's list and every user's. */
function clearSlots(store, base) {
  for (let i = store.length - 1; i >= 0; i--) {
    const key = store.key(i);
    if (key.startsWith(base + ":")) store.removeItem(key);
  }
  store.removeItem(base);
}

function read(getStorage) {
  try {
    const store = getStorage();
    const raw = store && store.getItem(slot(store, RECENT_KEY));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter(v => typeof v === "string" && v !== "") : [];
  } catch {
    return [];
  }
}

function write(list, getStorage) {
  try {
    const store = getStorage();
    if (!store) return false;
    const key = slot(store, RECENT_KEY);
    if (list.length === 0 && store.removeItem) store.removeItem(key);
    else store.setItem(key, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export function getRecent(getStorage = defaultStorage) {
  return read(getStorage);
}

/** Remember a query; returns the list as stored (empty when nothing could be stored). */
export function pushRecent(query, getStorage = defaultStorage) {
  const q = String(query == null ? "" : query).trim();
  if (q === "") return read(getStorage);
  const list = [q, ...read(getStorage).filter(v => v !== q)].slice(0, RECENT_MAX);
  return write(list, getStorage) ? list : [];
}

export function removeRecent(query, getStorage = defaultStorage) {
  write(read(getStorage).filter(v => v !== query), getStorage);
}

/** Forget the recent searches of the guest and of every user. */
export function clearRecent(getStorage = defaultStorage) {
  try {
    const store = getStorage();
    if (store) clearSlots(store, RECENT_KEY);
  } catch { /* storage unavailable */ }
}
