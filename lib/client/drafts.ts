"use client";

/**
 * Unsaved form values, kept in memory only (never in browser storage).
 * They survive closing a panel, a failed save and a session expiry. They are
 * cleared when the form saves, when the user discards them, on sign-out, and
 * when a different user signs in.
 */
const drafts = new Map<string, unknown>();
const listeners = new Set<() => void>();

const key = (userId: string, form: string) => `${userId}|${form}`;
const notify = () => listeners.forEach((listener) => listener());

export function getDraft<T>(userId: string, form: string): T | undefined {
  return drafts.get(key(userId, form)) as T | undefined;
}
export function setDraft<T>(userId: string, form: string, value: T) {
  drafts.set(key(userId, form), value);
  notify();
}
export function clearDraft(userId: string, form: string) {
  if (drafts.delete(key(userId, form))) notify();
}
let generation = 0;
export const draftGeneration = () => generation;
export function clearAllDrafts() {
  generation++;
  drafts.clear();
  notify();
}
export const hasDrafts = () => drafts.size > 0;
export function onDrafts(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
