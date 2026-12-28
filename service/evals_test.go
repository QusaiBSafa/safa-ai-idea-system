package main

import (
	"strings"
	"testing"
)

func TestParseEvaluation(t *testing.T) {
	good := `{"summary":"Did it.","asked":{"result":"pass","reason":"r","evidence":"a.go:3"},"tests":{"result":"none"},"scope":{"result":"partly"},"rules":{"result":"none"}}`
	e, err := parseEvaluation("Here it is:\n```json\n" + good + "\n```")
	if err != nil || e.Asked.Evidence != "a.go:3" || e.Scope.Result != "partly" {
		t.Fatal(e, err)
	}
	for _, bad := range []string{
		"", "none", "{}",
		strings.Replace(good, `"partly"`, `"great"`, 1),
		strings.Replace(good, `"Did it."`, `""`, 1),
		strings.Replace(good, `,"rules":{"result":"none"}`, "", 1),
	} {
		if _, err := parseEvaluation(bad); err == nil {
			t.Error(bad)
		}
	}
}

func TestEvalPrompt(t *testing.T) {
	s := sessionFacts{Step: "Write", Asked: []string{"Add a limit", "Use 5"}, Changes: "+limit", Rules: "Use tabs", Cut: true}
	p := evalPrompt(nil, s)
	for _, want := range []string{"What it was asked to do:\n===\nAdd a limit\n===", "typed later:\n===\nUse 5\n===", "Use tabs", "too long to show in full", "Its last message:\n===\n(nothing)"} {
		if !strings.Contains(p, want) {
			t.Errorf("no %q", want)
		}
	}
	if strings.Contains(p, "The Jira ticket") {
		t.Error("there is no ticket")
	}
	p = evalPrompt(&TicketDetail{Ticket: Ticket{Key: "PAY-1", Title: "Limit"}, Description: "Too many tries"}, s)
	if !strings.Contains(p, "PAY-1: Limit\n\nToo many tries") {
		t.Error("the ticket is missing")
	}
}
