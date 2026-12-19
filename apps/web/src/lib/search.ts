/** Debounce delay for free-text search inputs (ms). */
export const SEARCH_DEBOUNCE_MS = 500;

/** Minimum number of characters required before a search request is sent. */
export const MIN_SEARCH_LENGTH = 2;

/** Returns the term to send to the API; shorter terms are treated as empty. */
export function effectiveSearchTerm(debouncedValue: string): string {
  return debouncedValue.length >= MIN_SEARCH_LENGTH ? debouncedValue : '';
}
