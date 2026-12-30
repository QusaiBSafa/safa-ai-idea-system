package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestQuestionsAboutAReview(t *testing.T) {
	f, a, seen := reviewSetup(t, answer)
	ctx := context.Background()
	if _, _, err := a.startTalk(bbID, "Why?"); err == nil {
		t.Fatal("there is no review to ask about")
	}
	p, err := a.startReview(bbID, ReviewOptions{Model: "opus", Effort: "high"}.checked(), "", false)
	if err != nil {
		t.Fatal(err)
	}
	a.runReview(ctx, p, ReviewOptions{Model: "opus", Effort: "high"}.checked())
	say := func(text string) { os.WriteFile(filepath.Join(filepath.Dir(seen), "answer"), []byte(text), 0o600) }
	ask := func(question string) Turn {
		t.Helper()
		p, r, err := a.startTalk(bbID, question)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := a.startTalk(bbID, "And?"); err == nil {
			t.Error("two questions at once")
		}
		a.runTalk(ctx, p, r)
		talk := a.state().Reviews[bbID].Talk
		return talk[len(talk)-1]
	}

	say("Because the rates change slowly.")
	if got := ask(" Why an hour? "); got.Question != "Why an hour?" || got.Answer != "Because the rates change slowly." || got.Newer {
		t.Fatalf("%+v", got)
	}
	say("")
	if got := ask("Is it safe?"); got.Error == "" {
		t.Fatalf("%+v", got)
	}
	f.routes["/bitbucket/repositories/acme/payments-api/pullrequests/318"] = `{"id":318,"source":{"commit":{"hash":"new"}}}`
	say("Yes.")
	if got := ask("Is it safe?"); got.Answer != "Yes." || !got.Newer {
		t.Fatalf("%+v", got)
	}
	if talk := a.state().Reviews[bbID].Talk; len(talk) != 2 {
		t.Errorf("the failed question is still there: %+v", talk)
	}
	raw, _ := os.ReadFile(seen)
	for _, want := range []string{"--tools Read,Grep,Glob", "--setting-sources user", "--model opus --effort high", "Caches the rates.", "Keep the last rate.", "+++ b/rates/cache.go", "My earlier question: Why an hour?\nYour answer: Because the rates change slowly.", "changed after your review", "My last question: Is it safe?"} {
		if !strings.Contains(string(raw), want) {
			t.Errorf("the AI was not told %q:\n%s", want, raw)
		}
	}
	if left, _ := os.ReadDir(filepath.Join(a.config().DataDir, "reviews")); len(left) != 0 {
		t.Error("the folder was not removed")
	}
	if len(f.posts) != 0 {
		t.Error("a question must not post", f.posts)
	}

	// An answer that comes after a new review does not belong to it.
	p, r, err := a.startTalk(bbID, "Late?")
	if err != nil {
		t.Fatal(err)
	}
	a.clearReview(bbID)
	say(answer)
	review(t, a, bbID)
	a.runTalk(ctx, p, r)
	if talk := a.state().Reviews[bbID].Talk; len(talk) != 0 {
		t.Errorf("%+v", talk)
	}

	// Closing Snow ends the wait.
	if _, _, err := a.startTalk(bbID, "Still there?"); err != nil {
		t.Fatal(err)
	}
	again := newApp(func(string, any) {})
	again.configure(a.config())
	if talk := again.state().Reviews[bbID].Talk; len(talk) != 1 || talk[0].Error == "" {
		t.Errorf("%+v", talk)
	}
}
