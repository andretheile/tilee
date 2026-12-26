// An answer as one would read it to somebody: its sentences, without what only the eye can use.

import { parseMarkdown, type Block, type Inline } from '../../parts/markdown.ts';

/** Longer parts are given to the device's voice in pieces: some browsers stop in the middle of a long one. */
const LONGEST = 220;

function inline(pieces: readonly Inline[]): string {
  return pieces
    .map((piece) => {
      switch (piece.kind) {
        case 'text':
        case 'code':
          return piece.text;
        case 'break':
          return ' ';
        case 'link': {
          const words = inline(piece.children);
          // A bare address says nothing; the words of a link do.
          return /^(?:https?:\/\/|www\.)/.test(words) ? piece.host.replace(/^www\./, '') : words;
        }
        default:
          return inline(piece.children);
      }
    })
    .join('');
}

function parts(blocks: readonly Block[]): string[] {
  return blocks.flatMap((block) => {
    switch (block.kind) {
      case 'paragraph':
      case 'heading':
        return [inline(block.children)];
      case 'quote':
        return parts(block.children);
      case 'list':
        return block.items.flatMap((item) => parts(item.children));
      default:
        // A table, code and a line are for the eye.
        return [];
    }
  });
}

/** What of it is read aloud, sentence by sentence. */
export function spokenText(markdown: string): string[] {
  return parts(parseMarkdown(markdown)).flatMap((part) => {
    const text = part
      .replace(/[\p{Extended_Pictographic}\u{fe0f}\u{200d}]/gu, '')
      .replace(/\s*(?:→|->)\s*/g, ', ')
      .replace(/\s+/g, ' ')
      .replace(/ (?=[,.:;!?])/g, '')
      .trim();
    if (!/[\p{L}\p{N}]/u.test(text)) return [];
    // A list's item without a full stop gets the pause of one.
    return sentences(/[.!?:;…]["”“')\]]*$/.test(text) ? text : `${text}.`);
  });
}

function sentences(text: string): string[] {
  const all = [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)].map(({ segment }) => segment.trim()).filter(Boolean);
  return all.flatMap((sentence) => {
    const pieces: string[] = [];
    let rest = sentence;
    while (rest.length > LONGEST) {
      const within = rest.slice(0, LONGEST);
      const at = Math.max(within.lastIndexOf(', '), within.lastIndexOf('; '), within.lastIndexOf(': ')) + 1 || within.lastIndexOf(' ') || LONGEST;
      pieces.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    return [...pieces, rest];
  });
}
