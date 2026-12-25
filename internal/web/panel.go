package web

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/version"
)

// В бинарник входят только клиентские модули. Сервер стенда и его данные
// находятся вне дерева пакета.
//
//go:embed panel/*.js panel/*.mjs panel/*.svg panel/*.css
var panelFiles embed.FS

//go:embed panel.sql
var panelQuery string

type panelLink struct{ Path, Title, Key string }

var panelMenu = []panelLink{
	{"/", "Сегодня", "today"}, {"/servers", "Парк", "servers"}, {"/users", "Пользователи", "users"},
	{"/events", "Журнал", "journal"}, {"/settings/traffic", "Лимиты", "limits"}, {"/settings", "Настройки", "settings"},
}

type panelNode struct {
	Slug, Title, Flag string
	Current           bool
}

var panelAssets = sync.OnceValues(func() (string, map[string]asset) {
	// Общее имя каталога меняется также при изменении импортируемого модуля.
	hash := sha256.New()
	files, _ := panelFiles.ReadDir("panel")
	assets := map[string]asset{}
	for _, f := range files {
		name := f.Name()
		body, _ := panelFiles.ReadFile("panel/" + name)
		hash.Write([]byte(name))
		hash.Write(body)
		mime := map[string]string{".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml"}[path.Ext(name)]
		var buf bytes.Buffer
		z := gzip.NewWriter(&buf)
		z.Write(body)
		z.Close()
		assets[name] = asset{body: body, ctype: mime, gz: buf.Bytes()}
	}
	return fmt.Sprintf("/ui/%x/", hash.Sum(nil)[:8]), assets
})

func (s *Server) registerPanel(mux *http.ServeMux) {
	prefix, assets := panelAssets()
	s.panelPrefix = prefix
	serve := func(w http.ResponseWriter, r *http.Request) {
		a, ok := assets[path.Base(r.URL.Path)]
		if !ok || !s.hostAllowed(r) {
			http.NotFound(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, s.panelPrefix) {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		w.Header().Set("Content-Type", a.ctype)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Add("Vary", "Accept-Encoding")
		if acceptsGzip(r.Header.Values("Accept-Encoding")) {
			w.Header().Set("Content-Encoding", "gzip")
			w.Write(a.gz)
		} else {
			w.Write(a.body)
		}
	}
	mux.HandleFunc("GET "+s.panelPrefix+"{file}", serve)
	for _, name := range []string{"icons.svg", "today-icons.svg", "horizon.svg"} {
		mux.HandleFunc("GET /"+name, serve)
	}
	mux.HandleFunc("GET /settings/traffic/observations", s.guard(s.panelShell))
	mux.HandleFunc("GET /servers", s.guard(s.panelShell))
	mux.HandleFunc("GET /panel/data/{view}", s.guard(s.panelData))
	mux.HandleFunc("POST /panel/users/{id}/link", s.guard(s.panelLink))
	mux.HandleFunc("POST /panel/devices/{id}/config", s.guard(s.panelConfig))
	mux.HandleFunc("POST /panel/rules", s.guard(s.panelRules))
	mux.HandleFunc("POST /panel/interfaces/{name}/plan", s.guard(s.panelPlan))
	mux.HandleFunc("POST /panel/interfaces/{name}/connection", s.guard(s.panelConnection))
	mux.HandleFunc("POST /panel/login", s.guard(s.panelLogin))
	mux.HandleFunc("GET /panel/settings", s.guard(s.panelSettings))
}

// Полноценная навигация браузера получает новый интерфейс. Для старых
// ссылок с фильтрами, фрагментов и работы без JS оставляем серверный HTML.
func wantsPanel(r *http.Request) bool {
	return strings.Contains(r.Header.Get("Accept"), "text/html") && !r.URL.Query().Has("classic") && r.Header.Get("X-User-Traffic") == ""
}

func (s *Server) panelPage(fallback func(http.ResponseWriter, *http.Request, sessionCtx)) http.HandlerFunc {
	return s.guard(func(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
		w.Header().Add("Vary", "Accept")
		if !wantsPanel(r) {
			fallback(w, r, sc)
			return
		}
		switch {
		case r.URL.Path == "/users" && r.URL.Query().Get("trash") == "1":
			s.panelTrash(w, r, sc)
		case strings.HasSuffix(r.URL.Path, "/devices/new"):
			http.Redirect(w, r, "/users?new="+itoa(atoi64(r.PathValue("id"))), http.StatusSeeOther)
		case strings.HasPrefix(r.URL.Path, "/interfaces/"):
			i, err := s.interfaceRef(r.Context(), r.PathValue("name"))
			if err != nil {
				http.NotFound(w, r)
				return
			}
			n, err := s.Hub.Store.ServerByID(r.Context(), i.ServerID)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			http.Redirect(w, r, "/servers/"+n.Slug+"?interface="+itoa(i.ID), http.StatusSeeOther)
		case r.URL.Path == "/interfaces" || r.URL.Path == "/server":
			http.Redirect(w, r, "/servers", http.StatusSeeOther)
		default:
			s.panelShell(w, r, sc)
		}
	})
}

func (s *Server) panelShell(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	s.panelFrame(w, r, sc, "", nil)
}

func (s *Server) panelFrame(w http.ResponseWriter, r *http.Request, sc sessionCtx, section string, list any) {
	if section != "" && r.Header.Get("X-Awgdash-View") == "panel" {
		s.render(w, "panel-directory", map[string]any{
			"Path": r.URL.Path, "List": list, "CSRF": sc.Session.CSRF,
		})
		return
	}
	servers, err := s.Hub.Store.Servers(r.Context())
	if err != nil {
		http.Error(w, "Не удалось прочитать список узлов", 500)
		return
	}
	var active, retired []panelNode
	slug := r.PathValue("slug")
	var selected, view, title string
	for _, m := range panelMenu {
		if r.URL.Path == m.Path || m.Key == "users" && (strings.HasPrefix(r.URL.Path, "/users/") || strings.HasPrefix(r.URL.Path, "/devices/")) || m.Key == "limits" && r.URL.Path == "/settings/traffic/observations" {
			selected, view, title = m.Key, m.Key, m.Title
		}
	}
	if strings.HasSuffix(r.URL.Path, "/observations") {
		view = "observations"
	}
	archive := false
	for _, n := range servers {
		if !n.Enabled && !n.Retired() {
			continue
		}
		flag := strings.ToLower(n.Country)
		if flag != "ru" && flag != "fi" && flag != "nl" {
			flag = "server"
		}
		item := panelNode{n.Slug, n.Title, flag, slug == n.Slug}
		if item.Title == "" {
			item.Title = n.Slug
		}
		if item.Current {
			view, title, archive = "node-"+slug, item.Title, n.Retired()
		}
		if n.Retired() {
			retired = append(retired, item)
		} else {
			active = append(active, item)
		}
	}
	if section != "" {
		selected, view, title = "users", "directory", section
	}
	if view == "" {
		http.NotFound(w, r)
		return
	}
	if view == "servers" {
		if len(active) > 0 {
			http.Redirect(w, r, "/servers/"+active[0].Slug, http.StatusSeeOther)
		} else {
			http.Redirect(w, r, "/interfaces?classic=1", http.StatusSeeOther)
		}
		return
	}
	q := r.URL.Query()
	q.Set("classic", "1")
	fallback := r.URL.Path + "?" + q.Encode()
	if view == "observations" {
		fallback = "/settings/traffic?classic=1"
	}
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
	s.render(w, "panel.html", map[string]any{
		"Path": r.URL.Path, "List": list, "Title": title, "View": view, "Selected": selected, "Menu": panelMenu, "Active": active, "Retired": retired, "Archive": archive, "Node": slug,
		"Brand": s.Brand(), "Name": sc.Admin.Username, "Initial": initial(sc.Admin.Username), "Address": s.requestHost(r),
		"CSRF": sc.Session.CSRF, "Version": version.Version, "Prefix": s.panelPrefix, "Fallback": fallback,
	})
}

func panelJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(v)
}

func (s *Server) panelData(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	view := r.PathValue("view")
	var owner int64
	var slug string
	switch view {
	case "today", "users", "journal", "observations", "profile", "limits", "settings", "pulse":
	case "node":
		slug = r.URL.Query().Get("slug")
		if slug == "" {
			http.NotFound(w, r)
			return
		}
	case "history":
		owner = atoi64(r.URL.Query().Get("id"))
		if owner <= 0 {
			http.NotFound(w, r)
			return
		}
	default:
		http.NotFound(w, r)
		return
	}
	policy := "null"
	if view == "profile" || view == "limits" {
		cfg, err := s.Hub.Store.TrafficConfig(ctx)
		if err != nil {
			http.Error(w, "Не удалось загрузить правила", 500)
			return
		}
		cfg.Exemptions = nil
		v, _ := json.Marshal(cfg)
		policy = string(v)
	}
	var raw []byte
	err := s.Hub.Store.ReadDB().QueryRowContext(ctx, panelQuery, sql.Named("view", view), sql.Named("slug", slug),
		sql.Named("owner", owner), sql.Named("policy", policy)).Scan(&raw)
	if err != nil {
		http.Error(w, "Не удалось получить данные раздела", 500)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Add("Vary", "Accept-Encoding")
	if acceptsGzip(r.Header.Values("Accept-Encoding")) {
		w.Header().Set("Content-Encoding", "gzip")
		z, _ := gzip.NewWriterLevel(w, gzip.BestSpeed)
		z.Write(raw)
		z.Close()
	} else {
		w.Write(raw)
	}
}

func (s *Server) panelConfig(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	cfg, err := s.Hub.DeviceConfig(r.Context(), atoi64(r.PathValue("id")), r.PostFormValue("ep"), store.ActorAdmin, s.clientIP(r))
	if err != nil {
		http.Error(w, err.Error(), 422)
		return
	}
	panelJSON(w, map[string]any{"text": cfg.Text, "svg": cfg.SVG, "name": cfg.FileName, "long": cfg.TooLong})
}

func (s *Server) panelLink(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	u, err := s.Hub.Store.UserByID(r.Context(), atoi64(r.PathValue("id")))
	if err != nil || u.Token == "" || u.Disabled() || u.Expired() || !u.DeletedAt.IsZero() {
		http.Error(w, "Действующая ссылка недоступна", 404)
		return
	}
	panelJSON(w, map[string]string{"url": s.portalLink(u.Token)})
}

func (s *Server) panelRules(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	var v store.PanelRules
	if err := json.Unmarshal([]byte(r.PostFormValue("changes")), &v); err != nil {
		http.Error(w, "Проверьте формат значений", 422)
		return
	}
	version := formInt64(r, "version")
	if v.Mode == "throttle" {
		if !s.Hub.SpeedAvailable() || s.Hub.SyncSpeed(r.Context()) != nil {
			http.Error(w, "Нет связи со службой скорости хаба", http.StatusServiceUnavailable)
			return
		}
	}
	if err := s.Hub.Store.UpdatePanelRules(r.Context(), version, r.PostFormValue("scope"), formInt64(r, "id"), v, s.clientIP(r)); err != nil {
		http.Error(w, err.Error(), 422)
		return
	}
	if err := s.Hub.RefreshSpeed(r.Context()); err != nil {
		s.Hub.Log.Warn("правила сохранены, нет подтверждения скорости", "err", err)
	}
	panelJSON(w, map[string]any{"version": version + 1})
}

func (s *Server) panelPlan(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	plan, err := s.Hub.PlanReconcile(ctx, atoi64(r.PathValue("name")))
	if err != nil {
		http.Error(w, err.Error(), 422)
		return
	}
	panelJSON(w, plan)
}

func (s *Server) panelConnection(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	var v struct {
		Endpoints    []store.Endpoint
		DNS, Allowed string
		Keepalive    int
	}
	if err := json.Unmarshal([]byte(r.PostFormValue("connection")), &v); err != nil || len(v.Endpoints) == 0 {
		http.Error(w, "Проверьте адреса подключения", 422)
		return
	}
	id := atoi64(r.PathValue("name"))
	if err := s.Hub.Store.SetPanelConnection(r.Context(), id, v.Endpoints, v.DNS, v.Keepalive, v.Allowed); err != nil {
		http.Error(w, err.Error(), 422)
		return
	}
	s.audit(r, store.ActorAdmin, "interface.connection", "interface", id, map[string]any{"keepalive": v.Keepalive})
	panelJSON(w, map[string]bool{"ok": true})
}

// Карточки удалённых пользователей и отдельных устройств в общей корзине.
type trashEntry struct {
	ID                int64
	Kind, Name, Owner string
	Deleted           time.Time
	WithOwner         bool
}

func (s *Server) panelTrash(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	rows, err := s.Hub.Store.ReadDB().QueryContext(r.Context(), `
      SELECT 'users',id,name,'',deleted_at,0 FROM users WHERE deleted_at IS NOT NULL
      UNION ALL
      SELECT 'devices',d.id,d.name,u.name,d.deleted_at,u.deleted_at IS NOT NULL
      FROM devices d JOIN users u ON u.id=d.user_id WHERE d.deleted_at IS NOT NULL
      ORDER BY 5 DESC,1 DESC,2`)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer rows.Close()
	var items []trashEntry
	for rows.Next() {
		var it trashEntry
		var ts int64
		if err := rows.Scan(&it.Kind, &it.ID, &it.Name, &it.Owner, &ts, &it.WithOwner); err != nil {
			s.fail(w, err)
			return
		}
		it.Deleted = time.Unix(ts, 0)
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		s.fail(w, err)
		return
	}
	s.panelFrame(w, r, sc, "Корзина", items)
}
