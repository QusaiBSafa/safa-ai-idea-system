import { useEffect, useMemo, useRef, useState } from "react";
import { api, type Changed, type Found, type Worktree } from "./api";
import { outline } from "./outline";
import { Action, Icon, usePoll, useSafa } from "./ui";

export type Spot = { file: string; line: number };
type Node = { name: string; path: string; folder: boolean; depth: number };

/** The rows that are showing: folders first, and only what open folders hold. */
function rows(files: string[], open: Set<string>): Node[] {
  type Dir = { dirs: Map<string, Dir>; files: string[] };
  const root: Dir = { dirs: new Map(), files: [] };
  for (const file of files) {
    const parts = file.split("/");
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      if (!dir.dirs.has(part)) dir.dirs.set(part, { dirs: new Map(), files: [] });
      dir = dir.dirs.get(part)!;
    }
    dir.files.push(parts.at(-1)!);
  }
  const out: Node[] = [];
  const walk = (dir: Dir, prefix: string, depth: number) => {
    for (const [name, child] of [...dir.dirs].sort(([a], [b]) => a.localeCompare(b))) {
      const path = prefix + name;
      out.push({ name, path, folder: true, depth });
      if (open.has(path)) walk(child, path + "/", depth + 1);
    }
    for (const name of dir.files.sort((a, b) => a.localeCompare(b))) out.push({ name, path: prefix + name, folder: false, depth });
  };
  walk(root, "", 0);
  return out;
}

const foldersOf = (file: string) => file.split("/").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join("/"));

export function Files({ tree, changed, spot, setSpot }: { tree: Worktree; changed: Changed[]; spot: Spot; setSpot: (s: Spot) => void }) {
  const { run } = useSafa();
  const [files, setFiles] = useState<string[]>([]);
  const [open, setOpen] = useState(() => new Set(foldersOf(spot.file)));
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const [source, setSource] = useState<{ file: string; text?: string; problem?: string }>();
  const marked = useRef<HTMLDivElement>(null);
  const marks = new Map(changed.map((c) => [c.path, c.kind[0] === "C" ? "M" : c.kind[0]]));
  usePoll(() => api.listFiles(tree.path).then(setFiles, () => setFiles([])), 5, [tree.path]);
  const { file, line } = spot;
  usePoll(
    () => {
      if (file) api.readFile(tree.path, file).then((text) => setSource({ file, text }), (e) => setSource({ file, problem: String(e) }));
    },
    5,
    [tree.path, file],
  );
  useEffect(() => {
    setFound([]);
    if (!query.trim()) return;
    let stale = false;
    const timer = setTimeout(() => api.findSymbols(tree.path, query).then((f) => stale || setFound(f), () => {}), 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [tree.path, query]);
  const shown = source?.file === file ? source : undefined;
  const loaded = shown?.text !== undefined;
  useEffect(() => marked.current?.scrollIntoView?.({ block: "center" }), [file, line, loaded]);
  const names = useMemo(() => outline(file, shown?.text ?? ""), [file, shown?.text]);
  const lines = shown?.text?.replace(/\n$/, "").split("\n") ?? [];
  const needle = query.trim().toLowerCase();
  const matches = needle ? files.filter((f) => f.split("/").at(-1)!.toLowerCase().includes(needle)).slice(0, 100) : [];
  const toggle = (path: string) => setOpen((o) => new Set(o.has(path) ? [...o].filter((p) => p !== path) : [...o, path]));
  const item = (path: string, label: string, depth: number, at = 0) => (
    <button key={`${path}:${at}`} type="button" aria-pressed={!needle && path === file} style={{ paddingLeft: 10 + depth * 16 }} onClick={() => setSpot({ file: path, line: at })}>
      <span>{label}</span>
      {marks.has(path) && <span className="mark">{marks.get(path)}</span>}
    </button>
  );
  return (
    <div className="pane">
      <section className="list" aria-label="Project files">
        <div className="head">
          <input type="search" aria-label="Find a file, class or function" placeholder="Find a file, class or function" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="files">
          {needle ? (
            <>
              {matches.map((f) => item(f, f, 0))}
              {found.map((f) => item(f.path, `${f.text}  ·  ${f.path}:${f.line}`, 0, f.line))}
              {!matches.length && !found.length && <p>Nothing matches in this worktree.</p>}
            </>
          ) : (
            rows(files, open).map((n) =>
              n.folder ? (
                <button key={n.path + "/"} type="button" aria-expanded={open.has(n.path)} style={{ paddingLeft: 10 + n.depth * 16 }} onClick={() => toggle(n.path)}>
                  <span aria-hidden="true">{open.has(n.path) ? "▾" : "▸"}</span>
                  <span>{n.name}</span>
                </button>
              ) : (
                item(n.path, n.name, n.depth)
              ),
            )
          )}
        </div>
      </section>
      <section className="view" aria-label="File">
        {!file && <p className="empty">Choose a file to read it.</p>}
        {file && (
          <header>
            <b>{file}</b>
            <Action kind="small" onClick={() => run(() => api.openInEditor(tree.path, file))}>
              <Icon name="out" size={15} />
              Open in your editor
            </Action>
          </header>
        )}
        {file && shown?.problem && <p className="empty">{shown.problem}</p>}
        {loaded && (
          <div className="code" tabIndex={0} aria-label="File contents">
            {lines.map((l, i) => (
              <div key={i} className={i + 1 === line ? "found" : ""} ref={i + 1 === line ? marked : undefined}>
                <i>{i + 1}</i>
                <span>{l || " "}</span>
              </div>
            ))}
          </div>
        )}
      </section>
      <section className="side-list" aria-label="In this file">
        <h2>In this file</h2>
        {names.map((n) => (
          <button key={n.line} type="button" aria-pressed={n.line === line} style={{ paddingLeft: 8 + n.depth * 16 }} onClick={() => setSpot({ file, line: n.line })}>
            <code>{n.name}</code>
            <span className="quiet">{n.kind}</span>
          </button>
        ))}
        {!names.length && <p className="quiet">This file has no classes or functions.</p>}
      </section>
    </div>
  );
}
