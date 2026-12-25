// Package traffic evaluates hypothetical traffic actions; it has no effectors.
package traffic

import (
	"fmt"
	"reflect"
)

const GB uint64 = 1_000_000_000

type Policy struct {
	WarnEnabled    bool   `json:"warn_enabled"`
	ShortEnabled   bool   `json:"short_enabled"`
	LongEnabled    bool   `json:"long_enabled"`
	PauseEnabled   bool   `json:"pause_enabled"`
	AnomalyEnabled bool   `json:"anomaly_enabled"`
	Warn15         uint64 `json:"warn15"`
	Warn60         uint64 `json:"warn60"`
	Short15        uint64 `json:"short15"`
	Short60        uint64 `json:"short60"`
	Short120       uint64 `json:"short120"`
	LongEnter      uint64 `json:"long_enter"`
	LongExit       uint64 `json:"long_exit"`
	PauseEnter     uint64 `json:"pause_enter"`
	PauseExit      uint64 `json:"pause_exit"`
	AnomalyMin     uint64 `json:"anomaly_min"`
	ShortDown      int    `json:"short_down"`
	ShortUp        int    `json:"short_up"`
	LongDown       int    `json:"long_down"`
	LongUp         int    `json:"long_up"`
	ShortMinutes   int    `json:"short_minutes"`
	AnomalyFactor  int    `json:"anomaly_factor"`
}
type Overrides struct {
	WarnEnabled    *bool   `json:"warn_enabled,omitempty"`
	ShortEnabled   *bool   `json:"short_enabled,omitempty"`
	LongEnabled    *bool   `json:"long_enabled,omitempty"`
	PauseEnabled   *bool   `json:"pause_enabled,omitempty"`
	AnomalyEnabled *bool   `json:"anomaly_enabled,omitempty"`
	Warn15         *uint64 `json:"warn15,omitempty"`
	Warn60         *uint64 `json:"warn60,omitempty"`
	Short15        *uint64 `json:"short15,omitempty"`
	Short60        *uint64 `json:"short60,omitempty"`
	Short120       *uint64 `json:"short120,omitempty"`
	LongEnter      *uint64 `json:"long_enter,omitempty"`
	LongExit       *uint64 `json:"long_exit,omitempty"`
	PauseEnter     *uint64 `json:"pause_enter,omitempty"`
	PauseExit      *uint64 `json:"pause_exit,omitempty"`
	AnomalyMin     *uint64 `json:"anomaly_min,omitempty"`
	ShortDown      *int    `json:"short_down,omitempty"`
	ShortUp        *int    `json:"short_up,omitempty"`
	LongDown       *int    `json:"long_down,omitempty"`
	LongUp         *int    `json:"long_up,omitempty"`
	ShortMinutes   *int    `json:"short_minutes,omitempty"`
	AnomalyFactor  *int    `json:"anomaly_factor,omitempty"`
}
type Field struct{ Name, Kind string }

func Fields() []Field {
	t := reflect.TypeFor[Policy]()
	out := make([]Field, 0, t.NumField())
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		out = append(out, Field{f.Tag.Get("json"), f.Type.Kind().String()})
	}
	return out
}

type Resolved struct {
	Policy
	Sources map[string]string
}

func DefaultPolicy() Policy {
	return Policy{WarnEnabled: true, ShortEnabled: true, LongEnabled: true, PauseEnabled: true, AnomalyEnabled: true, Warn15: 5 * GB, Warn60: 10 * GB, Short15: 10 * GB, Short60: 15 * GB, Short120: 25 * GB, LongEnter: 40 * GB, LongExit: 35 * GB, PauseEnter: 80 * GB, PauseExit: 60 * GB, AnomalyMin: 10 * GB, ShortDown: 10, ShortUp: 2, LongDown: 5, LongUp: 1, ShortMinutes: 60, AnomalyFactor: 8}
}
func Resolve(global Policy, user, device Overrides) Resolved {
	out := Resolved{Policy: global, Sources: map[string]string{}}
	dst := reflect.ValueOf(&out.Policy).Elem()
	u, d := reflect.ValueOf(user), reflect.ValueOf(device)
	for i, f := range Fields() {
		source := "global"
		if !d.Field(i).IsNil() {
			dst.Field(i).Set(d.Field(i).Elem())
			source = "device"
		} else if !u.Field(i).IsNil() {
			dst.Field(i).Set(u.Field(i).Elem())
			source = "user"
		}
		out.Sources[f.Name] = source
	}
	return out
}
func (p Policy) Validate() error {
	for i, f := range Fields() {
		v := reflect.ValueOf(p).Field(i)
		if (v.Kind() == reflect.Uint64 && (v.Uint() == 0 || v.Uint() > 1<<63-1)) || (v.Kind() == reflect.Int && (v.Int() <= 0 || v.Int() > 1_000_000)) {
			return fmt.Errorf("%s: value out of range", f.Name)
		}
	}
	if p.ShortMinutes > 1440 {
		return fmt.Errorf("short_minutes: exceeds 1440")
	}
	if p.Warn15 > p.Short15 || p.Warn60 > p.Short60 || p.Warn15 > p.Warn60 || p.Short15 > p.Short60 || p.Short60 > p.Short120 ||
		p.LongExit >= p.LongEnter || p.PauseExit >= p.PauseEnter || p.LongEnter >= p.PauseEnter ||
		p.LongExit > p.PauseExit {
		return fmt.Errorf("traffic rules: invalid order of thresholds or recovery thresholds")
	}
	return nil
}
