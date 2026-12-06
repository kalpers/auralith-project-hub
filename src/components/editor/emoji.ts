/** The emoji list for reactions (Phase 12 D7), ported from the Knowledge Hub. Loaded on first use. */
export type Emoji = { character: string; label: string; names: string[]; tags: string[] };

type Compact = { hexcode: string; label: string; unicode: string; group?: number; tags?: string[] };
let loaded: Promise<Emoji[]> | undefined;

async function load(): Promise<Emoji[]> {
  const [compact, shortcodes] = await Promise.all([
    import("emojibase-data/en/compact.json"),
    import("emojibase-data/en/shortcodes/emojibase.json"),
  ]);
  const codes = shortcodes.default as Record<string, string | string[]>;
  return (
    (compact.default as Compact[])
      // Parts of flags, which aren't emoji by themselves.
      .filter(({ label }) => !label.startsWith("regional indicator"))
      .map(({ hexcode, label, unicode, tags }) => ({
        character: unicode,
        label,
        names: [codes[hexcode] ?? []].flat(),
        tags: tags ?? [],
      }))
  );
}

/** The list is large, so it is fetched when first needed. */
export function loadEmoji(): Promise<Emoji[]> {
  loaded ??= load();
  return loaded;
}

export function searchEmoji(all: Emoji[], query: string, limit: number): Emoji[] {
  const text = query.toLowerCase().replaceAll("_", " ").trim();
  const exact: Emoji[] = [];
  const starts: Emoji[] = [];
  const holds: Emoji[] = [];
  for (const emoji of all) {
    const names = [...emoji.names, emoji.label].map((name) => name.replaceAll("_", " ").toLowerCase());
    if (names.includes(text)) exact.push(emoji);
    else if (names.some((name) => name.startsWith(text))) starts.push(emoji);
    else if ([...names, ...emoji.tags].some((name) => name.includes(text))) holds.push(emoji);
  }
  return [...exact, ...starts, ...holds].slice(0, limit);
}
