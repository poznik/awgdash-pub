package store

import (
	"errors"
	"testing"

	"github.com/poznik/awgdash-pub/internal/traffic"
)

func TestPanelRulesAtomic(t *testing.T) {
	s := openTest(t)
	ctx := t.Context()
	edge, err := s.UpsertLocalServer(ctx, "edge", "Edge")
	if err != nil {
		t.Fatal(err)
	}
	remote, err := s.AddServer(ctx, NewServer{Slug: "remote", NodePort: 18010})
	if err != nil {
		t.Fatal(err)
	}
	uid, _, err := s.CreateUser(ctx, User{Name: "Проверка"})
	if err != nil {
		t.Fatal(err)
	}
	load := func() TrafficConfig {
		c, err := s.TrafficConfig(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	before := load()
	if before.SystemUserID != 0 {
		t.Fatal("служебная запись не должна назначаться автоматически")
	}
	service, _, err := s.CreateUser(ctx, User{Name: "Служебная запись"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateTrafficRules(ctx, before.Version, TrafficRuleChange{SystemUserID: &service}, "test"); err != nil {
		t.Fatal(err)
	}
	before = load()
	next := before.Global
	next.ShortDown++
	if err := s.UpdatePanelRules(ctx, before.Version, "server", edge, PanelRules{Server: &next, Mode: "observe"}, ""); err != nil {
		t.Fatal(err)
	}
	c := load()
	if c.Global != next || c.Servers[remote.ID] != before.Global || c.Mode != "observe" {
		t.Fatal("пороги удалённого узла не должны меняться вместе с хабом")
	}
	on := true
	set := PanelRules{Value: &on}
	if err := s.UpdatePanelRules(ctx, before.Version, "unlimited", uid, set, ""); !errors.Is(err, ErrTrafficVersion) {
		t.Fatal("устаревшая форма", err)
	}
	if err := s.UpdatePanelRules(ctx, c.Version, "unlimited", service, set, ""); err == nil {
		t.Fatal("системный пользователь")
	}
	if err := s.UpdatePanelRules(ctx, c.Version, "server", edge, PanelRules{Server: &next, Mode: "enforce"}, ""); err == nil {
		t.Fatal("недопустимый режим")
	}
	patch := PanelRules{Personal: &traffic.Overrides{}, Budget: &traffic.Overrides{}, Enabled: &on, Members: map[int64]bool{900: true}}
	if err := s.UpdatePanelRules(ctx, c.Version, "user", uid, patch, ""); err == nil || load().BudgetEnabled[uid] {
		t.Fatal("частичное изменение бюджета")
	}
	if err := s.UpdatePanelRules(ctx, c.Version, "unlimited", uid, set, ""); err != nil {
		t.Fatal(err)
	}
	// Команда завершения опыта старой версии не знает новые поля.
	if _, err := s.db.Exec(`UPDATE traffic_policy SET config=json_set(json_remove(config,'$.Unlimited','$.Servers'),'$.Mode','off') WHERE id=1`); err != nil {
		t.Fatal(err)
	}
	c = load()
	if c.Mode != "off" || c.Servers[remote.ID] != before.Global || !c.Unlimited[uid] || c.Version != before.Version+2 {
		t.Fatal("потеря настроек после завершения опыта")
	}
}
