package main

import (
	"context"
	"errors"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

type slack struct {
	api   *api
	me    string
	names map[string]string
}

type slackMessage struct {
	User     string `json:"user"`
	Username string `json:"username"`
	BotID    string `json:"bot_id"`
	Subtype  string `json:"subtype"`
	Text     string `json:"text"`
	TS       string `json:"ts"`
	ThreadTS string `json:"thread_ts"`
}

type slackReply struct {
	OK    bool   `json:"ok"`
	Error string `json:"error"`
	Need  string `json:"needed"`
}

func (r slackReply) problem() error {
	if r.OK {
		return nil
	}
	switch r.Error {
	case "invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired":
		return errors.New("The Slack token was not accepted. Copy the User OAuth Token, which starts with xoxp-.")
	case "missing_scope":
		return fmt.Errorf("The Slack app needs the %q permission. Add it, then reinstall the app.", r.Need)
	}
	return fmt.Errorf("Slack answered: %s", r.Error)
}

type slackProblem interface{ problem() error }

func newSlack(base, token string) (*slack, error) {
	a, err := newAPI(base, bearer(token))
	if err != nil {
		return nil, err
	}
	return &slack{api: a, names: map[string]string{}}, nil
}

func (s *slack) call(ctx context.Context, method string, q url.Values, out slackProblem) error {
	if err := s.api.get(ctx, "/"+method, q, out); err != nil {
		return err
	}
	return out.problem()
}

func (s *slack) whoami(ctx context.Context) (string, error) {
	var r struct {
		slackReply
		User   string `json:"user"`
		UserID string `json:"user_id"`
		Team   string `json:"team"`
	}
	if err := s.call(ctx, "auth.test", nil, &r); err != nil {
		return "", err
	}
	s.me = r.UserID
	return r.User + " in " + r.Team, nil
}

func (s *slack) name(ctx context.Context, id string) string {
	if id == "" {
		return "Someone"
	}
	if n, ok := s.names[id]; ok {
		return n
	}
	var r struct {
		slackReply
		User struct {
			Name     string `json:"name"`
			RealName string `json:"real_name"`
		} `json:"user"`
	}
	n := id
	if s.call(ctx, "users.info", url.Values{"user": {id}}, &r) == nil {
		n = r.User.RealName
		if n == "" {
			n = r.User.Name
		}
	}
	s.names[id] = n
	return n
}

var slackTag = regexp.MustCompile(`<([^<>]+)>`)

func (s *slack) plain(ctx context.Context, text string) string {
	text = slackTag.ReplaceAllStringFunc(text, func(tag string) string {
		body, label, hasLabel := strings.Cut(tag[1:len(tag)-1], "|")
		switch {
		case strings.HasPrefix(body, "@"):
			return "@" + s.name(ctx, body[1:])
		case hasLabel && strings.HasPrefix(body, "#"):
			return "#" + label
		case hasLabel:
			return label
		case strings.HasPrefix(body, "!"):
			return "@" + body[1:]
		}
		return body
	})
	return html.UnescapeString(text)
}

func slackTime(ts string) time.Time {
	sec, frac, _ := strings.Cut(ts, ".")
	n, _ := strconv.ParseInt(sec, 10, 64)
	us, _ := strconv.ParseInt(frac, 10, 64)
	return time.Unix(n, us*1000).UTC()
}

func (s *slack) messages(ctx context.Context, method string, q url.Values) ([]slackMessage, error) {
	var r struct {
		slackReply
		Messages []slackMessage `json:"messages"`
	}
	err := s.call(ctx, method, q, &r)
	slices.SortFunc(r.Messages, func(a, b slackMessage) int { return strings.Compare(a.TS, b.TS) })
	return r.Messages, err
}

func (s *slack) convert(ctx context.Context, in []slackMessage) []Message {
	if len(in) > 8 {
		in = in[len(in)-8:]
	}
	out := []Message{}
	for _, m := range in {
		by := m.Username
		if m.User != "" {
			by = s.name(ctx, m.User)
		}
		out = append(out, Message{By: by, At: slackTime(m.TS), Text: s.plain(ctx, m.Text), Mine: m.User == s.me})
	}
	return out
}

func (s *slack) items(ctx context.Context, since time.Time, known map[string]bool) ([]Item, error) {
	if _, err := s.whoami(ctx); err != nil {
		return nil, err
	}
	mentions, err := s.mentions(ctx, since)
	if err != nil {
		return nil, err
	}
	direct, err := s.direct(ctx, since)
	if err != nil {
		return nil, err
	}
	items := append(mentions, direct...)
	for i := range items {
		texts := []string{}
		for _, m := range items[i].Messages {
			texts = append(texts, m.Text)
		}
		if keys := ticketKeys(known, texts...); len(keys) > 0 && len(known) > 0 {
			items[i].Ticket = keys[0]
		}
	}
	return items, nil
}

// mentions lists messages that name you and that you have not answered.
func (s *slack) mentions(ctx context.Context, since time.Time) ([]Item, error) {
	var r struct {
		slackReply
		Messages struct {
			Matches []struct {
				slackMessage
				Type      string `json:"type"`
				Permalink string `json:"permalink"`
				Channel   struct {
					ID   string `json:"id"`
					Name string `json:"name"`
				} `json:"channel"`
			} `json:"matches"`
		} `json:"messages"`
	}
	q := url.Values{
		"query": {fmt.Sprintf("<@%s> after:%s", s.me, since.AddDate(0, 0, -1).Format("2006-01-02"))},
		"sort":  {"timestamp"}, "count": {"50"},
	}
	if err := s.call(ctx, "search.messages", q, &r); err != nil {
		return nil, err
	}
	items := []Item{}
	seen := map[string]bool{}
	for _, m := range r.Messages.Matches {
		if m.User == s.me || m.Type == "im" || slackTime(m.TS).Before(since) {
			continue
		}
		root := m.TS
		if u, err := url.Parse(m.Permalink); err == nil && u.Query().Get("thread_ts") != "" {
			root = u.Query().Get("thread_ts")
		}
		if seen[m.Channel.ID+root] {
			continue
		}
		seen[m.Channel.ID+root] = true
		thread, err := s.messages(ctx, "conversations.replies", url.Values{"channel": {m.Channel.ID}, "ts": {root}, "limit": {"100"}})
		if err != nil || len(thread) == 0 {
			thread = []slackMessage{m.slackMessage}
		}
		if slices.ContainsFunc(thread, func(t slackMessage) bool { return t.User == s.me && t.TS > m.TS }) {
			continue
		}
		text := s.plain(ctx, m.Text)
		who := m.Username
		if m.User != "" {
			who = s.name(ctx, m.User)
		}
		why := who + " mentioned you by name, and you have not replied."
		if asksSomething(text) {
			why = who + " mentioned you by name and asked something. You have not replied."
		}
		items = append(items, Item{
			ID: "slack:" + m.Channel.ID + ":" + m.TS, Group: GroupReply, Source: "slack",
			Who: who, Where: "Slack, #" + m.Channel.Name, Ask: headline(text), Why: why, URL: m.Permalink,
			At: slackTime(m.TS), Messages: s.convert(ctx, thread), CanReply: true,
			Channel: m.Channel.ID, Thread: root,
		})
	}
	return items, nil
}

// maxDirect keeps one check well inside Slack's limit of about 50 reads a minute.
const maxDirect = 40

// direct lists direct messages where the other person wrote last.
func (s *slack) direct(ctx context.Context, since time.Time) ([]Item, error) {
	var r struct {
		slackReply
		Channels []struct {
			ID      string `json:"id"`
			User    string `json:"user"`
			IsIM    bool   `json:"is_im"`
			Updated int64  `json:"updated"`
		} `json:"channels"`
	}
	if err := s.call(ctx, "users.conversations", url.Values{"types": {"im,mpim"}, "limit": {"200"}, "exclude_archived": {"true"}}, &r); err != nil {
		return nil, err
	}
	slices.SortStableFunc(r.Channels, func(a, b struct {
		ID      string `json:"id"`
		User    string `json:"user"`
		IsIM    bool   `json:"is_im"`
		Updated int64  `json:"updated"`
	}) int {
		return int(min(1, max(-1, b.Updated-a.Updated)))
	})
	if len(r.Channels) > maxDirect {
		r.Channels = r.Channels[:maxDirect]
	}
	items := []Item{}
	for _, c := range r.Channels {
		if c.User == s.me || c.User == "USLACKBOT" {
			continue
		}
		history, err := s.messages(ctx, "conversations.history", url.Values{"channel": {c.ID}, "limit": {"15"}, "oldest": {strconv.FormatInt(since.Unix(), 10)}})
		if err != nil {
			return nil, err
		}
		if len(history) == 0 {
			continue
		}
		last := history[len(history)-1]
		if last.User == s.me || last.User == "" || last.BotID != "" {
			continue
		}
		start := len(history) - 1
		for start > 0 && history[start-1].User != s.me {
			start--
		}
		unanswered := s.convert(ctx, history[start:])
		texts := []string{}
		for _, m := range unanswered {
			texts = append(texts, m.Text)
		}
		text := strings.Join(texts, " ")
		who := s.name(ctx, last.User)
		item := Item{
			ID: "slack:" + c.ID + ":" + last.TS, Group: GroupNews, Source: "slack", Who: who, Where: "Slack, direct message",
			Ask: headline(text), Why: "This is a direct message without a question. You do not need to do anything.",
			URL: "https://slack.com/app_redirect?channel=" + url.QueryEscape(c.ID),
			At:  slackTime(last.TS), Messages: s.convert(ctx, history), CanReply: true, Channel: c.ID,
		}
		if asksSomething(text) {
			item.Group, item.Why = GroupReply, "This is a direct message that asks something, and you have not replied."
		}
		items = append(items, item)
	}
	return items, nil
}

func (s *slack) send(ctx context.Context, channel, thread, text string) error {
	body := map[string]any{"channel": channel, "text": slackEscape(text)}
	if thread != "" {
		body["thread_ts"] = thread
	}
	var r slackReply
	if err := s.api.post(ctx, "/chat.postMessage", body, &r); err != nil {
		return err
	}
	return r.problem()
}

// slackEscape stops text such as <!channel> from alerting a whole channel.
func slackEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(s)
}
