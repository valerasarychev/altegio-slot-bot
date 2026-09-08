export const SLOT_KEY_RE = /^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/;

export function normalizeSlots(input: unknown, limit = 300): string[] {
  if (!Array.isArray(input)) return [];

  const slots = input
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => SLOT_KEY_RE.test(value));

  return [...new Set(slots)].sort().slice(0, limit);
}

export function parseSnapshot(json: string | null): string[] {
  if (!json) return [];
  try {
    return normalizeSlots(JSON.parse(json));
  } catch {
    return [];
  }
}

export function diffSlots(
  previous: readonly string[],
  current: readonly string[],
  cutoff: string,
): { relevant: string[]; newlyAvailable: string[] } {
  const relevant = normalizeSlots(current).filter((slot) => slot < cutoff);
  const previousSet = new Set(normalizeSlots(previous));
  const newlyAvailable = relevant.filter((slot) => !previousSet.has(slot));
  return { relevant, newlyAvailable };
}

export function minSlot(slots: readonly string[]): string | null {
  return normalizeSlots(slots)[0] ?? null;
}
