import { useState } from "react";
import type { Ticket } from "./api";
import { clock, nextFor, prFor, prLabel, worktreeFor } from "./logic";
import { useSessions } from "./terminals";
import { useSafa } from "./ui";

export function Tickets() {
  const { state, trees, work, go, connected } = useSafa();
  const sessions = useSessions();
  const [filter, setFilter] = useState("All");
  const [search, setSearch] = useState("");
  const rows = state.tickets.map((t) => {
    const pr = prFor(state.prs, t.key);
    const tree = worktreeFor(trees, t.key, work[t.key]?.path);
    return { t, pr: prLabel(pr), tree, busy: sessions.some((s) => s.path === tree?.path && !s.closed), next: nextFor(t, state.items, pr, tree) };
  });
  type Row = (typeof rows)[number];
  const filters: [string, (r: Row) => boolean][] = [
    ["All", () => true],
    ...[...new Set(state.tickets.map((t: Ticket) => t.status))].map((s): [string, (r: Row) => boolean] => [s, (r) => r.t.status === s]),
    ["Needs me", (r) => r.next !== ""],
  ];
  const test = filters.find(([n]) => n === filter)?.[1] ?? (() => true);
  const shown = rows.filter((r) => test(r) && `${r.t.key} ${r.t.title}`.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <>
      <header className="top plain">
        <div>
          <h1>Your tickets</h1>
          <p>Assigned to you in Jira. {clock(state.lastSync) && `Updated at ${clock(state.lastSync)}.`}</p>
        </div>
        <label className="search">
          Search tickets
          <input type="search" placeholder="Key or title" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </header>
      <div className="filters">
        {filters.map(([name, f]) => (
          <button key={name} type="button" aria-pressed={name === filter} onClick={() => setFilter(name)}>
            {name} {rows.filter(f).length}
          </button>
        ))}
      </div>
      <div className="table">
        <table>
          <thead>
            <tr>
              <th scope="col">Ticket</th>
              <th scope="col">Jira status</th>
              <th scope="col">Worktree</th>
              <th scope="col">Pull request</th>
              <th scope="col">Next for you</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ t, pr, tree, busy, next }) => (
              <tr key={t.key}>
                <th scope="row">
                  <button type="button" onClick={() => go({ name: "ticket", key: t.key })}>
                    <code>{t.key}</code>
                    <b>{t.title}</b>
                  </button>
                </th>
                <td>{t.status}</td>
                <td>{tree ? (busy ? "Open, terminal running" : "Open") : <span className="quiet">None</span>}</td>
                <td>
                  <span className={pr.tone ? `chip ${pr.tone}` : "quiet"}>{pr.text}</span>
                </td>
                <td>{next ? <b>{next}</b> : <span className="quiet">Nothing</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && (
          <p className="none">
            {!connected.includes("jira") ? (
              <>
                Connect Jira to see your tickets.{" "}
                <button type="button" className="link" onClick={() => go({ name: "connect" })}>
                  Open Connections
                </button>
              </>
            ) : rows.length === 0 ? (
              "No open tickets are assigned to you."
            ) : (
              "No tickets match. Clear the search or choose another filter."
            )}
          </p>
        )}
      </div>
    </>
  );
}
