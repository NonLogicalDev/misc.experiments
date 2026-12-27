export type LogLine = { time?: string; text: string };
export type LogSection = {
  id: string;
  title?: string;
  time?: string;
  kind: "plain" | "normal" | "expanded" | "collapsed";
  lines: LogLine[];
};
const timestamp =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))\s+(.*)$/;
export function parseLine(value: string): LogLine {
  const match = value.match(timestamp);
  return match ? { time: match[1], text: match[2] } : { text: value };
}
/** Markers delimit independent groups; the Buildkite expansion directive affects the preceding group. */
export function parseLog(text: string): LogSection[] {
  const sections: LogSection[] = [];
  let current: LogSection | undefined;
  for (const raw of text.split("\n")) {
    const line = parseLine(raw.replace(/\r$/, ""));
    if (/^\^\^\^\s+\+\+\+(?:\s|$)/.test(line.text)) {
      if (current) current.kind = "expanded";
      continue;
    }
    const marker = line.text.match(/^(---|\+\+\+|~~~)(?:\s+(.*)|\s*)$/);
    if (marker) {
      current = {
        id: "",
        title: marker[2] || "Section",
        time: line.time,
        kind:
          marker[1] === "+++"
            ? "expanded"
            : marker[1] === "~~~"
              ? "collapsed"
              : "normal",
        lines: [],
      };
      sections.push(current);
    } else {
      if (!current) {
        current = { id: "", kind: "plain", lines: [] };
        sections.push(current);
      }
      current.lines.push(line);
    }
  }
  if (sections.at(-1)?.lines.at(-1)?.text === "") sections.at(-1)!.lines.pop();
  // Older tools produced a flat stream. Keep long logs navigable even
  // when no step markers were emitted. Preserve the original line order.
  if (
    sections.length === 1 &&
    sections[0].kind === "plain" &&
    sections[0].lines.length > 50
  ) {
    const lines = sections.pop()!.lines;
    for (let start = 0; start < lines.length; start += 50) {
      sections.push({
        id: "",
        kind: "normal",
        title:
          "Lines " + (start + 1) + "–" + Math.min(lines.length, start + 50),
        lines: lines.slice(start, start + 50),
      });
    }
  }
  // Count repeated labels backwards so loading older data preserves existing IDs.
  const counts = new Map<string, number>();
  for (let i = sections.length - 1; i >= 0; i--) {
    const section = sections[i],
      base = JSON.stringify([section.title, section.time, section.kind]);
    const count = counts.get(base) || 0;
    counts.set(base, count + 1);
    section.id = `${base}:${count}`;
  }
  return sections;
}
export function contentRange(
  value: string | null,
): { start: number; end: number; total: number } | undefined {
  const match = value?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  if (!match) return;
  const start = Number(match[1]),
    end = Number(match[2]),
    total = Number(match[3]);
  return Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    Number.isSafeInteger(total) &&
    start <= end &&
    end < total
    ? { start, end, total }
    : undefined;
}
