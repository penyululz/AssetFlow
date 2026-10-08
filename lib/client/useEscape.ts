"use client";

import { useEffect, useRef } from "react";

/**
 * Closes a side panel on Escape wherever the keyboard focus happens to be.
 * A modal dialog that is open on top (sign-in, conflict, command palette) keeps Escape for itself.
 */
export function useEscape(onEscape: () => void, active = true) {
  const handler = useRef(onEscape);
  handler.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      handler.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active]);
}