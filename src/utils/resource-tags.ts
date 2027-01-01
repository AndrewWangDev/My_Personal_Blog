export function parseResourceTags(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

export function isValidResourceTagsJson(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string');
  } catch {
    return false;
  }
}

export function shouldValidateResourceTagsInput(
  raw: string,
  initialRaw: string,
  isEditing: boolean,
): boolean {
  if (raw === '') return false;
  if (!isEditing) return true;
  return raw !== initialRaw;
}
