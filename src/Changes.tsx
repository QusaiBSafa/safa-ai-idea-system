import { useState } from "react";
import { api, type Against, type Changed, type Worktree } from "./api";
import { parsePatch, sideBySide, type DiffLine, type Side } from "./diff";
import { repoOf } from "./logic";
import { Choice, usePoll, useSafa } from "./ui";

const split = (path: string): [string, string] => {
  const cut = path.lastIndexOf("/");
  return [path.slice(cut + 1), path.slice(0, Math.max(cut, 0))];
};

export function Changes({ tree, changed, against, setAgainst, openInFiles }: {
  tree: Worktree;
  changed?: Changed[];
  against: Against;
  setAgainst: (a: Against) => void;
  openInFiles: (file: string) => void;
}) {
  const { settings } = useSafa();
  const [picked, setPicked] = useState("");
  const [layout, setLayout] = useState<"one" | "two">("one");
  const [patch, setPatch] = useState<{ file: string; text: string }>();
  const current = changed?.find((c) => c.path === picked) ?? changed?.[0];
  const file = current?.path ?? "";
  usePoll(
    () => {
      if (file) api.fileDiff(tree.path, file, against).then((text) => setPatch({ file, text }), (e) => setPatch({ file, text: String(e) }));
    },
    5,
    [tree.path, file, against],
  );
  const base = repoOf(settings.repos, tree.repo)?.base ?? "main";
  const sum = (key: "added" | "removed") => (changed ?? []).reduce((n, c) => n + c[key], 0);
  const text = patch?.file === file ? patch.text : undefined;
  const lines = text === undefined ? [] : parsePatch(text);
  return (
    <div className="pane">
      <section className="list" aria-label="Changed files">
        <div className="head">
          <label>
            Compare with
            <select value={against} onChange={(e) => setAgainst(e.target.value as Against)}>
              <option value="base">{base}, where this branch started</option>
              <option value="commit">The last commit</option>
            </select>
          </label>
          <p className="quiet">
            {!changed
              ? "Looking for changes…"
              : changed.length
                ? `${changed.length} ${changed.length === 1 ? "file" : "files"}, ${sum("added")} lines added, ${sum("removed")} removed`
                : "No files have changed."}
          </p>
        </div>
        {changed?.map((c) => (
          <button key={c.path} type="button" className="row-button" aria-pressed={c.path === file} onClick={() => setPicked(c.path)}>
            <span>
              <b>{split(c.path)[0]}</b>
              <small>{c.binary ? "" : c.removed ? `+${c.added} −${c.removed}` : `+${c.added}`}</small>
            </span>
            <span className="quiet">
              {split(c.path)[1] && <span>{split(c.path)[1]}</span>}
              <span>{c.kind}</span>
            </span>
          </button>
        ))}
      </section>
      <section className="view" aria-label="Differences">
        {current && (
          <header>
            <b>{current.old ? `${current.old} → ${current.path}` : current.path}</b>
            {current.kind !== "Deleted" && (
              <button type="button" className="link" onClick={() => openInFiles(current.path)}>
                Open in Files
              </button>
            )}
            <Choice label="Layout" value={layout} onChange={setLayout} options={[["one", "One column"], ["two", "Side by side"]]} />
          </header>
        )}
        {current && text !== undefined && !lines.length && <p className="empty">{current.binary ? "This is not a text file." : text.startsWith("diff ") || !text ? "Only the name or the permissions changed." : text}</p>}
        {lines.length > 0 && (layout === "one" ? <OneColumn lines={lines} /> : <TwoColumns lines={lines} />)}
        {text?.endsWith("This change is too long to show in full.") && <p className="empty">This change is too long to show in full.</p>}
      </section>
    </div>
  );
}

const OneColumn = ({ lines }: { lines: DiffLine[] }) => (
  <div className="code" tabIndex={0} aria-label="File differences">
    {lines.map((l, i) => (
      <div key={i} className={l.kind}>
        <i>{l.a}</i>
        <i>{l.b}</i>
        <span>{l.text || " "}</span>
      </div>
    ))}
  </div>
);

const Half = ({ side }: { side: Side }) => (
  <div className={side.kind === "none" ? "none-side" : side.kind}>
    <i>{side.n}</i>
    <span>{side.text || " "}</span>
  </div>
);

const TwoColumns = ({ lines }: { lines: DiffLine[] }) => (
  <div className="code two" tabIndex={0} aria-label="File differences, side by side">
    {sideBySide(lines).map((row, i) =>
      "hunk" in row ? (
        <div key={i} className="hunk">
          <i />
          <span>{row.hunk}</span>
        </div>
      ) : (
        <div key={i}>
          <Half side={row.left} />
          <Half side={row.right} />
        </div>
      ),
    )}
  </div>
);
