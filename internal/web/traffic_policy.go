package web

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/traffic"
)

type trafficPolicyField struct {
	Name, Label, Value, Effective, Source string
	Bool, Inheritable                     bool
}

type trafficPolicyRow struct{ Subject, Action, Usage, Reason, Review, When string }

type trafficPager struct {
	Prev, Next string
	Page       int
}

type trafficPolicyData struct {
	CurrentNav, JournalNav                     trafficPager
	Replay                                     []string
	JournalDevice, JournalOwner, JournalReason string
	Participants                               []string
	Exemption                                  string
	Base
	Global, Owner, Device, Budget     bool
	Revision                          int64
	Back, Mode, FormError, BudgetLink string
	Fields, Pending                   []trafficPolicyField
	Preview                           []string
	Current, Journal                  []trafficPolicyRow
}

func (s *Server) registerTrafficPolicy(mux *http.ServeMux) {
	for _, route := range []string{"/settings/traffic", "/users/{id}/traffic-policy", "/users/{id}/traffic-budget", "/devices/{id}/traffic-policy"} {
		mux.HandleFunc("GET "+route, s.panelPage(s.trafficPolicy))
		mux.HandleFunc("POST "+route, s.guard(s.trafficPolicy))
	}
}

func trafficPolicyStrings(p any) map[string]json.RawMessage {
	data, _ := json.Marshal(p)
	var items map[string]json.RawMessage
	_ = json.Unmarshal(data, &items)
	return items
}

func trafficPolicyDisplay(value string) string {
	switch value {
	case "true":
		return "Включено"
	case "false":
		return "Выключено"
	case "":
		return "Как у родителя"
	default:
		return value
	}
}

func trafficPolicySource(source string) string {
	switch source {
	case "user":
		return "Пользователь"
	case "device":
		return "Устройство"
	case "budget":
		return "Бюджет владельца"
	default:
		return "Общие правила"
	}
}

func (s *Server) trafficPolicy(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	cfg, err := s.Hub.Store.TrafficConfig(ctx)
	if err != nil {
		s.fail(w, err)
		return
	}
	id := atoi64(r.PathValue("id"))
	d := trafficPolicyData{Revision: cfg.Version, Mode: cfg.Mode, Back: "/settings"}
	var scope string
	var userID int64
	var raw map[string]json.RawMessage
	var resolved traffic.Resolved
	title := "Ограничения трафика"
	switch {
	case strings.HasPrefix(r.URL.Path, "/users/"):
		u, e := s.Hub.Store.UserByID(ctx, id)
		if errors.Is(e, sql.ErrNoRows) || id <= 0 {
			http.NotFound(w, r)
			return
		}
		if e != nil {
			s.fail(w, e)
			return
		}
		if !u.DeletedAt.IsZero() {
			http.NotFound(w, r)
			return
		}
		d.Back, title = fmt.Sprintf("/users/%d", id), title+" · "+u.Name
		userID, scope = id, "user"
		d.BudgetLink = fmt.Sprintf("/users/%d/traffic-budget", id)
		if strings.HasSuffix(r.URL.Path, "/traffic-budget") {
			d.Owner, d.Budget, scope = true, cfg.BudgetEnabled[id], "budget"
			d.Back = fmt.Sprintf("/users/%d/traffic-policy", id)
			d.BudgetLink = ""
			title = "Бюджет трафика · " + u.Name
			devices, err := s.Hub.Store.DevicesByUser(ctx, id)
			if err != nil {
				s.fail(w, err)
				return
			}
			for _, dev := range devices {
				if dev.Active() && !cfg.BudgetExcluded[dev.ID] {
					d.Participants = append(d.Participants, dev.Name)
				}
			}
			raw, resolved = trafficPolicyStrings(cfg.Budget[id]), traffic.Resolve(cfg.Global, traffic.Overrides{}, cfg.Budget[id])
		}
		if scope == "user" {
			raw, resolved = trafficPolicyStrings(cfg.User[id]), traffic.Resolve(cfg.Global, cfg.User[id], traffic.Overrides{})
		}
	case strings.HasPrefix(r.URL.Path, "/devices/"):
		dev, e := s.Hub.Store.DeviceByID(ctx, id)
		if errors.Is(e, sql.ErrNoRows) || id <= 0 {
			http.NotFound(w, r)
			return
		}
		if e != nil {
			s.fail(w, e)
			return
		}
		if !dev.DeletedAt.IsZero() {
			http.NotFound(w, r)
			return
		}
		d.Back, title = fmt.Sprintf("/devices/%d", id), title+" · "+dev.Name
		d.Device, d.Budget, userID, scope = true, !cfg.BudgetExcluded[id], dev.UserID, "device"
		if ex, ok := cfg.Exemptions[id]; ok {
			if ex.UntilClear {
				d.Exemption = "До снятия текущего превышения"
			} else if ex.Until.After(time.Now()) {
				d.Exemption = "До " + ex.Until.In(s.TZ).Format("02.01.2006 15:04 MST")
			}
			if d.Exemption != "" && ex.IncludeBudget {
				d.Exemption += " · включая общий бюджет"
			}
		}
		raw, resolved = trafficPolicyStrings(cfg.Device[id]), traffic.Resolve(cfg.Global, cfg.User[userID], cfg.Device[id])
	default:
		d.Global = true
		raw, resolved = trafficPolicyStrings(cfg.Global), traffic.Resolve(cfg.Global, traffic.Overrides{}, traffic.Overrides{})
	}
	d.Base = s.base(r, &sc, title)
	d.JournalDevice = r.URL.Query().Get("device")
	d.JournalOwner = r.URL.Query().Get("owner")
	d.JournalReason = r.URL.Query().Get("reason")
	d.Section = "settings"
	if scope != "" {
		d.Section = "users"
	}
	effective := trafficPolicyStrings(resolved.Policy)
	for _, f := range traffic.Fields() {
		rawValue := string(raw[f.Name])
		if rawValue == "null" {
			rawValue = ""
		}
		d.Fields = append(d.Fields, trafficPolicyField{Name: f.Name, Label: trafficRuleLabel(f.Name), Value: rawValue, Bool: f.Kind == "bool", Inheritable: !d.Global, Effective: trafficPolicyDisplay(string(effective[f.Name])), Source: trafficPolicySource(resolved.Sources[f.Name])})
	}
	if r.Method == http.MethodPost {
		version, e := strconv.ParseInt(r.PostFormValue("version"), 10, 64)
		if e != nil || version != cfg.Version {
			d.FormError = "Правила изменились в другой вкладке. Сравните актуальные значения и отправьте форму заново."
			s.renderStatus(w, http.StatusConflict, "traffic-policy.html", d)
			return
		}
		body := map[string]json.RawMessage{}
		changes := store.TrafficRuleChange{Scope: scope, ID: id}
		intent := r.PostFormValue("intent")
		if d.Device && intent == "exemption" {
			if err := s.updateTrafficExemption(r, version, id, sc.Admin.Username); err != nil {
				d.FormError = err.Error()
				s.renderStatus(w, http.StatusUnprocessableEntity, "traffic-policy.html", d)
				return
			}
			http.Redirect(w, r, r.URL.Path+"?ok="+urlQueryEscape("Исключение обновлено"), http.StatusSeeOther)
			return
		}
		if d.Global && intent == "import-warning" {
			old, err := s.Hub.Store.Notify(ctx)
			if err != nil {
				s.fail(w, err)
				return
			}
			if old.SpikeGB <= 0 || old.SpikeGB >= 1e9 {
				http.Error(w, "Некорректный прежний порог", http.StatusUnprocessableEntity)
				return
			}
			for _, f := range d.Fields {
				r.PostForm.Set(f.Name, f.Value)
			}
			r.PostForm.Set("warn60", strconv.FormatUint(uint64(old.SpikeGB*1e9+0.5), 10))
			r.PostForm.Set("mode", cfg.Mode)
			intent = "preview"
		}
		if intent != "preview" && intent != "save" && (intent != "reset" || d.Global) {
			http.Error(w, "Неизвестное действие", http.StatusBadRequest)
			return
		}
		reset := intent == "reset" || (intent == "save" && !d.Global && r.PostFormValue("reset") == "1")
		if reset {
			d.Pending = append(d.Pending, trafficPolicyField{Name: "reset", Value: "1"})
		}
		for _, f := range d.Fields {
			v := strings.TrimSpace(r.PostFormValue(f.Name))
			if reset {
				v = ""
			}
			if v != "" || !f.Inheritable {
				valid := v == "true" || v == "false"
				if !f.Bool {
					_, e := strconv.ParseUint(v, 10, 64)
					valid = e == nil && json.Valid([]byte(v))
				}
				if !valid {
					d.FormError = "Проверьте значение: " + f.Label
					break
				}
				body[f.Name] = json.RawMessage(v)
			}
			d.Pending = append(d.Pending, trafficPolicyField{Name: f.Name, Value: v})
			if v != f.Value {
				d.Preview = append(d.Preview, fmt.Sprintf("%s: %s → %s", f.Label, trafficPolicyDisplay(f.Value), trafficPolicyDisplay(v)))
			}
		}
		encoded, _ := json.Marshal(body)
		if d.Global {
			mode := r.PostFormValue("mode")
			if mode != "off" && mode != "observe" && mode != "throttle" {
				d.FormError = "Неизвестный режим управления трафиком."
			}
			changes.Mode = &mode
			changes.Global = new(traffic.Policy)
			if e := json.Unmarshal(encoded, changes.Global); e != nil {
				d.FormError = "Проверьте числовые значения."
			}
			if d.FormError == "" {
				if e := changes.Global.Validate(); e != nil {
					d.FormError = e.Error()
				}
			}
			d.Pending = append(d.Pending, trafficPolicyField{Name: "mode", Value: mode})
			modeLabel := func(v string) string {
				if v == "throttle" {
					return "Замедление без блокировки"
				}
				if v == "observe" {
					return "Наблюдение"
				}
				return "Выключено"
			}
			if mode != cfg.Mode {
				d.Preview = append(d.Preview, "Режим: "+modeLabel(cfg.Mode)+" → "+modeLabel(mode))
			}
		} else {
			changes.Overrides = new(traffic.Overrides)
			if e := json.Unmarshal(encoded, changes.Overrides); e != nil {
				d.FormError = "Проверьте значения переопределений."
			}
			proposed := traffic.Resolve(cfg.Global, *changes.Overrides, traffic.Overrides{})
			if d.Device {
				proposed = traffic.Resolve(cfg.Global, cfg.User[userID], *changes.Overrides)
			}
			if d.FormError == "" {
				if e := proposed.Policy.Validate(); e != nil {
					d.FormError = e.Error()
				}
			}
			if d.Owner || d.Device {
				budget := r.PostFormValue("budget")
				if budget != "on" && budget != "off" {
					d.FormError = "Укажите участие в бюджете."
				}
				on := budget == "on"
				if d.Owner {
					changes.BudgetEnabled = &on
					if on != d.Budget {
						d.Preview = append(d.Preview, "Бюджет владельца: "+trafficPolicyDisplay(strconv.FormatBool(on)))
					}
				}
				if d.Device {
					excluded := !on
					changes.BudgetExcluded = &excluded
					if on != d.Budget {
						label := "Устройство не участвует в бюджете владельца"
						if on {
							label = "Устройство участвует в бюджете владельца"
						}
						d.Preview = append(d.Preview, label)
					}
				}
				d.Pending = append(d.Pending, trafficPolicyField{Name: "budget", Value: budget})
			}
		}
		if d.FormError != "" {
			d.Pending = nil
			s.renderStatus(w, http.StatusUnprocessableEntity, "traffic-policy.html", d)
			return
		}
		if intent == "save" {
			if changes.Mode != nil && *changes.Mode == "throttle" && (!s.Hub.SpeedAvailable() || s.Hub.SyncSpeed(ctx) != nil) {
				http.Error(w, "Нет связи со службой скорости хаба", http.StatusServiceUnavailable)
				return
			}
			if e := s.Hub.Store.UpdateTrafficRules(ctx, version, changes, sc.Admin.Username); e != nil {
				d.FormError = e.Error()
				d.Pending = nil
				s.renderStatus(w, http.StatusConflict, "traffic-policy.html", d)
				return
			}
			if err := s.Hub.RefreshSpeed(ctx); err != nil {
				s.Hub.Log.Warn("правила сохранены, нет подтверждения скорости", "err", err)
			}
			http.Redirect(w, r, r.URL.Path+"?ok="+urlQueryEscape("Правила наблюдения сохранены"), http.StatusSeeOther)
			return
		}
		replayCtx, stopReplay := context.WithTimeout(ctx, 1500*time.Millisecond)
		d.Replay = s.trafficReplayPreview(replayCtx, cfg, changes)
		stopReplay()
	}
	filter := store.TrafficFilter{Owner: userID, BudgetOnly: d.Owner}
	if d.Device {
		filter.Device = id
	}
	d.Current, d.CurrentNav, err = s.trafficPage(ctx, r, "current", filter)
	if err != nil {
		s.fail(w, err)
		return
	}
	if d.Global {
		for key, dest := range map[string]*int64{"device": &filter.Device, "owner": &filter.Owner} {
			if raw := r.URL.Query().Get(key); raw != "" {
				v, e := strconv.ParseInt(raw, 10, 64)
				if e != nil || v <= 0 {
					http.Error(w, "Нужен положительный номер", http.StatusBadRequest)
					return
				}
				*dest = v
			}
		}
	}
	if term := strings.TrimSpace(strings.ToLower(d.JournalReason)); term != "" {
		filter.Reasons = []string{}
		for key, label := range trafficReasonLabels {
			if strings.Contains(strings.ToLower(label), term) {
				filter.Reasons = append(filter.Reasons, key)
			}
			if strings.Contains("бюджет: "+strings.ToLower(label), term) {
				filter.Reasons = append(filter.Reasons, "budget:"+key)
			}
		}
	}
	d.Journal, d.JournalNav, err = s.trafficPage(ctx, r, "journal", filter)
	if err != nil {
		s.fail(w, err)
		return
	}
	s.render(w, "traffic-policy.html", d)
}

func (s *Server) trafficPage(ctx context.Context, r *http.Request, key string, filter store.TrafficFilter) ([]trafficPolicyRow, trafficPager, error) {
	const size = 15
	q := r.URL.Query()
	page, err := strconv.ParseInt(q.Get(key), 10, 32)
	if err != nil || page < 1 {
		page = 1
	}
	nav := trafficPager{Page: int(page)}
	items, err := s.Hub.Store.TrafficPage(ctx, key == "journal", filter, size+1, (nav.Page-1)*size)
	if err != nil {
		return nil, nav, err
	}
	link := func(n int) string {
		params := url.Values{}
		for _, name := range []string{"owner", "device", "reason", "journal", "current"} {
			if v := q.Get(name); v != "" {
				params.Set(name, v)
			}
		}
		params.Set(key, strconv.Itoa(n))
		return "?" + params.Encode() + "#" + key
	}
	if nav.Page > 1 {
		nav.Prev = link(nav.Page - 1)
	}
	if len(items) > size {
		nav.Next = link(nav.Page + 1)
		items = items[:size]
	}
	rows := make([]trafficPolicyRow, 0, len(items))
	for _, item := range items {
		rows = append(rows, trafficObservationRow(item, s.TZ))
	}
	return rows, nav, nil
}

var trafficReasonLabels = map[string]string{traffic.ReasonWarn: "Всплеск расхода", traffic.ReasonShort: "Короткий порог достигнут", traffic.ReasonLong: "Суточный порог достигнут", traffic.ReasonPause: "Суточный порог паузы достигнут", traffic.ReasonAnomaly: "Расход выше обычного", traffic.ReasonStale: "Замеры устарели", traffic.ReasonExempt: "Временное исключение", traffic.ReasonIneligible: "Вне области наблюдения", traffic.ReasonInvalid: "Ошибка в правилах"}

func trafficRuleLabel(name string) string {
	labels := map[string]string{
		"warn_enabled": "Предупреждать о всплеске", "warn15": "Предупреждение за 15 минут, байт", "warn60": "Предупреждение за час, байт",
		"short_enabled": "Короткое замедление", "short15": "Короткий порог за 15 минут, байт", "short60": "Короткий порог за час, байт", "short120": "Короткий порог за 2 часа, байт", "short_minutes": "Срок короткого замедления, мин",
		"long_enabled": "Суточное замедление", "long_enter": "Порог суточного замедления, байт", "long_exit": "Снятие суточного замедления ниже, байт",
		"pause_enabled": "Пауза доступа", "pause_enter": "Порог паузы, байт", "pause_exit": "Снятие паузы ниже, байт",
		"short_down": "Короткая ступень: скачивание, Мбит/с", "short_up": "Короткая ступень: отдача, Мбит/с", "long_down": "Суточная ступень: скачивание, Мбит/с", "long_up": "Суточная ступень: отдача, Мбит/с", "anomaly_min": "Минимальный дневной расход для аномалии, байт", "anomaly_factor": "Во сколько раз расход выше обычного", "anomaly_enabled": "Предупреждать об аномальном объёме",
	}
	if label, ok := labels[name]; ok {
		return label
	}
	return name
}
func (s *Server) portalTraffic(ctx context.Context, userID int64) map[int64]trafficPolicyRow {
	observations, err := s.Hub.Store.TrafficPage(ctx, false, store.TrafficFilter{Owner: userID}, -1, 0)
	if err != nil {
		return nil
	}
	rows := map[int64]trafficPolicyRow{}
	for _, o := range observations {
		if o.Scope != "device" || o.UserID != userID {
			continue
		}
		a := o.Decision.Action
		if !a.Pause && a.Down == 0 && a.Up == 0 && !o.Decision.Warning && !o.Decision.Anomaly {
			continue
		}
		row := trafficObservationRow(o, s.TZ)
		row.Reason = ""
		row.Subject = ""
		rows[o.ID] = row
	}
	return rows
}
func trafficObservationRow(o store.TrafficObservation, tz *time.Location) trafficPolicyRow {
	d := o.Decision
	row := trafficPolicyRow{Action: "Без ограничений", When: o.At.In(tz).Format("02.01 15:04")}
	if o.Scope == "budget" {
		row.Subject = fmt.Sprintf("Бюджет пользователя №%d", o.UserID)
	} else {
		row.Subject = fmt.Sprintf("Устройство №%d", o.ID)
	}
	switch {
	case d.Action.Pause:
		row.Action = "Пауза доступа"
	case d.Action.Down > 0 || d.Action.Up > 0:
		row.Action = fmt.Sprintf("Замедление до %d / %d Мбит/с", d.Action.Down, d.Action.Up)
	case d.Warning || d.Anomaly:
		row.Action = "Предупреждение"
	}
	u := d.Usage
	row.Usage = fmt.Sprintf("Скачивание и отдача: 15 мин %.2f ГБ · 1 ч %.2f ГБ · 2 ч %.2f ГБ · 24 ч %.2f ГБ", float64(u.M15)/1e9, float64(u.M60)/1e9, float64(u.M120)/1e9, float64(u.H24)/1e9)

	seen := map[string]bool{}
	var reasons []string
	for _, set := range [][]string{d.Reasons, d.Crossings} {
		for _, key := range set {
			label := trafficReasonLabels[strings.TrimPrefix(key, "budget:")]
			if strings.HasPrefix(key, "budget:") && label != "" {
				label = "Бюджет: " + label
			}
			if label != "" && !seen[key] {
				reasons = append(reasons, label)
				seen[key] = true
			}
		}
	}
	row.Reason = strings.Join(reasons, " · ")
	if o.Quality != "" && (seen[traffic.ReasonStale] || seen[traffic.ReasonIneligible]) {
		row.Reason += " · Данные требуют проверки"
	}
	p := d.State.Policy
	if !seen["budget:"+traffic.ReasonPause] && !seen["budget:"+traffic.ReasonLong] {
		if d.Action.Pause && p.PauseExit > 0 {
			row.Review = fmt.Sprintf("Пауза снимается ниже %.2f ГБ за 24 ч.", float64(p.PauseExit)/1e9)
		}
		if seen[traffic.ReasonLong] && p.LongExit > 0 {
			row.Review += fmt.Sprintf(" Суточное замедление снимается ниже %.2f ГБ за 24 ч.", float64(p.LongExit)/1e9)
		}
	}
	if !d.ReviewAt.IsZero() {
		row.Review += " Ожидаемый пересмотр без нового расхода: " + d.ReviewAt.In(tz).Format("02.01 15:04")
	}
	return row
}
func (s *Server) updateTrafficExemption(r *http.Request, version, id int64, actor string) error {
	ex := store.TrafficExemption{Reason: strings.TrimSpace(r.PostFormValue("reason")), IncludeBudget: r.PostFormValue("include_budget") == "yes"}
	switch r.PostFormValue("until") {
	case "remove":
		ex = store.TrafficExemption{}
	case "hour":
		ex.Until = time.Now().Add(time.Hour)
	case "clear":
		ex.UntilClear = true
	case "date":
		v, err := time.Parse(time.RFC3339, r.PostFormValue("until_at"))
		if err != nil {
			return errors.New("укажите срок в формате ГГГГ-ММ-ДДTЧЧ:ММ:СС+00:00")
		}
		ex.Until = v
	default:
		return errors.New("укажите срок исключения")
	}
	return s.Hub.Store.UpdateTrafficRules(r.Context(), version, store.TrafficRuleChange{Scope: "device", ID: id, Exemption: &ex}, actor)
}
