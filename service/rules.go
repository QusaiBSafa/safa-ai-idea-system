package main

import (
	"regexp"
	"slices"
	"strings"
)

var (
	ticketRe = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])([a-z][a-z0-9]+-[1-9][0-9]*)(?:[^0-9]|$)`)
	askRe    = regexp.MustCompile(`(?i)\b(can|could|would|will) you\b|\bplease\b|\blet me know\b|\bwhat do you think\b|\bany (update|news)\b`)
)

// ticketKeys finds Jira keys such as PAY-482 in branch names and titles.
// When known is not empty, only those projects count, which keeps out words
// that look like keys, such as "utf-8".
func ticketKeys(known map[string]bool, texts ...string) []string {
	keys := []string{}
	for _, t := range texts {
		for rest := t; ; {
			m := ticketRe.FindStringSubmatchIndex(rest)
			if m == nil {
				break
			}
			key := strings.ToUpper(rest[m[2]:m[3]])
			project, _, _ := strings.Cut(key, "-")
			if (len(known) == 0 || known[project]) && !slices.Contains(keys, key) {
				keys = append(keys, key)
			}
			rest = rest[m[3]:]
		}
	}
	return keys
}

// asksSomething is a plain rule, so a catch-up never needs the AI.
func asksSomething(text string) bool {
	return strings.Contains(text, "?") || askRe.MatchString(text)
}

// headline picks the sentence that asks something, or the start of the text.
func headline(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	sentences := splitSentences(text)
	for _, s := range sentences {
		if asksSomething(s) {
			return clip(s, 160)
		}
	}
	if len(sentences) > 0 {
		return clip(sentences[0], 160)
	}
	return clip(text, 160)
}

func splitSentences(text string) []string {
	var out []string
	start := 0
	for i := 0; i < len(text); i++ {
		if (text[i] == '.' || text[i] == '?' || text[i] == '!') && (i+1 == len(text) || text[i+1] == ' ') {
			if s := strings.TrimSpace(text[start : i+1]); s != "" {
				out = append(out, s)
			}
			start = i + 1
		}
	}
	if s := strings.TrimSpace(text[start:]); s != "" {
		out = append(out, s)
	}
	return out
}
