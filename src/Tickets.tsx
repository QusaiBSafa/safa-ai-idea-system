import { useState } from "react";
import { service, type Ticket } from "./api";
import { clock, nextFor, openTree, prFor, prLabel } from "./logic";
import { useSessions } from "./terminals";
import { Action, Icon, useSnow } from "./ui";

export function Tickets() {
  const { state, trees, work, go, connected, run } = useSnow();
  const [asking, setAsking] = useState(false);
  // The tickets that were listed before the last refresh, to mark the new ones.
  const [before, setBefore] = useState<Set<string>>();
  const added = before ? state.tickets.filter((t) => !before.has(t.key)).map((t) => t.key) : [];
  const refresh = async () => {
    const known = new Set(state.tickets.map((t) => t.key));
    setAsking(true);
    setBefore(undefined);
    await run(async () => {
      await service("tickets.refresh");
      setBefore(known);
    });
    setAsking(false);
  };
  const updated = asking
    ? "Asking Jira…"
    : before
      ? `Updated just now.${added.length ? ` ${added.length} new ${added.length === 1 ? "ticket" : "tickets"}.` : ""}`
      : clock(state.ticketsAt || state.lastSync) && `Updated at ${clock(state.ticketsAt || state.lastSync)}.`;
  const sessions = useSessions();
  const [filter, setFilter] = useState("All");
  const [search, setSearch] = useState("");
  const rows = state.tickets.map((t) => {
    const pr = prFor(state.prs, t.key);
    const tree = openTree(trees, t.key, work[t.key]);
    return { t, pr: prLabel(pr), tree, closed: work[t.key]?.closed, busy: sessions.some((s) => s.place === tree?.path && !s.closed), next: nextFor(t, state.items, pr, tree) };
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
          <p aria-live="polite">Assigned to you in Jira. {updated}</p>
        </div>
        <label className="search">
          Search tickets
          <input type="search" placeholder="Key or title" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <Action busy="Refreshing…" disabled={!connected.includes("jira")} onClick={refresh}>
          <Icon name="refresh" />
          Refresh
        </Action>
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
            {shown.map(({ t, pr, tree, closed, busy, next }) => (
              <tr key={t.key} className={added.includes(t.key) ? "fresh" : ""}>
                <th scope="row">
                  <button type="button" onClick={() => go({ name: "ticket", key: t.key })}>
                    <code>{t.key}</code>
                    <b>{t.title}</b>
                  </button>
                </th>
                <td>{t.status}</td>
                <td>{tree ? (busy ? "Open, terminal running" : "Open") : <span className="quiet">{closed ? "Closed" : "None"}</span>}</td>
                <td>
                  <span className={pr.tone ? `chip ${pr.tone}` : "quiet"}>{pr.text}</span>
                </td>
                <td>{added.includes(t.key) ? <b>New</b> : next ? <b>{next}</b> : <span className="quiet">Nothing</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && (
          <p className="none">
            {!connected.includes("jira") ? (
              <>
                Connect Jira to see your tickets.{" "}
                <button type="button" className="link" onClick={() => go({ name: "settings", part: "tools" })}>
                  Open Settings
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
