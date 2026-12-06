/**
 * The emoji reactions may use (Phase 12 D7): `emojibase-data`'s list, without parts of flags. Ported
 * from the Knowledge Hub's reactions. Loaded on first use; the list is large.
 */
let known: Promise<Set<string>> | undefined;

async function loadKnown(): Promise<Set<string>> {
  const { default: compact } = await import("emojibase-data/en/compact.json");
  return new Set(
    (compact as { label: string; unicode: string }[])
      .filter(({ label }) => !label.startsWith("regional indicator"))
      .map(({ unicode }) => unicode),
  );
}

export async function isKnownEmoji(value: string): Promise<boolean> {
  known ??= loadKnown();
  return (await known).has(value);
}
