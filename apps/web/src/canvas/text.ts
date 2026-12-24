/** Splits text into lines that fit `width`. `measure` returns the width of a string. */
export function wrapText(text: string, width: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const joined = line ? `${line} ${word}` : word;
      if (measure(joined) <= width) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      // A single word wider than the box is broken between characters.
      while (measure(line) > width) {
        const characters = [...line];
        let count = characters.length - 1;
        while (count > 1 && measure(characters.slice(0, count).join("")) > width) count--;
        if (count < 1) break;
        lines.push(characters.slice(0, count).join(""));
        line = characters.slice(count).join("");
      }
    }
    lines.push(line);
  }
  return lines;
}
