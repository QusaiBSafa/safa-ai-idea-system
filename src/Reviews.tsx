import { useEffect, useRef, useState } from "react";
import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { api, service, type PullRequest, type Review, type ReviewOptions } from "./api";
import { ago, checkText, folderOf, prKey, readText, repoKey, reviewChip, reviewText, settingsSummary, shortPath, toReview, verdictText } from "./logic";
import { CheckErrors } from "./CatchUp";
import { Action, Choice, Icon, useSnow } from "./ui";

const hostName = (p: PullRequest) => (p.host === "github" ? "GitHub" : "Bitbucket");
const short = (p: PullRequest) => p.repo.split("/").at(-1);

export function Reviews() {
  const { state, run, settings, go } = useSnow();
  const [picked, setPicked] = useState("");
  const list = toReview(state);
  const current = list.find((p) => prKey(p) === picked) ?? list[0];
  const waiting = list.filter((p) => p.reviewWanted).length;
  return (
    <>
      <header className="top">
        <div>
          <h1>{waiting === 0 ? "No pull requests need your review" : waiting === 1 ? "1 pull request needs your review" : `${waiting} pull requests need your review`}</h1>
          <p>{state.syncing ? "Checking now…" : checkText(state.lastSync, state.nextSync)}</p>
        </div>
        <div className="line">
          <button type="button" className="btn" onClick={() => go({ name: "auto" })}>
            Auto review is {settings.autoReview.on ? "on" : "off"}
          </button>
          <Action busy="Checking…" disabled={state.syncing} onClick={() => run(() => service("sync"))}>
            <Icon name="refresh" />
            Check now
          </Action>
        </div>
      </header>
      <CheckErrors />
      <div className="split reviews">
        <section className="items" aria-label="Pull requests">
          {list.length > 0 && <h2>Waiting for you</h2>}
          {list.map((p) => (
            <button key={prKey(p)} type="button" className="item" aria-pressed={p === current} onClick={() => setPicked(prKey(p))}>
              <span>
                <b>{p.author}</b>
                <small>
                  {hostName(p)}, {short(p)} #{p.number}
                </small>
                <time>{ago(p.updated)}</time>
              </span>
              <span>{p.title}</span>
              {reviewChip(state.reviews[prKey(p)]) && (
                <span>
                  <span className="chip busy">{reviewChip(state.reviews[prKey(p)])}</span>
                </span>
              )}
            </button>
          ))}
          {!list.length && <p className="none">Pull requests that ask for your review are listed here after a check. On GitHub, Snow looks only in the repositories that you added in Settings.</p>}
        </section>
        {current ? <One key={prKey(current)} pr={current} review={state.reviews[prKey(current)]} /> : <section className="detail empty" />}
      </div>
    </>
  );
}

function One({ pr, review }: { pr: PullRequest; review?: Review }) {
  const { settings, saveSettings, run, reload } = useSnow();
  const [options, setOptions] = useState<ReviewOptions>(settings.review);
  const [open, setOpen] = useState(false);
  const [keep, setKeep] = useState(false);
  const [skip, setSkip] = useState<number[]>([]);
  const codex = settings.ai === "codex";
  const ai = codex ? "ChatGPT" : "Claude";
  const id = prKey(pr);
  const folder = folderOf(settings, pr);
  const setFolder = (path: string) => saveSettings({ reviewFolders: { ...settings.reviewFolders, [repoKey(pr)]: path } });
  const choose = () =>
    run(async () => {
      const path = await pickFolder({ directory: true, title: `Choose the folder of ${short(pr)}` });
      if (!path) return;
      const added = await api.addRepo(path);
      await reload();
      setFolder(added.path);
    });
  const set = (change: Partial<ReviewOptions>) => setOptions((o) => ({ ...o, ...change }));
  const start = () =>
    run(async () => {
      if (keep) {
        await api.setReview(options);
        saveSettings({ review: options });
      }
      setSkip([]);
      await service("review.start", { id, options, folder });
      setOpen(false);
    });
  const ready = review?.status === "ready" ? review : undefined;
  const chosen = ready ? ready.findings.map((f, i) => (f.posted || skip.includes(i) ? -1 : i)).filter((i) => i >= 0) : [];
  const posted = !!ready?.findings.some((f) => f.posted);
  const builds = { passed: "Build passed.", failed: "Build failed.", running: "Build running.", none: "No builds." };
  return (
    <section className="detail" aria-label="Pull request">
      <div className={`folder-bar ${folder ? "" : "missing"}`}>
        {folder ? (
          <>
            <label htmlFor="folder">
              <Icon name="folder" size={16} />
              Folder
            </label>
            <select id="folder" className="mono" value={folder} disabled={review?.status === "busy"} onChange={(e) => (e.target.value === "other" ? choose() : setFolder(e.target.value))}>
              {[...new Set([...settings.repos.map((r) => r.path), folder])].map((p) => (
                <option key={p} value={p}>
                  {shortPath(p)}
                </option>
              ))}
              <option value="other">Choose another folder…</option>
            </select>
            <small>{ai} can read all the code in it.</small>
          </>
        ) : (
          <>
            <div>
              <b>Snow does not know the folder of {short(pr)}</b>
              <p>Choose it, so that {ai} can read all the code and not only the changes.</p>
            </div>
            <button type="button" className="btn small" onClick={choose}>
              Choose folder
            </button>
          </>
        )}
      </div>
      <div className="stack">
        <div className="line">
          <span className="chip plain">{hostName(pr)}</span>
          <small>
            {short(pr)} #{pr.number}
            {pr.draft ? ", draft" : ""}
          </small>
          <button type="button" className="link end" onClick={() => run(() => api.openLink(pr.url))}>
            <Icon name="out" size={15} />
            Open in {hostName(pr)}
          </button>
        </div>
        <h2>{pr.title}</h2>
        <p className="quiet">
          By {pr.author}. {pr.files > 0 && `+${pr.added} −${pr.removed} in ${pr.files} ${pr.files === 1 ? "file" : "files"}. `}{builds[pr.build]} From {pr.branch} into {pr.base}.
        </p>
      </div>
      {!ready && review?.status !== "busy" && (
        <>
          {review?.status === "failed" && <p role="alert">{review.error}</p>}
          <div className="review-form">
            <div className="line">
              <div>
                <b>Review with {ai}</b>
                <p>{settingsSummary(options, codex)}</p>
                {folder && <p>Snow first fetches {pr.branch} with git, then {ai} reviews it. Your own branch and open files stay as they are.</p>}
              </div>
              <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? "Hide settings" : "Change settings"}
              </button>
              <Action kind={folder ? "main" : ""} busy="Starting…" onClick={start}>
                {!folder ? "Review the changes only" : review ? "Review again" : "Review"}
              </Action>
            </div>
            {open && (
              <div className="stack">
                <div className="fields-row">
                  {!codex && (
                    <>
                      <label>
                        Model
                        <select value={options.model} onChange={(e) => set({ model: e.target.value })}>
                          <option value="sonnet">Sonnet</option>
                          <option value="opus">Opus</option>
                          <option value="haiku">Haiku</option>
                        </select>
                      </label>
                      <div className="field">
                        Effort
                        <Choice label="Effort" value={options.effort} onChange={(effort) => set({ effort })} options={[["low", "Low"], ["medium", "Medium"], ["high", "High"]]} />
                      </div>
                    </>
                  )}
                  <div className="field">
                    Show the review as
                    <Choice label="Show the review as" value={options.show} onChange={(show) => set({ show })} options={[["terminal", "Summary in the terminal"], ["comments", "Comments for the pull request"]]} />
                  </div>
                </div>
                <label>
                  Prompt
                  <textarea rows={4} value={options.prompt} onChange={(e) => set({ prompt: e.target.value })} />
                </label>
                <label className="tick">
                  <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
                  Use these settings for my next reviews too
                </label>
              </div>
            )}
          </div>
        </>
      )}
      {review?.status === "busy" && (
        <div className="terminal-talk" aria-live="polite">
          {review.folder && (
            <pre>
              <span className="dir">{shortPath(review.folder)}</span> $ git fetch origin {pr.branch}
              {review.head && `\n${readText(pr, review)}`}
            </pre>
          )}
          <p className="note">{!review.folder ? `${ai} is reading the changes…` : review.head ? `${ai} is reading the changes and the code around them…` : "Getting the newest code…"}</p>
        </div>
      )}
      {ready && (
        <>
          {ready.as === "terminal" ? (
            <Talk id={id} text={[readText(pr, ready), reviewText(pr, ready)].filter(Boolean).join("\n\n")} review={ready} name={ai} />
          ) : (
            <div className="stack">
              <div className="line">
                <h3>{posted && !chosen.length ? "Comments posted" : ready.findings.length ? "Comments ready to post" : "No comments"}</h3>
                <small>{!ready.findings.length ? "No problems were found." : ready.findings.some((f) => !f.posted) ? "Untick the ones you do not want." : ""}</small>
              </div>
              {readText(pr, ready) && <p className="quiet">{readText(pr, ready)}</p>}
              <p>{ready.summary}</p>
              {ready.cut && <p className="quiet">The change was too long to read in full.</p>}
              <ul className="drafts">
                {ready.findings.map((f, i) => (
                  <li key={i}>
                    <input
                      type="checkbox"
                      aria-label={`Post the comment on ${f.path}`}
                      checked={f.posted || !skip.includes(i)}
                      disabled={f.posted}
                      onChange={() => setSkip((s) => (s.includes(i) ? s.filter((x) => x !== i) : [...s, i]))}
                    />
                    <div>
                      <small>
                        {f.path}
                        {f.line ? `, line ${f.line}` : ""}
                        {f.severity === "serious" ? " · serious" : ""}
                        {f.posted ? " · posted" : ""}
                      </small>
                      <p>{f.comment}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="line">
            {ready.as === "comments" && chosen.length > 0 && (
              <Action kind="main" busy="Posting…" onClick={() => run(() => service("review.post", { id, indexes: chosen }))}>
                Post {chosen.length} {chosen.length === 1 ? "comment" : "comments"}
              </Action>
            )}
            <Action busy="Approving…" disabled={!!ready.verdict} onClick={() => run(() => service("review.verdict", { id, verdict: "approve" }))}>
              Approve
            </Action>
            <Action busy="Sending…" disabled={!!ready.verdict} onClick={() => run(() => service("review.verdict", { id, verdict: "request_changes" }))}>
              Request changes
            </Action>
            <Action onClick={() => run(() => service("review.clear", { id }))}>Review again</Action>
            <span aria-live="polite">{ready.verdict && `${verdictText[ready.verdict]}.`}</span>
          </div>
        </>
      )}
    </section>
  );
}

/** The summary as in a terminal, with questions and answers about it below. */
function Talk({ id, text, review, name }: { id: string; text: string; review: Review; name: string }) {
  const { run } = useSnow();
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const talk = review.talk ?? [];
  const last = talk.at(-1);
  const waiting = !!last && !last.answer && !last.error;
  // Follow the conversation only while the user is in it.
  useEffect(() => {
    if (form.current?.contains(document.activeElement)) form.current.scrollIntoView({ block: "nearest" });
  }, [talk.length, waiting]);
  const ask = async (question: string) => {
    if (sending || waiting || !question.trim()) return;
    setSending(true);
    const sent = await run(() => service("review.ask", { id, text: question }));
    setSending(false);
    if (sent) setDraft((d) => (d === question ? "" : d));
  };
  return (
    <div className="terminal-talk">
      <pre tabIndex={0} aria-label="Review in the terminal">
        {text}
      </pre>
      <div role="log" aria-label="Questions about this summary">
        {talk.map((t, i) => (
          <div key={i}>
            <p className="asked">{t.question}</p>
            {t.newer && <p className="note">The pull request changed after this review. This answer is about the newest version.</p>}
            {t.answer && <p>{t.answer}</p>}
            {t.error && (
              <p className="note">
                {t.error}{" "}
                <button type="button" onClick={() => ask(t.question)} disabled={sending}>
                  Try again
                </button>
              </p>
            )}
            {!t.answer && !t.error && <p className="note">{name} is answering…</p>}
          </div>
        ))}
      </div>
      <form
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          void ask(draft);
        }}
      >
        <label>
          Ask {name} about this summary
          <textarea
            rows={2}
            maxLength={4000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter also ends a word in some keyboards, such as Japanese.
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              void ask(draft);
            }}
          />
        </label>
        <button type="submit" className="btn" disabled={sending || waiting || !draft.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}
