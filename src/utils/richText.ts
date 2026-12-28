export interface RichSegment {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  sup?: boolean;
  sub?: boolean;
}

/**
 * Safely tokenizes lightweight rich-text markers without using dangerouslySetInnerHTML.
 * Supported syntax: **bold**, *italic*, __underline__, ^superscript^, ~subscript~.
 */
export function parseRichText(input: string): RichSegment[] {
  if (!input) return [];
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|\^[^^]+\^|~[^~]+~)/g;
  const parts = input.split(pattern);
  const segments: RichSegment[] = [];

  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      segments.push({ text: part.slice(2, -2), bold: true });
    } else if (part.startsWith('__') && part.endsWith('__') && part.length > 4) {
      segments.push({ text: part.slice(2, -2), underline: true });
    } else if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      segments.push({ text: part.slice(1, -1), italic: true });
    } else if (part.startsWith('^') && part.endsWith('^') && part.length > 2) {
      segments.push({ text: part.slice(1, -1), sup: true });
    } else if (part.startsWith('~') && part.endsWith('~') && part.length > 2) {
      segments.push({ text: part.slice(1, -1), sub: true });
    } else {
      segments.push({ text: part });
    }
  }
  return segments;
}

export function stripRichMarkers(input: string): string {
  return parseRichText(input)
    .map((s) => s.text)
    .join('');
}
