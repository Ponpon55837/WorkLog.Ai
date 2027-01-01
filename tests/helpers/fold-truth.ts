/** U+FF01 to U+FF5E and the space of that width, U+3000: what Unicode calls the wide form of an ASCII character. */
const WIDE = /^[\uff01-\uff5e\u3000]$/;

/**
 * The text as a search reads it, told apart from the product's fold by its writing: one character at a time, so that no
 * letter depends on its neighbours, a wide character by what Unicode says it is, and every sigma as one.
 */
export const foldedCharacters = (text: string): string =>
  Array.from(text, (character) => {
    const plain = WIDE.test(character) ? character.normalize("NFKC") : character;
    return "Σς".includes(plain) ? "σ" : plain.toLowerCase();
  }).join("");
