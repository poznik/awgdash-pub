package web

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"
)

type trafficBar struct {
	at      time.Time
	known   bool
	total   trafficAmount
	devices map[int64]trafficAmount
}

type trafficPlot struct {
	Width, Count      int
	Labels            []ChartLabel
	Scale             []string
	Tips, Gaps, Empty string
	Others            string
}

// В подсказку попадают только подпись и числа. Имена уже выведены
// с экранированием в легенде. В каждой тройке индекс в ней, ↓ и ↑.
type trafficTip struct {
	Label string      `json:"t"`
	Down  uint64      `json:"d"`
	Up    uint64      `json:"u"`
	Parts [][3]uint64 `json:"p,omitempty"`
	Gap   bool        `json:"g,omitempty"`
}

func (q trafficQuery) labels(t time.Time) (string, string) {
	switch q.Group {
	case "hour":
		if t.Before(q.From) {
			t = q.From
		}
		short := t.Format("15:04")
		return short, t.Format("02.01.2006 · 15:04 MST")
	case "month":
		months := [...]string{"янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"}
		start := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, t.Location())
		last := start.AddDate(0, 1, 0).Add(-time.Second)
		if start.Before(q.From) {
			start = q.From
		}
		if last.After(q.Until) {
			last = q.Until.Add(-time.Second)
		}
		return months[t.Month()-1] + " " + t.Format("06"), start.Format("02.01") + " – " + last.Format("02.01.2006")
	default:
		return t.Format("02.01"), t.Format("02.01.2006")
	}
}

func trafficBytes(n uint64) string {
	if n > 0 && n < 1000 {
		return fmt.Sprintf("%d Б", n)
	}
	return fmtBytes(n)
}

// Четыре равных деления, округлённых вверх. Для высот столбцов
// и подписей оси используется одна шкала.
func trafficScale(peak uint64) (float64, []string) {
	tick := math.Max(1, float64(peak)/4)
	power := math.Pow10(int(math.Floor(math.Log10(tick))))
	tick = math.Ceil(tick/power*2) * power / 2
	var scale []string
	for i := 4; i >= 0; i-- {
		value := uint64(math.Round(float64(i) * tick))
		label := trafficBytes(value)
		if value >= 1000 && value < 1_000_000 && value%1000 != 0 {
			label = fmt.Sprintf("%.1f КБ", float64(value)/1e3)
		}
		if number, unit, ok := strings.Cut(label, " "); ok {
			if strings.Contains(number, ".") {
				number = strings.TrimRight(strings.TrimRight(number, "0"), ".")
			}
			label = number + " " + unit
		}
		scale = append(scale, label)
	}
	return 4 * tick, scale
}

// Один путь SVG на устройство и отдельный на пропуски. На плотном
// графике не нужны тысячи элементов DOM и отдельные обработчики для них.
func (v *trafficView) draw(bars []trafficBar) {
	p := &v.Plot
	q := v.Query
	const height = 10000
	p.Width, p.Count = len(bars)*100, len(bars)
	var peak uint64
	var known bool
	for _, b := range bars {
		peak = max(peak, b.total.volume(q.Dir))
		known = known || b.known
	}
	if peak == 0 {
		p.Empty = "За этот период трафика не было"
		if !known {
			p.Empty = "За этот период нет данных наблюдения"
		}
		if len(v.Devices) == 0 {
			p.Empty = "У пользователя пока нет устройств"
		}
		if v.Window != "" && v.Volume > 0 {
			p.Empty = "В этой части графика нет трафика"
		} else if known && v.Total.Down+v.Total.Up > 0 {
			p.Empty = "Нет трафика в этом направлении"
		}
	}
	ceiling, scale := trafficScale(peak)
	p.Scale = scale
	paths := make([]strings.Builder, len(v.Devices))
	var gaps strings.Builder
	for j := range v.Devices {
		d := &v.Devices[j]
		if v.Volume == 0 || q.Device != 0 && !d.Selected {
			continue
		}
		d.Share = float64(d.volume(q.Dir)) / float64(v.Volume) * 100
	}
	// Для многих устройств одна полоса показывает лидера, вторая — точный
	// остаток. Полные итоги доступны в таблице, любой ряд открывается отдельно.
	combined := len(v.Devices) > 2 && q.Device == 0
	tips := make([]trafficTip, len(bars))
	step := (len(bars) + 6) / 7
	inset := 15
	if len(bars) > 20 {
		inset = 7
	}
	if len(bars) > 64 {
		inset = 3
	}
	if len(bars) < 4 {
		inset = 36
	}
	for i, b := range bars {
		short, stamp := q.labels(b.at)
		label := i%step == 0
		// На нескольких сутках произвольный шаг (например, 23 часа)
		// постепенно уводит подписи от полуночи.
		if q.Group == "hour" && len(bars) > 36 {
			label = b.at.Hour() == 0
			short = b.at.Format("02.01")
		}
		if label {
			p.Labels = append(p.Labels, ChartLabel{Pct: (float64(i) + 0.5) * 100 / float64(len(bars)), Text: short})
		}
		tips[i] = trafficTip{Label: stamp, Down: b.total.Down, Up: b.total.Up, Gap: !b.known}
		if !b.known {
			fmt.Fprintf(&gaps, "M%d 0h100v%dh-100Z", i*100, height)
			continue
		}
		var sum uint64
		y := height
		for j := range v.Devices {
			d := &v.Devices[j]
			a := b.devices[d.ID]
			idx := j
			if combined && j > 0 {
				if j > 1 {
					break
				}
				first := b.devices[v.Devices[0].ID]
				a = trafficAmount{Down: b.total.Down - first.Down, Up: b.total.Up - first.Up}
				idx = len(v.Devices)
			}
			if a.Down+a.Up == 0 {
				continue
			}
			tips[i].Parts = append(tips[i].Parts, [3]uint64{uint64(idx), a.Down, a.Up})
			sum += a.volume(q.Dir)
			top := height - int(math.Round(float64(sum)*height/ceiling))
			if top == y {
				continue
			}
			fmt.Fprintf(&paths[j], "M%d %dh%dV%dH%dZ", i*100+inset, y, 100-2*inset, top, i*100+inset)
			y = top
		}
	}
	for i := range paths {
		if combined && i == 1 {
			p.Others = paths[i].String()
		} else {
			v.Devices[i].Path = paths[i].String()
		}
	}
	p.Gaps = gaps.String()
	data, _ := json.Marshal(tips)
	p.Tips = string(data)
}
