import { useState } from "react";
import { api, service, type Skill, type Step, type Ticket, type TicketDetail } from "./api";
import { skillPrompt } from "./logic";
import { Action, Icon, usePoll, useSnow } from "./ui";

export function Skills({ ticket, repo, path, start }: { ticket: Ticket; repo: string; path: string; start: (s: Step) => Promise<unknown> | void }) {
  const { work, saveWork, run, settings } = useSnow();
  const [skills, setSkills] = useState<Skill[]>();
  const [description, setDescription] = useState("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState("");
  usePoll(
    () => {
      if (path) api.listSkills(path).then(setSkills, () => setSkills([]));
    },
    10,
    [path],
  );
  usePoll(() => service<TicketDetail>("ticket.get", { key: ticket.key }).then((t) => setDescription(t.description), () => {}), 3600, [ticket.key]);
  if (settings.ai === "codex") return <p className="quiet">Skills need Claude Code. Choose it in Connections.</p>;
  if (!path) return <p className="quiet">Add a repository in Connections to see its skills.</p>;
  if (!skills) return <p className="quiet">Looking for skills…</p>;
  const saved = work[ticket.key]?.skills ?? {};
  const textOf = (s: Skill) => saved[s.name] ?? skillPrompt(ticket, description);
  const needle = query.trim().toLowerCase();
  const found = skills.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(needle));
  const runSkill = (s: Skill) => start({ name: `/${s.name}`, prompt: `/${s.name} ${textOf(s)}` });
  return (
    <div className="stack skills">
      <input type="search" aria-label="Search skills" placeholder="Search skills" value={query} onChange={(e) => setQuery(e.target.value)} />
      <Action
        kind="small"
        busy="Claude is reading…"
        disabled={!repo || !found.length}
        onClick={() =>
          run(async () => {
            const texts = await service<Record<string, string>>("skills.suggest", {
              key: ticket.key,
              repo,
              skills: found.map(({ name, description }) => ({ name, description })),
            });
            saveWork(ticket.key, { skills: { ...saved, ...texts } });
          })
        }
      >
        Fit to this ticket
      </Action>
      {(["repo", "global"] as const).map((group) => {
        const own = found.filter((s) => s.group === group);
        return (
          own.length > 0 && (
            <div key={group}>
              <div className="line">
                <h3>{group === "repo" ? "This repo" : "Global"}</h3>
                <small>{group === "repo" ? ".claude" : "~/.claude"}</small>
              </div>
              <ul>
                {own.map((s) => (
                  <li key={s.name}>
                    <div className="skill-row">
                      <button type="button" aria-expanded={open === s.name} onClick={() => setOpen(open === s.name ? "" : s.name)}>
                        <code>/{s.name}</code>
                        <small>{s.description}</small>
                      </button>
                      {open !== s.name && (
                        <button type="button" className="btn small" aria-label={`Run /${s.name}`} onClick={() => runSkill(s)}>
                          <Icon name="play" size={14} />
                          Run
                        </button>
                      )}
                    </div>
                    {open === s.name && (
                      <div className="stack">
                        <label>
                          Suggested prompt for this ticket
                          <textarea rows={4} value={textOf(s)} onChange={(e) => saveWork(ticket.key, { skills: { ...saved, [s.name]: e.target.value } })} />
                        </label>
                        <button type="button" className="btn small main" onClick={() => runSkill(s)}>
                          <Icon name="play" size={14} />
                          Run with this prompt
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )
        );
      })}
      {!found.length && <p className="quiet">{skills.length ? "No skill matches. Try another word." : "Claude Code has no skills or commands here yet."}</p>}
    </div>
  );
}
