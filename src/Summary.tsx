import { useEffect, useState } from "react";
import { service, type Ticket, type TicketDetail, type Work } from "./api";
import { accountName } from "./taskLogic";
import { Icon, useSnow } from "./ui";
import { useWriting } from "./writing";

/** What the ticket is about, in up to 5 lines. Written once and kept with the ticket. */
export function Summary({ ticket }: { ticket: Ticket }) {
  const { work, saveWork, settings, shut, toggle } = useSnow();
  const saved = work[ticket.key]?.summary;
  const ai = accountName(settings.ai);
  const { busy, error, write } = useWriting(`summary ${ticket.key}`, !saved && !shut.summary, async () =>
    saveWork(ticket.key, { summary: await service<NonNullable<Work["summary"]>>("ticket.summary", { key: ticket.key }) }),
  );
  const [version, setVersion] = useState("");
  useEffect(() => {
    service<TicketDetail>("ticket.get", { key: ticket.key }).then((t) => setVersion(t.version), () => {});
  }, [ticket.key, ticket.updated]);
  const changed = !!saved && !!version && saved.version !== version;
  const again = (text: string) => (
    <button type="button" className="link" onClick={write}>
      <Icon name="refresh" size={14} />
      {text}
    </button>
  );
  return (
    <section className={`summary ${shut.summary ? "shut" : ""}`} aria-label="Summary">
      <div className="line">
        <h2>Summary</h2>
        {!shut.summary && saved && !busy && !changed && <small>Written by AI</small>}
        {!shut.summary && saved && !busy && changed && (
          <>
            <span className="chip wait">The ticket changed after this was written</span>
            {again("Update summary")}
          </>
        )}
        <button type="button" className="link end" aria-label={shut.summary ? "Show summary" : "Hide summary"} aria-expanded={!shut.summary} onClick={() => toggle("summary")}>
          {shut.summary ? "Show" : "Hide"}
        </button>
      </div>
      {!shut.summary && (
        <div aria-live="polite">
          {busy && <p className="quiet">{ai} is reading the ticket and its comments…</p>}
          {!busy && error && (
            <p className="line">
              {error} {again("Try again")}
            </p>
          )}
          {!busy && !error && !saved && <p className="line quiet">There is no summary yet. {again("Write it")}</p>}
          {!busy && saved && (
            <ul>
              {saved.lines.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
