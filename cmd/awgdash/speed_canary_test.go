//go:build linux && speedcanary

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/clientconf"
	"github.com/poznik/awgdash-pub/internal/config"
	"github.com/poznik/awgdash-pub/internal/hub"
	"github.com/poznik/awgdash-pub/internal/store"
)

// Отдельная тестовая сборка. Секреты остаются на хабе в приватном tmpfs.
// Работает до включения режима throttle и снимает только собственный пир.
func TestSpeedCanary(t *testing.T) {
	dir := os.Getenv("AWGDASH_CANARY_DIR")
	if dir == "" {
		t.Skip("только для разовой проверки на хабе")
	}
	if !strings.HasPrefix(dir, "/run/awgdash-canary-") || filepath.Clean(dir) != dir {
		t.Fatal("неверный каталог")
	}
	c, err := config.Load()
	if err != nil || c.ServerSlug != "edge" || c.Mode != "hub" {
		t.Fatal("нужен хаб edge")
	}
	code := withHub(c, func(ctx context.Context, h *hub.Hub, s *store.Store) int {
		target, e := findInterface(ctx, s, "awg-edge")
		if e != nil || target.Mode != "own" || target.ServerID != h.ServerID {
			t.Fatal("нет локального клиентского входа")
		}
		rules, e := s.TrafficConfig(ctx)
		if e != nil || rules.Mode == "throttle" {
			t.Fatal("проверка возможна только до включения")
		}
		const actor = "operator:speed-check"
		u, _, e := h.CreateUser(ctx, hub.NewUser{Name: fmt.Sprintf("Speed check %d", time.Now().Unix()), MaxDevices: 1, InterfaceID: target.ID, Allowed: []int64{target.ID}, ExpiresAt: time.Now().Add(5 * time.Minute), Actor: actor})
		if e != nil {
			t.Fatal(e)
		}
		defer func() {
			if e := h.DeleteUser(ctx, u.ID, actor, ""); e != nil {
				t.Errorf("не снят тестовый профиль пользователя %d: %v", u.ID, e)
			}
		}()
		d, e := h.CreateDevice(ctx, hub.NewDevice{UserID: u.ID, InterfaceID: target.ID, Name: "Speed check", CreatedBy: "admin", Actor: actor})
		if e != nil {
			t.Fatal(e)
		}
		conf, e := clientconf.Build(target, d, store.Endpoint{Host: "127.0.0.1", Port: target.ListenPort})
		if e != nil {
			t.Fatal(e)
		}
		b, e := json.Marshal(map[string]any{"config": conf, "id": d.ID, "ip": d.Address, "version": rules.Version})
		if e != nil {
			t.Fatal(e)
		}
		temp := filepath.Join(dir, "client.tmp")
		path := filepath.Join(dir, "client")
		if e = os.WriteFile(temp, b, 0600); e != nil {
			t.Fatal(e)
		}
		if e = os.Rename(temp, path); e != nil {
			t.Fatal(e)
		}
		defer os.Remove(path)
		for i := 0; i < 950; i++ {
			if _, e = os.Stat(filepath.Join(dir, "done")); e == nil {
				return 0
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatal("таймаут проверки скорости")
		return 1
	})
	if code != 0 {
		t.Fatal(code)
	}
}
