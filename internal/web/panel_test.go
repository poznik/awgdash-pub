package web

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/poznik/awgdash-pub/internal/store"
)

func TestPanelSections(t *testing.T) {
	e := newEnv(t)
	if r, _ := e.get(t, "/panel/data/today"); r.StatusCode != 303 {
		t.Fatal(r.Status)
	}
	csrf := e.login(t)
	if r, _ := e.withHost(t, "portal.example.com", "/panel/data/today"); r.StatusCode != 404 {
		t.Fatal(r.Status)
	}
	if r, _ := e.post(t, "/panel/rules", url.Values{}); r.StatusCode != 403 {
		t.Fatal(r.Status)
	}
	id, token, err := e.store.CreateUser(context.Background(), store.User{Name: "Проверка", Status: "active", MaxDevices: 3})
	if err != nil {
		t.Fatal(err)
	}
	for _, route := range []string{"/", "/users", "/devices", "/users/orphans", "/users?trash=1", "/devices/1", "/events", "/servers/de", "/settings", "/settings/traffic", "/settings/traffic/observations"} {
		req, _ := http.NewRequest("GET", e.srv.URL+route, nil)
		req.Header.Set("Accept", "text/html")
		r, body := e.do(t, req)
		if r.StatusCode != 200 || !strings.Contains(body, "data-panel=") || !strings.Contains(body, csrf) || strings.Contains(body, "Локальный стенд") {
			t.Fatalf("каркас %s: %s", route, r.Status)
		}
	}
	for _, view := range []string{"today", "users", "node?slug=de", "history?id=" + itoa(id), "profile", "limits", "journal", "observations", "settings", "pulse"} {
		r, body := e.get(t, "/panel/data/"+view)
		if r.StatusCode != 200 || !json.Valid([]byte(body)) {
			var raw []byte
			err := e.store.ReadDB().QueryRow(panelQuery, sql.Named("view", "today"), sql.Named("owner", 0), sql.Named("slug", ""), sql.Named("policy", "null")).Scan(&raw)
			t.Fatalf("%s %s %v", view, r.Status, err)
		}
		if strings.Contains(body, token) || strings.Contains(body, csrf) || strings.Contains(body, "private_key") || r.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("лишние данные", view)
		}
		if view == "today" {
			var data struct{ At, Midnight, System int64 }
			if err := json.Unmarshal([]byte(body), &data); err != nil || data.At == 0 ||
				data.Midnight != data.At/86400*86400 || data.System != 0 {
				t.Fatalf("ожидалась полночь UTC и отсутствие служебной записи, получено %+v, ошибка %v", data, err)
			}
		}
	}
	if r, b := e.post(t, "/panel/users/"+itoa(id)+"/link", url.Values{"csrf": {csrf}}); r.StatusCode != 200 || !strings.Contains(b, token) {
		t.Fatal("ссылка", r.Status)
	}
}

func TestPanelSampleGapNotification(t *testing.T) {
	e := newEnv(t)
	form := url.Values{"csrf": {e.login(t)}, "enabled": {"on"}, "off_counters_reset": {"on"}}
	type flags struct{ Off []string }
	for _, off := range []bool{true, false} {
		if off {
			form.Set("off_sample_gap", "on")
		} else {
			form.Del("off_sample_gap")
		}
		if r, _ := e.post(t, "/settings/notify", form); r.StatusCode != http.StatusSeeOther {
			t.Fatal(r.Status)
		}
		for _, path := range []string{"/panel/settings", "/panel/data/settings"} {
			r, body := e.get(t, path)
			var data struct {
				Config      flags
				Preferences struct{ Notify flags }
			}
			if err := json.Unmarshal([]byte(body), &data); err != nil || r.StatusCode != http.StatusOK {
				t.Fatalf("%s: %s, %v", path, r.Status, err)
			}
			cfg := data.Config
			if path == "/panel/data/settings" {
				cfg = data.Preferences.Notify
			}
			if slices.Contains(cfg.Off, "sample_gap") != off || !slices.Contains(cfg.Off, "counters_reset") {
				t.Fatalf("%s: отключены %v, off_sample_gap=%t", path, cfg.Off, off)
			}
		}
	}
}

func TestPanelDirectoryFragments(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	for _, path := range []string{"/devices?q=test", "/users/orphans", "/users?trash=1"} {
		req, _ := http.NewRequest("GET", e.srv.URL+path, nil)
		req.Header.Set("Accept", "text/html")
		req.Header.Set("X-Awgdash-View", "panel")
		resp, html := e.do(t, req)
		if resp.StatusCode != 200 || resp.Header.Get("Cache-Control") != "no-store" || !strings.Contains(html, `class="directory-page"`) || strings.Contains(html, "<html") {
			t.Fatalf("фрагмент %s: %s", path, resp.Status)
		}
	}
}
