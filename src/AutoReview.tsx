import { useState } from "react";
import { api, type AutoReview as Auto } from "./api";
import { autoSentence, clock } from "./logic";
import { Choice, useSnow } from "./ui";

export function AutoReview() {
  const { state, settings, saveSettings, run, go } = useSnow();
  const auto = settings.autoReview;
  const [rule, setRule] = useState("");
  const [prompt, setPrompt] = useState(auto.prompt);
  const [lines, setLines] = useState(String(auto.maxLines));
  const codex = settings.ai === "codex";
  const set = (change: Partial<Auto>) => {
    const next = { ...auto, ...change };
    saveSettings({ ...settings, autoReview: next });
    void run(() => api.setAutoReview(next));
  };
  const addRule = () => {
    const name = rule.trim();
    if (name && !auto.rules.some((r) => r.name === name)) set({ rules: [...auto.rules, { name, on: true }] });
    setRule("");
  };
  const after = (value: Auto["after"], title: string, text: string) => (
    <label className="radio">
      <input type="radio" name="after" checked={auto.after === value} onChange={() => set({ after: value })} />
      <span>
        <b>{title}</b>
        <small>{text}</small>
      </span>
    </label>
  );
  return (
    <>
      <header className="top">
        <div>
          <button type="button" className="link" onClick={() => go({ name: "reviews" })}>
            ‹ Reviews
          </button>
          <h1>Auto review</h1>
          <p>{codex ? "ChatGPT" : "Claude"} reviews a pull request when someone adds you as a reviewer.</p>
        </div>
        <Choice label="Auto review" value={auto.on ? "on" : "off"} onChange={(v) => set({ on: v === "on" })} options={[["off", "Off"], ["on", "On"]]} />
      </header>
      <div className="auto">
        <div className="auto-form">
          <fieldset>
            <legend>When {codex ? "ChatGPT" : "Claude"} has finished</legend>
            {after("wait", "Wait for me", "Nothing is posted. You read the review and decide.")}
            {after("comment", "Post comments", "You still approve or request changes yourself.")}
            {after("decide", "Post comments, then approve or request changes", `${codex ? "ChatGPT" : "Claude"} decides with the rules below, in your name.`)}
            {auto.after === "decide" && (
              <div className="stack decide">
                <label className="inline">
                  Approve when it finds no problems, the build passes, and at most
                  <input
                    type="number"
                    min={0}
                    value={lines}
                    onChange={(e) => setLines(e.target.value)}
                    onBlur={() => {
                      const maxLines = Math.min(100000, Math.max(0, Math.floor(Number(lines) || 0)));
                      setLines(String(maxLines));
                      set({ maxLines });
                    }}
                  />
                  lines changed
                </label>
                <label className="inline">
                  Request changes when
                  <select value={auto.requestWhen} onChange={(e) => set({ requestWhen: e.target.value as Auto["requestWhen"] })}>
                    <option value="serious">it finds a serious problem</option>
                    <option value="any">it finds any problem</option>
                    <option value="never">never, only comment</option>
                  </select>
                </label>
                <p className="quiet">{codex ? "ChatGPT" : "Claude"} can miss problems. Approvals go out in your name.</p>
              </div>
            )}
          </fieldset>
          <fieldset>
            <legend>What {codex ? "ChatGPT" : "Claude"} should look at</legend>
            {auto.rules.map((r) => (
              <label key={r.name} className="tick">
                <input type="checkbox" checked={r.on} onChange={() => set({ rules: auto.rules.map((x) => (x === r ? { ...x, on: !x.on } : x)) })} />
                {r.name}
              </label>
            ))}
            <div className="line">
              <input
                aria-label="Your own rule"
                placeholder="Add your own, such as: no new dependencies"
                value={rule}
                onChange={(e) => setRule(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addRule()}
              />
              <button type="button" className="btn" disabled={!rule.trim()} onClick={addRule}>
                Add rule
              </button>
            </div>
          </fieldset>
          <label className="stack">
            Your prompt
            <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} onBlur={() => prompt !== auto.prompt && set({ prompt })} />
          </label>
          {!codex && (
            <div className="fields-row">
              <label>
                Model
                <select value={auto.model} onChange={(e) => set({ model: e.target.value })}>
                  <option value="sonnet">Sonnet</option>
                  <option value="opus">Opus</option>
                  <option value="haiku">Haiku</option>
                </select>
              </label>
              <div className="field">
                Effort
                <Choice label="Effort" value={auto.effort} onChange={(effort) => set({ effort })} options={[["low", "Low"], ["medium", "Medium"], ["high", "High"]]} />
              </div>
            </div>
          )}
        </div>
        <aside className="auto-side" aria-label="What will happen">
          <section>
            <h2>What will happen</h2>
            <p aria-live="polite">{autoSentence(auto, settings.repos)}</p>
            <p className="quiet">Snow has to be open. Each review uses your {codex ? "ChatGPT" : "Claude"} plan.</p>
          </section>
          <section>
            <h2>Repositories</h2>
            {settings.repos.map((r) => (
              <label key={r.path} className="tick">
                <input
                  type="checkbox"
                  checked={auto.repos.includes(r.path)}
                  onChange={() => set({ repos: auto.repos.includes(r.path) ? auto.repos.filter((p) => p !== r.path) : [...auto.repos, r.path] })}
                />
                {r.name}
              </label>
            ))}
            {!settings.repos.length && <p className="quiet">Add a repository in Connections first.</p>}
            <label className="tick">
              <input type="checkbox" checked={auto.skipDrafts} onChange={(e) => set({ skipDrafts: e.target.checked })} />
              Skip drafts
            </label>
          </section>
          <section>
            <h2>Last auto reviews</h2>
            {state.autoLog.map((d, i) => (
              <p key={i}>
                #{d.number} {d.title}
                <br />
                <small>
                  {clock(d.at)}. {d.result}
                </small>
              </p>
            ))}
            {!state.autoLog.length && <p className="quiet">None yet.</p>}
          </section>
        </aside>
      </div>
    </>
  );
}
