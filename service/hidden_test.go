package main

import (
	"context"
	"slices"
	"testing"
	"time"
)

func hide(a *App, names ...string) {
	cfg := a.config()
	cfg.Settings.Hidden = names
	a.configure(cfg)
}

func reviewItems(a *App) int {
	n := 0
	for _, i := range a.state().Items {
		if i.Group == GroupReview {
			n++
		}
	}
	return n
}

func TestHiddenReviewsLeaveTheCatchUp(t *testing.T) {
	a, _ := newFake(t).app(t)
	a.sync(context.Background())
	before, all := reviewItems(a), len(a.state().Items)
	if before == 0 {
		t.Fatal("the stand-in has no review request")
	}
	hide(a, "reviews")
	if s := a.state(); reviewItems(a) != 0 || len(s.Items) != all-before {
		t.Errorf("%d reviews, %d items", reviewItems(a), len(s.Items))
	}
	hide(a)
	if reviewItems(a) != before {
		t.Error("they did not come back")
	}
}

func TestHiddenScreensDoNotNotify(t *testing.T) {
	a, events := newFake(t).app(t)
	hide(a, "catchup")
	a.sync(context.Background())
	hide(a) // what came meanwhile is old news now
	a.sync(context.Background())
	if slices.Contains(*events, "new-items") {
		t.Error("a hidden catch-up sent a notice")
	}
}

func TestHidingReviewsPausesAutoReview(t *testing.T) {
	_, a, check := autoSetup(t, answer, AutoReview{After: "wait"}, true)
	hide(a, "reviews")
	check()
	if len(a.state().Reviews) != 0 {
		t.Fatal("a review started while Reviews is hidden")
	}
	hide(a)
	a.sync(context.Background())
	a.sync(context.Background())
	if len(a.state().Reviews) != 0 {
		t.Error("showing Reviews again reviewed the backlog")
	}
}

func TestHiddenTasksArePaused(t *testing.T) {
	a, now, events, _ := taskApp(t, "")
	due := now.Add(time.Minute)
	if _, err := a.saveTask(Task{Title: "Ask Omar", At: due}); err != nil {
		t.Fatal(err)
	}
	hide(a, "tasks")
	*now = now.Add(time.Hour)
	a.checkTasks(context.Background())
	if len(*events) != 0 || !only(t, a).Due.IsZero() {
		t.Error("a hidden task sent a reminder", *events)
	}
	hide(a)
	a.checkTasks(context.Background())
	if len(*events) != 1 || !only(t, a).Due.Equal(due) {
		t.Error("the reminder was lost", *events)
	}
}
