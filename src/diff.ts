export type DiffLine = { kind: "add" | "del" | "same" | "hunk"; a?: number; b?: number; text: string };
export type Side = { n?: number; text?: string; kind: "add" | "del" | "same" | "none" };
export type Row = { hunk: string } | { left: Side; right: Side };

/** The lines of one file's patch, with their line numbers. Headers are left out. */
export function parsePatch(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  let a = 0;
  let b = 0;
  let inside = false;
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (hunk) {
      [a, b, inside] = [Number(hunk[1]), Number(hunk[2]), true];
      out.push({ kind: "hunk", text: line });
    } else if (line.startsWith("diff --git ")) inside = false;
    else if (!inside || line.startsWith("\\")) continue;
    else if (line.startsWith("+")) out.push({ kind: "add", b: b++, text: line.slice(1) });
    else if (line.startsWith("-")) out.push({ kind: "del", a: a++, text: line.slice(1) });
    else if (line.startsWith(" ")) out.push({ kind: "same", a: a++, b: b++, text: line.slice(1) });
    else out.push({ kind: "hunk", text: line });
  }
  return out;
}

/** Pairs removed lines with the added lines that follow them. */
export function sideBySide(lines: DiffLine[]): Row[] {
  const rows: Row[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const none: Side = { kind: "none" };
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
      const x = dels[i];
      const y = adds[i];
      rows.push({ left: x ? { n: x.a, text: x.text, kind: "del" } : none, right: y ? { n: y.b, text: y.text, kind: "add" } : none });
    }
    dels = [];
    adds = [];
  };
  for (const line of lines) {
    if (line.kind === "del") {
      if (adds.length) flush();
      dels.push(line);
    } else if (line.kind === "add") adds.push(line);
    else {
      flush();
      rows.push(
        line.kind === "hunk"
          ? { hunk: line.text }
          : { left: { n: line.a, text: line.text, kind: "same" }, right: { n: line.b, text: line.text, kind: "same" } },
      );
    }
  }
  flush();
  return rows;
}
