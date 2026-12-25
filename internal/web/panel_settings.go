package web

import (
	"net/http"
	"strings"
	"time"

	"github.com/poznik/awgdash-pub/internal/auth"
	"github.com/poznik/awgdash-pub/internal/qr"
	"github.com/poznik/awgdash-pub/internal/version"
)

func panelTime(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.Unix()
}

func (s *Server) panelSettings(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	ctx := r.Context()
	st := s.Hub.Store
	cfg := s.Hub.Cfg
	a := sc.Admin
	keys, err := st.Passkeys(ctx, a.ID)
	if err != nil {
		http.Error(w, "Не удалось прочитать ключи", 500)
		return
	}
	list := make([]map[string]any, 0, len(keys))
	for _, k := range keys {
		list = append(list, map[string]any{"id": k.ID, "name": k.Name, "domain": k.RPID, "created": panelTime(k.CreatedAt), "used": panelTime(k.LastUsedAt)})
	}
	notify, err := st.Notify(ctx)
	if err != nil {
		http.Error(w, "Не удалось прочитать настройки", 500)
		return
	}
	pending, oldest, err := st.PendingSummary(ctx)
	if err != nil {
		http.Error(w, "Не удалось проверить очередь", 500)
		return
	}
	delivery := map[string]any{"missing": s.Hub.Bot == nil, "pending": pending, "oldest": panelTime(oldest)}
	if bot := s.Hub.Bot; bot != nil {
		state := bot.Health()
		delivery["poll"] = panelTime(state.LastPoll)
		delivery["sent"] = panelTime(state.LastSend)
		delivery["label"] = state.Label
		delivery["problem"] = state.Problem
		delivery["retry"] = panelTime(state.Next)
	}
	var files []map[string]any
	if backups, err := s.Hub.Backups(); err == nil {
		files = make([]map[string]any, 0, len(backups))
		for _, f := range backups {
			kind := "config"
			if strings.HasPrefix(f.Name, "awgdash-full-") {
				kind = "full"
			}
			files = append(files, map[string]any{"name": f.Name, "kind": kind, "size": f.Size, "ts": panelTime(f.At)})
		}
	}
	panelJSON(w, map[string]any{
		"name": a.Username, "second": a.TOTPEnabled, "last": panelTime(a.LastLoginAt), "keys": list,
		"brand": s.Brand(), "version": version.Version, "admin": s.AdminHost, "portal": s.PortalHost,
		"tz": cfg.TZ, "sample": cfg.SampleEvery.String(), "dir": cfg.DataDir, "managers": strings.Join(cfg.ForeignManagers, ", "),
		"files": files, "encrypted": strings.TrimSpace(cfg.AgeRecipient) != "", "scp": cfg.BackupSCPTarget != "",
		"delivery": delivery, "defaults": false,
		"config": map[string]any{"enabled": notify.Enabled, "quiet": notify.QuietEnabled, "from": notify.QuietFrom, "to": notify.QuietTo,
			"disk": notify.DiskHigh, "mem": notify.MemHigh, "load": notify.LoadHigh, "spike": notify.SpikeGB, "drought": notify.DroughtMin, "off": append([]string{}, notify.Off...)},
	})
}

// Идентификаторы сеансов и ключи WebAuthn не сериализуем. Секрет TOTP
// нужен только во время привязки, до подтверждения одноразовым кодом.
func (s *Server) panelLogin(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	rows, err := s.Hub.Store.Sessions(r.Context(), sc.Admin.ID)
	if err != nil {
		http.Error(w, "Не удалось прочитать сеансы", 500)
		return
	}
	list := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		list = append(list, map[string]any{"ip": row.IP, "ua": row.UA, "current": row.ID == sc.Session.ID,
			"start": panelTime(row.CreatedAt), "last": panelTime(row.LastSeenAt), "end": panelTime(row.ExpiresAt)})
	}
	data := map[string]any{"sessions": list}
	if a := sc.Admin; !a.TOTPEnabled && a.TOTPSecret != "" {
		svg, err := qr.SVG(auth.TOTPURI("awgdash", a.Username, a.TOTPSecret))
		if err != nil {
			http.Error(w, "Не удалось создать QR", 500)
			return
		}
		data["qr"] = svg
		data["secret"] = a.TOTPSecret
	}
	panelJSON(w, data)
}
