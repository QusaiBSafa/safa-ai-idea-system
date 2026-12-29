import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import { api, type Output as Item } from "./api";
import { clock } from "./logic";
import { Action, useSnow } from "./ui";

const keyOf = (o: Item) => `${o.session || o.tree}/${o.file}`;

/** Everything that Claude made for this ticket. `first` is the session to open. */
export function Output({ ticket, items, first, jira = true }: { ticket: string; items: Item[]; first: string; jira?: boolean }) {
  const { run } = useSnow();
  const [picked, setPicked] = useState("");
  const [content, setContent] = useState<Record<string, { at: number; text: string }>>({});
  const [attached, setAttached] = useState<string[]>([]);
  const current = items.find((o) => keyOf(o) === picked) ?? items.find((o) => o.session === first && o.kind === "shot") ?? items.find((o) => o.session === first) ?? items[0];
  // Screenshots are read for their small pictures, a document when it is shown.
  const wanted = items.filter((o) => o.kind === "shot" || o === current).filter((o) => content[keyOf(o)]?.at !== o.at);
  useEffect(() => {
    for (const o of wanted.slice(0, 20)) {
      api.readOutput(ticket, o).then(
        (text) => setContent((c) => ({ ...c, [keyOf(o)]: { at: o.at, text } })),
        (e) => setContent((c) => ({ ...c, [keyOf(o)]: { at: o.at, text: o.kind === "doc" ? String(e) : "" } })),
      );
    }
  }, [ticket, wanted.map((o) => keyOf(o) + o.at).join()]);
  if (!items.length)
    return (
      <div className="none">
        <p>Nothing yet. Plans, reports and screenshots that Claude makes for this ticket are listed here, also when you start Claude in a terminal yourself.</p>
      </div>
    );
  const when = (o: Item) => clock(new Date(o.at).toISOString());
  const row = (o: Item) => (
    <button key={keyOf(o)} type="button" className={`row-button plain ${o.kind === "shot" ? "shot-row" : ""}`} aria-pressed={o === current} onClick={() => setPicked(keyOf(o))}>
      {o.kind === "shot" && content[keyOf(o)]?.text && <img src={content[keyOf(o)].text} alt="" />}
      <b>{o.title}</b>
      <small className="quiet">{when(o)}</small>
    </button>
  );
  const shots = items.filter((o) => o.kind === "shot");
  const docs = items.filter((o) => o.kind === "doc");
  const body = current && content[keyOf(current)]?.text;
  return (
    <div className="pane">
      <section className="list" aria-label="Everything Claude made">
        {shots.length > 0 && <h2>Screenshots</h2>}
        {shots.map(row)}
        {docs.length > 0 && <h2>Plans and documents</h2>}
        {docs.map(row)}
      </section>
      <section className="view preview" aria-label="Preview">
        <header>
          <div>
            <h2>{current.title}</h2>
            <p className="quiet">
              {current.tree ? `${current.file} in the worktree` : `From ${current.from}`}, {when(current)}
            </p>
          </div>
          <Action kind="small" onClick={() => run(() => api.openOutputFolder(ticket, current))}>
            Open folder
          </Action>
          {jira && <Action
            kind="small"
            busy="Adding…"
            disabled={attached.includes(keyOf(current))}
            onClick={() =>
              run(async () => {
                await api.attachOutput(ticket, current);
                setAttached((a) => [...a, keyOf(current)]);
              })
            }
          >
            {attached.includes(keyOf(current)) ? `Added to ${ticket}` : "Add to Jira ticket"}
          </Action>}
        </header>
        {current.kind === "shot" ? (
          <>
            {body && <img className="full" src={body} alt={current.caption || current.title} />}
            {current.caption && <p>{current.caption}</p>}
          </>
        ) : (
          <article>
            <Markdown
              skipHtml
              disallowedElements={["img"]}
              components={{
                a: ({ href, children }) => (
                  <button type="button" className="link" onClick={() => run(() => api.openLink(href ?? ""))}>
                    {children}
                  </button>
                ),
              }}
            >
              {body ?? ""}
            </Markdown>
          </article>
        )}
      </section>
    </div>
  );
}
