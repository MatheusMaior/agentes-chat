/** Families that draw every character, each at its own width. */
const OTHERS = ["serif", "monospace"];

/**
 * The characters of `sample` a loaded font has, in their order. A browser draws a missing one from the next family in
 * the list and says nothing of it: one whose width changes with that family isn't the font's.
 */
export function ownLetters(family: string, sample: string): string {
  const pen = document.createElement("canvas").getContext("2d");
  if (!pen) return sample;
  const letters = [...sample];
  const [some, others] = OTHERS.map((other) => {
    pen.font = `100px "${family}", ${other}`;
    return letters.map((letter) => pen.measureText(letter).width);
  });
  return letters
    .filter((letter, i) => letter === " " || some?.[i] === others?.[i])
    .join("")
    .trim();
}
