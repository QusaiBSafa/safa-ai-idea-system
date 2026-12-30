package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type jira struct {
	api     *api
	site    string
	me      string
	gateway string
	auth    func(*http.Request)
}

type jiraUser struct {
	AccountID   string `json:"accountId"`
	DisplayName string `json:"displayName"`
}

type jiraComment struct {
	ID      string   `json:"id"`
	Author  jiraUser `json:"author"`
	Body    adf      `json:"body"`
	Created string   `json:"created"`
}

type jiraIssue struct {
	Key    string `json:"key"`
	Fields struct {
		Summary     string `json:"summary"`
		Description adf    `json:"description"`
		Updated     string `json:"updated"`
		Status      struct {
			Name     string `json:"name"`
			Category struct {
				Key string `json:"key"`
			} `json:"statusCategory"`
		} `json:"status"`
	} `json:"fields"`
}

// siteURL accepts "company.atlassian.net" as well as the full address.
func siteURL(s string) string {
	s = strings.TrimSpace(s)
	if s != "" && !strings.Contains(s, "://") {
		s = "https://" + s
	}
	if u, err := url.Parse(s); err == nil && u.Host != "" {
		return u.Scheme + "://" + u.Host
	}
	return s
}

// newJira prepares a connection. gateway is Atlassian's shared address, which
// API tokens with scopes need.
func newJira(gateway string, site Site, token string) (*jira, error) {
	if site.URL == "" || site.Email == "" {
		return nil, errors.New("Enter your Jira address and the email you sign in with.")
	}
	base := siteURL(site.URL)
	auth := basic(site.Email, token)
	a, err := newAPI(base+"/rest/api/3", auth)
	if err != nil {
		return nil, err
	}
	return &jira{api: a, site: base, gateway: gateway, auth: auth}, nil
}

// whoami also finds the address that accepts the token, so call it before any
// other request. A plain token works on the site itself. A token with scopes
// gets a 401 there, and works only through the gateway.
func (j *jira) whoami(ctx context.Context) (string, error) {
	var u jiraUser
	err := j.api.get(ctx, "/myself", nil, &u)
	if isStatus(err, 401) {
		id, idErr := j.cloudID(ctx)
		if idErr != nil {
			return "", idErr
		}
		a, apiErr := newAPI(j.gateway+"/ex/jira/"+url.PathEscape(id)+"/rest/api/3", j.auth)
		if apiErr != nil {
			return "", apiErr
		}
		if err = a.get(ctx, "/myself", nil, &u); err == nil {
			j.api = a
		}
	}
	if isStatus(err, 401) && !missingScope(err) {
		return "", errors.New("Jira did not accept this email and token together. Use the email of the Atlassian account that made the token, and check that the token was copied in full and has not expired.")
	}
	if err != nil {
		return "", err
	}
	j.me = u.AccountID
	return u.DisplayName, nil
}

// cloudID asks the site for its public id. The token is not sent.
func (j *jira) cloudID(ctx context.Context) (string, error) {
	a, err := newAPI(j.site, func(*http.Request) {})
	if err != nil {
		return "", err
	}
	var t struct {
		ID string `json:"cloudId"`
	}
	err = a.get(ctx, "/_edge/tenant_info", nil, &t)
	if isStatus(err, 404) || (err == nil && t.ID == "") {
		return "", errors.New("This does not look like a Jira Cloud address. It should look like https://your-team.atlassian.net")
	}
	return t.ID, err
}

func jiraTime(s string) time.Time {
	t, _ := time.Parse("2006-01-02T15:04:05.000-0700", s)
	return t.UTC()
}

func (j *jira) ticket(i jiraIssue) Ticket {
	return Ticket{
		Key: i.Key, Title: i.Fields.Summary, Status: i.Fields.Status.Name, Category: i.Fields.Status.Category.Key,
		URL: j.site + "/browse/" + i.Key, Updated: jiraTime(i.Fields.Updated),
	}
}

func (j *jira) tickets(ctx context.Context) ([]Ticket, error) {
	out := []Ticket{}
	q := url.Values{
		"jql":        {"assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC"},
		"fields":     {"summary,status,updated"},
		"maxResults": {"100"},
	}
	for page := 0; page < 5; page++ {
		var r struct {
			Issues []jiraIssue `json:"issues"`
			Next   string      `json:"nextPageToken"`
		}
		if err := j.api.get(ctx, "/search/jql", q, &r); err != nil {
			return nil, err
		}
		for _, i := range r.Issues {
			out = append(out, j.ticket(i))
		}
		if r.Next == "" {
			break
		}
		q.Set("nextPageToken", r.Next)
	}
	return out, nil
}

func (j *jira) comments(ctx context.Context, key string) ([]jiraComment, error) {
	var r struct {
		Comments []jiraComment `json:"comments"`
	}
	err := j.api.get(ctx, "/issue/"+url.PathEscape(key)+"/comment", url.Values{"orderBy": {"-created"}, "maxResults": {"20"}}, &r)
	for a, b := 0, len(r.Comments)-1; a < b; a, b = a+1, b-1 {
		r.Comments[a], r.Comments[b] = r.Comments[b], r.Comments[a]
	}
	return r.Comments, err
}

func (j *jira) convert(cs []jiraComment) []Message {
	out := []Message{}
	for _, c := range cs {
		out = append(out, Message{By: c.Author.DisplayName, At: jiraTime(c.Created), Text: c.Body.text(), Mine: c.Author.AccountID == j.me})
	}
	return out
}

func (j *jira) items(ctx context.Context, tickets []Ticket, since time.Time) ([]Item, error) {
	items := []Item{}
	for _, t := range tickets {
		if t.Updated.Before(since) {
			continue
		}
		cs, err := j.comments(ctx, t.Key)
		if err != nil {
			return nil, err
		}
		if item, ok := j.waiting(t, cs, since); ok {
			items = append(items, item)
		}
	}
	return items, nil
}

// waiting looks at the comments after your last one.
func (j *jira) waiting(t Ticket, cs []jiraComment, since time.Time) (Item, bool) {
	start := 0
	for i, c := range cs {
		if c.Author.AccountID == j.me {
			start = i + 1
		}
	}
	var pick *jiraComment
	mentioned := false
	for i := start; i < len(cs); i++ {
		c := &cs[i]
		if jiraTime(c.Created).Before(since) {
			continue
		}
		named := c.Body.mentions(j.me)
		if named || (!mentioned && asksSomething(c.Body.text())) {
			pick, mentioned = c, mentioned || named
		}
	}
	if pick == nil {
		return Item{}, false
	}
	why := "This ticket is assigned to you. The comment asks something, and you have not answered."
	if mentioned {
		why = pick.Author.DisplayName + " mentioned you by name, and you have not answered."
	}
	msgs := cs[max(0, len(cs)-6):]
	return Item{
		ID: "jira:" + t.Key + ":" + pick.ID, Group: GroupReply, Source: "jira", Who: pick.Author.DisplayName,
		Where: "Jira, " + t.Key, Ask: headline(pick.Body.text()), Why: why, URL: t.URL + "?focusedCommentId=" + url.QueryEscape(pick.ID),
		Ticket: t.Key, At: jiraTime(pick.Created), Messages: j.convert(msgs), CanReply: true,
	}, true
}

func (j *jira) detail(ctx context.Context, key string) (*TicketDetail, error) {
	var i jiraIssue
	path := "/issue/" + url.PathEscape(key)
	if err := j.api.get(ctx, path, url.Values{"fields": {"summary,status,updated,description"}}, &i); err != nil {
		return nil, err
	}
	cs, err := j.comments(ctx, key)
	if err != nil {
		return nil, err
	}
	d := &TicketDetail{Ticket: j.ticket(i), Description: i.Fields.Description.text(), Comments: j.convert(cs), Transitions: []Transition{}}
	var t struct {
		Transitions []Transition `json:"transitions"`
	}
	if j.api.get(ctx, path+"/transitions", nil, &t) == nil && t.Transitions != nil {
		d.Transitions = t.Transitions
	}
	d.Version = d.version()
	return d, nil
}

func (d *TicketDetail) version() string {
	h := sha256.New()
	parts := []string{d.Title, d.Description}
	for _, c := range d.Comments {
		parts = append(parts, c.By, c.Text)
	}
	json.NewEncoder(h).Encode(parts)
	return hex.EncodeToString(h.Sum(nil))[:16]
}

func (j *jira) comment(ctx context.Context, key, text string) error {
	return j.api.post(ctx, "/issue/"+url.PathEscape(key)+"/comment", map[string]any{"body": toADF(text)}, nil)
}

func (j *jira) move(ctx context.Context, key, transition string) error {
	return j.api.post(ctx, "/issue/"+url.PathEscape(key)+"/transitions", map[string]any{"transition": map[string]string{"id": transition}}, nil)
}

// adf is Atlassian's rich text format.
type adf struct {
	Type    string         `json:"type"`
	Text    string         `json:"text"`
	Attrs   map[string]any `json:"attrs"`
	Content []adf          `json:"content"`
}

func (n adf) attr(k string) string { s, _ := n.Attrs[k].(string); return s }

func (n adf) text() string {
	var b strings.Builder
	n.write(&b, "")
	lines := strings.Split(b.String(), "\n")
	out := []string{}
	for _, l := range lines {
		l = strings.TrimRight(l, " ")
		if l == "" && (len(out) == 0 || out[len(out)-1] == "") {
			continue
		}
		out = append(out, l)
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

func (n adf) write(b *strings.Builder, indent string) {
	switch n.Type {
	case "text":
		b.WriteString(n.Text)
	case "hardBreak":
		b.WriteString("\n" + indent)
	case "mention":
		b.WriteString("@" + strings.TrimPrefix(n.attr("text"), "@"))
	case "emoji":
		b.WriteString(n.attr("text"))
	case "inlineCard", "blockCard":
		b.WriteString(n.attr("url"))
	case "media", "mediaInline":
		b.WriteString("[attachment]")
	case "listItem", "taskItem":
		b.WriteString(indent + "• ")
		for _, c := range n.Content {
			c.write(b, indent+"  ")
		}
		if n.Type == "taskItem" {
			b.WriteString("\n")
		}
	default:
		for _, c := range n.Content {
			c.write(b, indent)
		}
		switch n.Type {
		case "paragraph", "heading", "codeBlock":
			b.WriteString("\n")
			if indent == "" {
				b.WriteString("\n")
			}
		case "tableCell", "tableHeader":
			b.WriteString(" ")
		case "bulletList", "orderedList", "taskList", "tableRow", "rule":
			b.WriteString("\n")
		}
	}
}

func (n adf) mentions(account string) bool {
	if n.Type == "mention" && account != "" && n.attr("id") == account {
		return true
	}
	for _, c := range n.Content {
		if c.mentions(account) {
			return true
		}
	}
	return false
}

func toADF(text string) map[string]any {
	paragraphs := []any{}
	for _, p := range strings.Split(strings.TrimSpace(strings.ReplaceAll(text, "\r\n", "\n")), "\n\n") {
		content := []any{}
		for i, line := range strings.Split(p, "\n") {
			if i > 0 {
				content = append(content, map[string]any{"type": "hardBreak"})
			}
			if line != "" {
				content = append(content, map[string]any{"type": "text", "text": line})
			}
		}
		paragraphs = append(paragraphs, map[string]any{"type": "paragraph", "content": content})
	}
	return map[string]any{"type": "doc", "version": 1, "content": paragraphs}
}

// attach adds a file of up to 10 MB to a ticket.
func (j *jira) attach(ctx context.Context, key, file string) error {
	info, err := os.Stat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 10<<20 {
		return errors.New("Snow can attach files of up to 10 MB.")
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	return j.api.upload(ctx, "/issue/"+url.PathEscape(key)+"/attachments", filepath.Base(file), data)
}
