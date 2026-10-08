/** What is stored and shown: the typed spelling with tidy spacing. */
export function tidyName(input: string): string {
  return input.trim().replace(/\s+/g, " ");
}

/** What names are matched on: case and spacing do not make a different name. */
export function normalizeName(input: string): string {
  return tidyName(input).toLowerCase();
}
