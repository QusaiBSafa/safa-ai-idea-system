// Stand-ins for Slack, Jira and Bitbucket, with sample data. Nothing here is real.
import { createServer } from "node:http";

const at = (hours) => new Date(Date.now() - hours * 36e5);
const slackTs = (h) => `${Math.floor(at(h) / 1000)}.000100`;
const jiraTs = (h) => at(h).toISOString().replace("Z", "+0000");
const doc = (...paragraphs) => ({ type: "doc", version: 1, content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) });
const people = { U1: "Lena Fischer", U2: "Marco Silva", U3: "Priya Nair", UME: "Qusai" };
const me = { accountId: "me", displayName: "Qusai" };
const omar = { accountId: "omar", displayName: "Omar Haddad" };
const status = { todo: { name: "To do", statusCategory: { key: "new" } }, doing: { name: "In progress", statusCategory: { key: "indeterminate" } }, review: { name: "In review", statusCategory: { key: "indeterminate" } } };
const issue = (key, summary, s, h) => ({ key, fields: { summary, status: status[s], updated: jiraTs(h), description: doc("Merchants find out that an API key has expired when their payments stop.", "Email the account owner 14 days before that happens.") } });
const issues = [
  issue("PAY-482", "Retry failed webhooks for longer", "doing", 1),
  issue("PAY-493", "Warn before an API key expires", "todo", 2),
  issue("PAY-439", "Fix rounding on partial refunds", "review", 3),
  issue("PAY-471", "Add refunds to the finance export", "todo", 24),
  issue("PAY-476", "Document the webhook signature check", "todo", 90),
];
const comments = {
  "PAY-471": [{ id: "9", author: omar, created: jiraTs(24), body: doc("Finance has a new template. Does the refund export need the tax column?") }],
  "PAY-493": [{ id: "8", author: omar, created: jiraTs(26), body: doc("The email text is approved. It is in the ticket attachments.") }],
};
const user = (name) => ({ uuid: `{${name}}`, display_name: name });
const pull = (id, title, author, branch, reviewers, h) => ({
  id, title, state: "OPEN", author: user(author), updated_on: at(h).toISOString(), source: { branch: { name: branch }, commit: { hash: `c${id}` } }, destination: { branch: { name: "main" } },
  links: { html: { href: `https://bitbucket.org/acme/payments-api/pull-requests/${id}` } },
  participants: reviewers.map(([name, approved]) => ({ role: "REVIEWER", approved, user: user(name) })),
});
const pulls = [
  pull(327, "PAY-482 Retry webhooks for 72 hours", "Qusai", "feature/PAY-482-retry", [["Lena Fischer", true], ["Omar Haddad", false]], 1),
  pull(311, "PAY-439 Round refunds the same way everywhere", "Qusai", "fix/PAY-439-rounding", [["Lena Fischer", false]], 3),
  pull(318, "Cache currency rates for one hour", "Tomás Vega", "cache-rates", [["Qusai", false]], 5),
];

/** `head` is the latest commit of pull request 318. */
export function start(port, head) {
  pulls.find((p) => p.id === 318).source.commit.hash = head;
  const sent = [];
  const answer = (path, q, body) => {
    if (body) sent.push({ path, body });
    const slack = path.match(/^\/slack\/(.+)/)?.[1];
    switch (slack) {
      case "auth.test": return { ok: true, user: "qusai", user_id: "UME", team: "Acme" };
      case "users.info": return { ok: true, user: { real_name: people[q.get("user")] } };
      case "search.messages": return { ok: true, messages: { matches: [{ type: "message", user: "U1", ts: slackTs(3), text: "<@UME> you have PAY-482. Should failed webhooks retry for 24 or 72 hours?", permalink: "https://acme.slack.com/archives/C1/p1", channel: { id: "C1", name: "payments" } }] } };
      case "conversations.replies": return { ok: true, messages: [{ user: "U2", ts: slackTs(16), text: "Two merchants lost order updates this weekend because we stopped retrying after a day." }, { user: "U1", ts: slackTs(3), text: "<@UME> you have PAY-482. Should failed webhooks retry for 24 or 72 hours?" }] };
      case "users.conversations": return { ok: true, channels: [{ id: "D1", user: "U3", is_im: true, updated: 1 }] };
      case "conversations.history": return { ok: true, messages: [{ user: "U3", ts: slackTs(0.7), text: "The login tests fail about one time in five on my branch. Are you free to look at them together?" }] };
      case "chat.postMessage": return { ok: true };
    }
    const jira = path.match(/^\/rest\/api\/3\/(.+)/)?.[1];
    if (jira === "myself") return me;
    if (jira === "search/jql") return { issues };
    const [, key, , rest] = jira?.match(/^issue\/([A-Z]+-\d+)(\/(.+))?$/) ?? [];
    if (rest === "attachments") return [{ id: "1" }];
    if (rest === "comment") return body ? { id: "1" } : { comments: comments[key] ?? [] };
    if (rest === "transitions") return { transitions: [{ id: "31", name: "Done" }] };
    if (key) return issues.find((i) => i.key === key);
    const bb = path.match(/^\/bitbucket\/(.+)/)?.[1];
    if (bb === "user") return user("Qusai");
    if (bb?.endsWith("/pullrequests")) {
      if (body) {
        const p = pull(330, body.title, "Qusai", body.source.branch.name, [["Omar Haddad", false]], 0);
        pulls.push(p);
        return p;
      }
      return { values: q.get("state") === "OPEN" ? pulls : [] };
    }
    const one = bb?.match(/\/pullrequests\/(\d+)$/)?.[1];
    if (one) return pulls.find((p) => p.id === Number(one));
    if (bb?.endsWith("/diff")) return "diff --git a/keys.go b/keys.go\n--- a/keys.go\n+++ b/keys.go\n@@ -1 +1,2 @@\n package keys\n+var rates = map[string]float64{}\n";
    if (bb?.endsWith("/approve")) return { approved: true };
    if (bb?.endsWith("/statuses")) return { values: [{ state: bb.includes("/311/") ? "FAILED" : bb.includes("/330/") ? "INPROGRESS" : "SUCCESSFUL" }] };
    if (bb?.endsWith("/comments")) return body ? { id: 2 } : { values: bb.includes("/327/") ? [{ id: 1, user: user("Omar Haddad"), created_on: at(2).toISOString(), content: { raw: "Please add a limit to the gap, or the last retry could land after the 72 hours." }, inline: { path: "retry/schedule.go" } }] : [] };
    if (bb?.endsWith("/diffstat")) return { values: [{ lines_added: 1, lines_removed: 0, status: "modified" }] };
  };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      // Attachments are sent as a form, not as JSON.
      // An empty POST, such as an approval, is noted too.
      const body = !raw ? (req.method === "POST" ? {} : undefined) : req.headers["content-type"]?.startsWith("application/json") ? JSON.parse(raw) : { form: true };
      const result = req.headers.authorization ? answer(url.pathname, url.searchParams, body) : undefined;
      res.writeHead(result ? 200 : req.headers.authorization ? 404 : 401, { "Content-Type": "application/json" });
      res.end(typeof result === "string" ? result : JSON.stringify(result ?? {}));
    });
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok({ server, sent })));
}
