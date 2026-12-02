/** The first letters of a person's first and last names, for an avatar. "?" if there are none. */
export function initialsOf(name: string): string {
  const words = name
    .normalize("NFC")
    .split(/\s+/)
    .map((word) => /[\p{L}\p{N}]\p{M}*/u.exec(word)?.[0])
    .filter((letter) => letter !== undefined);
  const chosen = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return chosen.join("").toUpperCase() || "?";
}
