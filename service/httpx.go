package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const maxBody = 20 << 20

// api is a small JSON client tied to one server. It never sends its
// credentials to any other host.
type api struct {
	base   *url.URL
	auth   func(*http.Request)
	client *http.Client
}

type statusError struct {
	Code int
	Body string
}

func (e *statusError) Error() string {
	switch e.Code {
	case 401:
		if missingScope(e) {
			return "The token is valid, but it is missing a scope that Safa needs. Create a new one with the scopes in the setup guide."
		}
		return "The token was not accepted. Check it, or create a new one."
	case 403:
		return "The token does not have permission for this."
	case 404:
		return "Not found. Check the address and the token's permissions."
	case 429:
		return "Too many requests. Safa will try again at the next check."
	}
	return fmt.Sprintf("The server answered with error %d. %s", e.Code, strings.TrimSpace(clip(e.Body, 200)))
}

func isStatus(err error, code int) bool {
	var e *statusError
	return errors.As(err, &e) && e.Code == code
}

// missingScope recognizes how Atlassian refuses a token that lacks a scope.
func missingScope(err error) bool {
	var e *statusError
	return errors.As(err, &e) && e.Code == 401 && strings.Contains(e.Body, "scope does not match")
}

func newAPI(base string, auth func(*http.Request)) (*api, error) {
	u, err := url.Parse(strings.TrimRight(base, "/"))
	if err != nil || u.Host == "" {
		return nil, errors.New("That address is not valid.")
	}
	host := u.Hostname()
	if u.Scheme != "https" && !(u.Scheme == "http" && (host == "127.0.0.1" || host == "localhost")) {
		return nil, errors.New("The address must start with https://")
	}
	client := &http.Client{
		Timeout: 30 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if req.URL.Host != u.Host || req.URL.Scheme != u.Scheme {
				return errors.New("the server tried to send Safa to another address")
			}
			if len(via) > 5 {
				return errors.New("too many redirects")
			}
			return nil
		},
	}
	return &api{base: u, auth: auth, client: client}, nil
}

func basic(user, token string) func(*http.Request) {
	return func(r *http.Request) { r.SetBasicAuth(user, token) }
}

func bearer(token string) func(*http.Request) {
	return func(r *http.Request) { r.Header.Set("Authorization", "Bearer "+token) }
}

func (a *api) get(ctx context.Context, path string, q url.Values, out any) error {
	return a.do(ctx, http.MethodGet, path, q, nil, out)
}

func (a *api) post(ctx context.Context, path string, body, out any) error {
	return a.do(ctx, http.MethodPost, path, nil, body, out)
}

// upload sends one file as a form, as Jira wants attachments.
func (a *api) upload(ctx context.Context, path, name string, data []byte) error {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreateFormFile("file", name)
	if err != nil {
		return err
	}
	part.Write(data)
	if err := form.Close(); err != nil {
		return err
	}
	headers := map[string]string{"Content-Type": form.FormDataContentType(), "X-Atlassian-Token": "no-check"}
	return a.send(ctx, http.MethodPost, path, nil, body.Bytes(), headers, nil)
}

// do sends and receives JSON.
func (a *api) do(ctx context.Context, method, path string, q url.Values, body, out any) error {
	var payload []byte
	headers := map[string]string{}
	if body != nil {
		var err error
		if payload, err = json.Marshal(body); err != nil {
			return err
		}
		headers["Content-Type"] = "application/json; charset=utf-8"
	}
	return a.send(ctx, method, path, q, payload, headers, out)
}

// send accepts a path, or a full URL on the same server (for "next page"
// links). The headers are set last, so they win over the usual ones. An answer
// is read as JSON, unless out is a *[]byte.
func (a *api) send(ctx context.Context, method, path string, q url.Values, payload []byte, headers map[string]string, out any) error {
	target := a.base.String() + path
	if strings.HasPrefix(path, "http://") || strings.HasPrefix(path, "https://") {
		u, err := url.Parse(path)
		if err != nil || u.Host != a.base.Host || u.Scheme != a.base.Scheme {
			return errors.New("The server gave a link to another address, so Safa did not follow it.")
		}
		target = path
	}
	if len(q) > 0 {
		target += "?" + q.Encode()
	}
	for try := 0; ; try++ {
		req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(payload))
		if err != nil {
			return err
		}
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", "Safa")
		a.auth(req)
		for name, value := range headers {
			req.Header.Set(name, value)
		}
		res, err := a.client.Do(req)
		if err != nil {
			var ue *url.Error
			if errors.As(err, &ue) {
				err = ue.Err // leaves out the URL
			}
			return fmt.Errorf("Could not reach %s: %w", a.base.Host, err)
		}
		data, err := io.ReadAll(io.LimitReader(res.Body, maxBody))
		res.Body.Close()
		if err != nil {
			return fmt.Errorf("Could not read the answer from %s: %w", a.base.Host, err)
		}
		if res.StatusCode == 429 && try < 2 {
			if wait := retryAfter(res.Header.Get("Retry-After")); wait <= time.Minute {
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(wait):
					continue
				}
			}
		}
		if res.StatusCode >= 300 {
			return &statusError{res.StatusCode, string(data)}
		}
		if raw, ok := out.(*[]byte); ok {
			*raw = data
			return nil
		}
		if out == nil || len(data) == 0 {
			return nil
		}
		if err := json.Unmarshal(data, out); err != nil {
			return fmt.Errorf("%s sent an answer Safa could not read.", a.base.Host)
		}
		return nil
	}
}

func retryAfter(v string) time.Duration {
	n, err := strconv.Atoi(v)
	if err != nil || n < 1 {
		n = 2
	}
	return time.Duration(n) * time.Second
}

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return strings.TrimSpace(string(r[:n])) + "…"
}
