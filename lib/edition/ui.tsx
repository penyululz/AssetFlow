import type { ReactNode } from "react";

/**
 * The pages an edition adds. This is the Community side: one person on one computer, so every page is the local one.
 * An edition with shared workspaces replaces this file and returns its own page where it applies.
 */
export async function sharedPage(_page: string, _id?: string): Promise<ReactNode> {
  return null;
}

/** A card on the local Settings page, if the edition can share a workspace. */
export function hostSetup(): ReactNode {
  return null;
}

/** What to show in place of "Page unavailable", if anything. */
export async function sharedNotFound(): Promise<ReactNode> {
  return null;
}

/** Stops a page that belongs only to the local workspace. Here every workspace is local. */
export function localOnly(): void {}

/** Goes to the address an edition uses for this page instead, if it has one. */
export function sharedAddress(_path: string): void {}
