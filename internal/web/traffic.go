package web

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
)

// Столбцы всегда охватывают ровно выбранный период в зоне панели.
// Например, при группировке недели по месяцам первый месяц может
// содержать только один день.
type trafficQuery struct {
	Range, Group, Dir string
	Device, Page      int64
	From, Until       time.Time
}

func trafficPeriod(v url.Values, now time.Time) (trafficQuery, error) {
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	q := trafficQuery{Range: v.Get("range"), Group: v.Get("group"), Dir: v.Get("dir"),
		Device: atoi64(v.Get("device")), Page: atoi64(v.Get("part")), Until: now.Add(time.Second)}
	auto := "day"
	switch q.Range {
	case "day":
		q.From = now.Add(-24 * time.Hour)
		auto = "hour"
	case "month":
		q.From = today.AddDate(0, 0, -29)
	case "quarter":
		q.From = today.AddDate(0, 0, -89)
	case "year":
		q.From = today.AddDate(0, 0, 1-today.Day()).AddDate(0, -11, 0)
		auto = "month"
	case "custom":
		start, err1 := time.ParseInLocation(time.DateOnly, v.Get("from"), now.Location())
		last, err2 := time.ParseInLocation(time.DateOnly, v.Get("to"), now.Location())
		if err1 != nil || err2 != nil || start.Year() < 1970 || last.Before(start) || last.After(today) || !last.Before(start.AddDate(0, 0, 366)) {
			return q, fmt.Errorf("Выберите даты по порядку, не позже сегодняшнего дня и не больше 366 дней подряд.")
		}
		q.From = start
		if last.Before(today) {
			q.Until = last.AddDate(0, 0, 1)
		}
		if last.Equal(start) {
			auto = "hour"
		}
		if last.After(start.AddDate(0, 0, 90)) {
			auto = "month"
		}
	default:
		q.Range, q.From = "week", today.AddDate(0, 0, -6)
	}
	if q.Group != "hour" && q.Group != "day" && q.Group != "month" {
		q.Group = auto
	}
	if q.Dir != "down" && q.Dir != "up" {
		q.Dir = "total"
	}
	return q, nil
}

func (q trafficQuery) link() string {
	v := url.Values{"range": {q.Range}, "group": {q.Group}, "dir": {q.Dir}}
	if q.Range == "custom" {
		v.Set("from", q.From.Format(time.DateOnly))
		v.Set("to", q.Until.Add(-time.Second).Format(time.DateOnly))
	}
	if q.Device > 0 {
		v.Set("device", itoa(q.Device))
	}
	if q.Page > 0 {
		v.Set("part", itoa(q.Page))
	}
	return "?" + v.Encode() + "#traffic"
}

type trafficLink struct {
	Text, URL string
	Active    bool
}

type trafficAmount struct{ Down, Up uint64 }

func (a *trafficAmount) add(b trafficAmount) {
	a.Down += b.Down
	a.Up += b.Up
}

func (a trafficAmount) volume(dir string) uint64 {
	switch dir {
	case "down":
		return a.Down
	case "up":
		return a.Up
	default:
		return a.Down + a.Up
	}
}

type trafficDevice struct {
	ID               int64
	Name, Color, URL string
	Selected         bool
	trafficAmount
	Share float64
	Path  string
}

type trafficView struct {
	Query                           trafficQuery
	Periods, Groups, Modes          []trafficLink
	Start, End, Today, Period, Zone string
	Previous, Next, Window          string
	Devices                         []trafficDevice
	Selected, Clear, Error          string
	Total                           trafficAmount
	Volume                          uint64
	Plot                            trafficPlot
}

// Смена фильтра идёт через ту же закрытую карточку. Не перечитываем
// формы, журнал и статистику состояний устройств ради одного графика.
func (s *Server) trafficFragment(ctx context.Context, w http.ResponseWriter, r *http.Request, now time.Time) {
	id := atoi64(r.PathValue("id"))
	if _, err := s.Hub.Store.UserByID(ctx, id); err != nil || id <= 0 {
		http.NotFound(w, r)
		return
	}
	devices, err := s.Hub.Store.DevicesByUser(ctx, id)
	if err != nil {
		s.fail(w, err)
		return
	}
	v, err := s.userTraffic(ctx, id, devices, r.URL.Query(), now)
	if err != nil {
		s.fail(w, err)
		return
	}
	s.renderPartial(w, "user-traffic", v)
}

func (s *Server) userTraffic(ctx context.Context, id int64, devices []store.Device, values url.Values, now time.Time) (trafficView, error) {
	now = now.In(s.TZ)
	q, invalid := trafficPeriod(values, now)
	if invalid != nil {
		q, _ = trafficPeriod(nil, now)
	}
	hours, alive, err := s.Hub.Store.UserTraffic(ctx, id, s.Hub.ServerID, q.From, q.Until, now)
	if err != nil {
		return trafficView{}, err
	}
	v := buildTraffic(q, now, devices, hours, alive)
	if invalid != nil {
		v.Error = invalid.Error()
	}
	return v, nil
}

func (v *trafficView) controls(now time.Time) {
	q := v.Query
	v.Start, v.End, v.Today = q.From.Format(time.DateOnly), q.Until.Add(-time.Second).Format(time.DateOnly), now.Format(time.DateOnly)
	v.Period = q.From.Format("02.01.2006") + " – " + q.Until.Add(-time.Second).Format("02.01.2006")
	if q.Range == "day" {
		v.Period = q.From.Format("02.01 15:04") + " – " + now.Format("02.01 15:04")
	}
	v.Zone = now.Location().String()
	for _, r := range [][3]string{{"day", "24 часа", "hour"}, {"week", "7 дней", "day"}, {"month", "30 дней", "day"}, {"quarter", "90 дней", "day"}, {"year", "12 мес.", "month"}} {
		other := q
		other.Range, other.Group, other.Page = r[0], r[2], 0
		v.Periods = append(v.Periods, trafficLink{r[1], other.link(), q.Range == r[0]})
	}
	for _, g := range [][2]string{{"hour", "Час"}, {"day", "День"}, {"month", "Месяц"}} {
		other := q
		other.Group, other.Page = g[0], 0
		v.Groups = append(v.Groups, trafficLink{g[1], other.link(), q.Group == g[0]})
	}
	for _, d := range [][2]string{{"total", "Всего"}, {"down", "↓ Скачано"}, {"up", "↑ Отдано"}} {
		other := q
		other.Dir = d[0]
		v.Modes = append(v.Modes, trafficLink{d[1], other.link(), q.Dir == d[0]})
	}
}

func buildTraffic(q trafficQuery, now time.Time, devices []store.Device, hours []store.DeviceHour, alive map[int64]bool) trafficView {
	var v trafficView
	names := make(map[int64]string, len(devices))
	for _, d := range devices {
		names[d.ID] = d.Name
	}
	if _, ok := names[q.Device]; !ok {
		q.Device = 0
	}
	if q.Device != 0 {
		v.Selected = names[q.Device]
	}
	for id, name := range names {
		v.Devices = append(v.Devices, trafficDevice{ID: id, Name: name})
	}
	sort.Slice(v.Devices, func(i, j int) bool { return v.Devices[i].ID < v.Devices[j].ID })

	// Границы идут по календарю. Карта часов сохраняет различие двух
	// одинаково подписанных часов при переходе на зимнее время.
	var bars []trafficBar
	byHour := map[int64]int{}
	first := q.From.Truncate(time.Hour)
	if q.Range != "day" && first.Before(q.From) {
		// Для зон с получасовым смещением относим целый час
		// к местной дате его начала, как и в PeerDays.
		first = first.Add(time.Hour)
	}
	for t := first; t.Unix() < q.Until.Unix(); t = t.Add(time.Hour) {
		if len(bars) == 0 || q.Group == "hour" || t.Month() != bars[len(bars)-1].at.Month() || (q.Group == "day" && t.Day() != bars[len(bars)-1].at.Day()) {
			bars = append(bars, trafficBar{at: t})
		}
		i := len(bars) - 1
		byHour[t.Unix()] = i
		if alive[t.Unix()] {
			bars[i].known = true
		}
	}
	totals := make(map[int64]trafficAmount)
	for _, h := range hours {
		i, ok := byHour[h.TS]
		if _, mine := names[h.DeviceID]; !mine || !ok {
			continue
		}
		amount := trafficAmount{Down: h.Tx, Up: h.Rx}
		a := totals[h.DeviceID]
		a.add(amount)
		totals[h.DeviceID] = a
		b := &bars[i]
		b.known = true
		if q.Device != 0 && q.Device != h.DeviceID {
			continue
		}
		if b.devices == nil {
			b.devices = make(map[int64]trafficAmount)
		}
		part := b.devices[h.DeviceID]
		part.add(amount)
		b.devices[h.DeviceID] = part
		b.total.add(amount)
		v.Total.add(amount)
	}
	v.Volume = v.Total.volume(q.Dir)
	bars = v.window(&q, bars)
	v.Query = q
	v.controls(now)
	clear := q
	clear.Device = 0
	v.Clear = clear.link()
	for i := range v.Devices {
		d := &v.Devices[i]
		d.trafficAmount = totals[d.ID]
		d.Selected = d.ID == q.Device
		link := q
		link.Device = d.ID
		if d.Selected {
			link.Device = 0
		}
		d.URL = link.link()
	}
	sort.SliceStable(v.Devices, func(i, j int) bool {
		return v.Devices[i].volume(q.Dir) > v.Devices[j].volume(q.Dir)
	})
	for i := range v.Devices {
		d := &v.Devices[i]
		d.Color = "#d6d3cc"
		if d.Selected || (i == 0 && q.Device == 0) {
			d.Color = "#d97757"
		}
	}
	v.draw(bars)
	return v
}

// Оставляем каждый столбец самостоятельным даже на длинных интервалах.
// Справа всегда итоги всего периода. Сначала показываем его конец.
func (v *trafficView) window(q *trafficQuery, bars []trafficBar) []trafficBar {
	const size = 168
	if q.Page < 0 || q.Page > int64((len(bars)-1)/size) {
		q.Page = 0
	}
	if len(bars) <= size {
		return bars
	}
	end := len(bars) - int(q.Page)*size
	start := max(0, end-size)
	part := *q
	if start > 0 {
		part.Page = q.Page + 1
		v.Previous = part.link()
	}
	if q.Page > 0 {
		part.Page = q.Page - 1
		v.Next = part.link()
	}
	layout := "02.01.06"
	if q.Group == "hour" {
		layout += " 15:04"
	}
	v.Window = bars[start].at.Format(layout) + " – " + bars[end-1].at.Format(layout)
	return bars[start:end]
}
