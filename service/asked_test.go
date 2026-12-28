package main

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

const webPulls = "/github/repos/acme/web/pulls"

func githubPR(f *fake, number int, review string) {
	n := itoa(number)
	f.routes[webPulls+"/"+n] = `{"number":` + n + `,"state":"open","user":{"login":"sam"},"head":{"sha":"abc","ref":"x"},"base":{"ref":"main"}}`
	f.routes[webPulls+"/"+n+"/reviews"] = `[]`
	if review != "" {
		f.routes[webPulls+"/"+n+"/reviews"] = `[{"id":1,"user":{"login":"qusai"},"state":"` + review + `"}]`
	}
	f.routes[webPulls+"/"+n+"/comments"] = `[]`
	f.routes["/github/repos/acme/web/issues/"+n+"/comments"] = `[]`
}

func TestGitHubFindsTeamRequestsAndOnesYouOnlyCommentedOn(t *testing.T) {
	f := newFake(t)
	list := []string{}
	for number, review := range map[int]string{21: "", 22: "COMMENTED", 23: "APPROVED"} {
		githubPR(f, number, review)
		list = append(list, strings.TrimSpace(f.routes[webPulls+"/"+itoa(number)]))
	}
	f.routes[webPulls+"?open"] = "[" + strings.Join(list, ",") + "]"
	f.routes[webPulls+"?closed"] = `[]`
	f.routes["/github/search/issues?repo:acme/web is:pr is:open review-requested:qusai"] = `{"items":[{"number":21}]}`
	f.routes["/github/search/issues?repo:acme/web is:pr is:open reviewed-by:qusai"] = `{"items":[{"number":22},{"number":23}]}`
	a, _ := f.app(t)
	a.sync(context.Background())
	got := map[int]bool{}
	for _, p := range a.state().PRs {
		if p.Host == "github" && p.ReviewWanted {
			got[p.Number] = p.Indirect
		}
	}
	if len(got) != 2 || !got[21] || !got[22] {
		t.Fatal(got, a.state().Errors)
	}
}

func TestOneFailingRepositoryDoesNotHideTheOthers(t *testing.T) {
	f := newFake(t)
	a, _ := f.app(t)
	cfg := a.config()
	cfg.Settings.Repos = append(cfg.Settings.Repos, Repo{Path: "/gone", Name: "gone", Remote: "https://bitbucket.org/acme/gone"})
	a.configure(cfg)
	a.sync(context.Background())
	found := false
	for _, p := range a.state().PRs {
		found = found || prKey(p) == bbID
	}
	if !found || !strings.HasPrefix(a.state().Errors["bitbucket"], "acme/gone: ") {
		t.Fatal(a.state().PRs, a.state().Errors)
	}
}

func TestBitbucketFindsReviewsInRepositoriesYouHaveNotAdded(t *testing.T) {
	f := newFake(t)
	f.routes["/bitbucket/repositories/acme"] = `{"values":[{"full_name":"acme/mobile","updated_on":"` + rfc(time.Hour) + `"},{"full_name":"acme/payments-api","updated_on":"` + rfc(time.Hour) + `"}]}`
	f.routes["/bitbucket/repositories/acme/mobile/pullrequests"] = `{"values":[{"id":5,"title":"Dark mode","state":"OPEN","author":{"uuid":"{t}"},"participants":[{"role":"REVIEWER","user":{"uuid":"{me}"}}]}]}`
	base := "/bitbucket/repositories/acme/mobile/pullrequests/5"
	f.routes[base+"/statuses"], f.routes[base+"/comments"], f.routes[base+"/diffstat"] = `{"values":[]}`, `{"values":[]}`, `{"values":[]}`
	a, _ := f.app(t)
	a.sync(context.Background())
	const id = "bitbucket:acme/mobile#5"
	p, err := a.pull(id)
	if err != nil || !p.ReviewWanted {
		t.Fatal(err, a.state().Errors)
	}

	// A token without the new scope still shows the added repositories.
	delete(f.routes, "/bitbucket/user/workspaces")
	f.status = map[string]int{"/bitbucket/user/workspaces": 403}
	a.sync(context.Background())
	if _, err := a.pull(bbID); err != nil || !strings.Contains(a.state().Errors["bitbucket"], "read:workspace:bitbucket") {
		t.Fatal(err, a.state().Errors)
	}
	if _, err := a.pull(id); err != nil {
		t.Fatal("what was found before is kept", err)
	}
}

func TestReviewWithoutALocalCopyReadsTheDiffOnly(t *testing.T) {
	_, a, seen := reviewSetup(t, answer)
	cfg := a.config()
	cfg.Settings.Repos = nil
	a.configure(cfg)
	a.sync(context.Background())
	if r := review(t, a, bbID); r == nil || r.Status != "ready" {
		t.Fatalf("%+v %v", r, a.state().Errors)
	}
	raw, _ := os.ReadFile(seen)
	text := string(raw)
	if strings.Contains(text, "Read,Grep,Glob") || strings.Contains(text, "snow-review-") || !strings.Contains(text, "You cannot read the repository") {
		t.Error(text)
	}
}
