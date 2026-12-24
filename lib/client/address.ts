import { useRef } from "react";

/**
 * A page whose filters are in its address writes them there and answers at once; the address catches up a moment
 * later. By then the person may be typing the next search, which must not be overwritten with the one before.
 * This tells the page's own words coming back apart from a real change: a link, Back, or a search from elsewhere.
 *
 * `asked` is what the address says now, as one string.
 */
export function useAddressEcho(asked: string) {
  const written = useRef<string[]>([]);
  return {
    /** Call with what is about to be written. */
    writing(next: string) {
      // Written back to what it already says: whatever was on its way is overtaken, and nothing will come back.
      if (next === asked) written.current = [];
      else written.current.push(next);
    },
    /** Whether the address, now that it changed, only says what the page wrote. Several quick writes can arrive as one. */
    isEcho(): boolean {
      const at = written.current.indexOf(asked);
      written.current = at < 0 ? [] : written.current.slice(at + 1);
      return at >= 0;
    },
  };
}
