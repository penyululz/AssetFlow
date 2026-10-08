"use client";

import { useEffect, useState } from "react";
import { read } from "./api";
import type { RefOption } from "./types";

export type Classification = { groups: RefOption[]; categories: RefOption[]; types: RefOption[] };

let cache: Promise<Classification> | null = null;

/** Drops the remembered product hierarchy, after an administrator changes it. */
export function forgetClassification() {
  cache = null;
}

/**
 * The product hierarchy for selectors, fetched once per page and shared.
 * It is a convenience read: if it fails, forms still save and the selectors simply stay empty.
 */
export function useClassification(): Classification | null {
  const [value, setValue] = useState<Classification | null>(null);
  useEffect(() => {
    let cancelled = false;
    cache ??= read<{ options: RefOption[] }>("/api/reference?field=product_group,product_category,product_type&archived=1", { timeoutMs: 8_000 }).then((result) => ({
      groups: result.options.filter((option) => option.field === "product_group"),
      categories: result.options.filter((option) => option.field === "product_category"),
      types: result.options.filter((option) => option.field === "product_type"),
    }));
    cache.then((result) => !cancelled && setValue(result)).catch(() => (cache = null));
    return () => {
      cancelled = true;
    };
  }, []);
  return value;
}