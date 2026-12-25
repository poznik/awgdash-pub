package hub

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
)

func TestArchiveSurvivesDiscoveryAndKeepsTraffic(t *testing.T) {
	ctx := context.Background()
	h, fake, i := testHub(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(h.discover(ctx))
	uid, _, err := h.Store.CreateUser(ctx, store.User{Name: "Анна", MaxDevices: 4})
	check(err)
	d, err := h.CreateDevice(ctx, NewDevice{UserID: uid, InterfaceID: i.ID, Name: "Планшет"})
	check(err)
	now := time.Now().Truncate(time.Hour)
	start := now.Add(-24 * time.Hour)
	_, err = h.Store.ApplySample(ctx, i.ID, start, []store.PeerSample{{PublicKey: d.PublicKey}}, time.Minute)
	check(err)
	_, err = h.Store.LinkPeers(ctx, i.ID)
	check(err)
	d, err = h.Store.DeviceByID(ctx, d.ID)
	check(err)
	if d.PeerID == 0 {
		t.Fatal("устройство без пира")
	}
	_, err = h.Store.DB().Exec("INSERT INTO traffic_1h (peer_id,bucket,rx,tx) VALUES (?,?,123,456)", d.PeerID, start.Unix())
	check(err)
	own(t, h, i)
	// Одноимённый интерфейс на другом узле должен остаться доступным.
	remote, err := h.Store.AddServer(ctx, store.NewServer{Slug: "two", Title: "Второй", SSHHost: "two", NodePort: 10089})
	check(err)
	second, err := h.Store.UpsertInterface(ctx, remote.ID, i.Name, store.InterfaceFacts{UnitActive: true})
	check(err)
	check(h.Store.SetInterfaceMode(ctx, second, ModeOwn))
	check(h.Store.SetInterfaceStatus(ctx, i.ID, "dump-error", false))
	fake.Calls = nil
	check(h.SetInterfaceArchived(ctx, i.ID, true, store.ActorAdmin, ""))
	check(h.SetInterfaceArchived(ctx, i.ID, true, store.ActorAdmin, ""))
	if _, ok := h.ifaces[i.ID]; ok {
		t.Fatal("интерфейс остался в опросе")
	}
	if _, err := h.ForgetInterface(ctx, i.ID, store.ActorAdmin, ""); err == nil {
		t.Fatal("удаление из архива")
	}
	// Запоздалые записи и повторный запуск с тем же конфигом.
	_, err = h.Store.UpsertInterface(ctx, h.ServerID, i.Name, store.InterfaceFacts{UnitActive: true})
	check(err)
	check(h.Store.SetInterfaceStatus(ctx, i.ID, "dump-error", true))
	h = New(h.Cfg, h.Store, h.Node, h.Log)
	h.ServerID = i.ServerID
	h.registerLocal()
	check(h.discover(ctx))
	check(h.sampleAll(ctx))
	h.SampleNow(ctx, i.ID)
	if len(fake.Calls) != 0 {
		t.Fatal("обход или опрос обратился к архивному интерфейсу")
	}
	check(h.verifyAll(ctx))
	for _, c := range fake.Calls {
		for _, a := range c.Args {
			if a == i.Name {
				t.Fatal("сверка обратилась к архиву")
			}
		}
	}
	got, err := h.Interface(ctx, i.ID)
	check(err)
	if !got.Archived() || got.Mode != ModeOwn || got.UnitActive || len(h.sweepIDs()) != 0 {
		t.Fatal("архив не пережил перезапуск")
	}
	choices, err := h.IfaceChoices(ctx, nil)
	check(err)
	if len(choices) != 1 || choices[0].InterfaceID != second {
		t.Fatal("нарушен выбор интерфейса на другом сервере")
	}
	if _, err := h.DeviceConfig(ctx, d.ID, "", store.ActorAdmin, ""); err == nil {
		t.Fatal("выдан конфиг")
	}
	if _, err := h.CreateDevice(ctx, NewDevice{UserID: uid, InterfaceID: i.ID, Name: "Ноутбук"}); err == nil {
		t.Fatal("создано устройство")
	}
	if err := h.SetDeviceStatus(ctx, d.ID, "disabled", store.ActorAdmin, ""); err == nil {
		t.Fatal("смена статуса из старой формы")
	}
	if _, err := h.PlanReconcile(ctx, i.ID); err == nil {
		t.Fatal("сверка доступна")
	}
	fresh, err := h.Store.DeviceByID(ctx, d.ID)
	check(err)
	if !fresh.InterfaceArchived || fresh.PeerID != d.PeerID || fresh.Status != "active" || fresh.Online() {
		t.Fatal("изменилось устройство")
	}
	hours, _, err := h.Store.UserTraffic(ctx, uid, h.ServerID, start, now, now)
	check(err)
	if len(hours) != 1 || hours[0].DeviceID != d.ID || hours[0].Rx != 123 || hours[0].Tx != 456 {
		t.Fatal("потерян трафик пользователя")
	}
	check(h.SetInterfaceArchived(ctx, i.ID, false, store.ActorAdmin, ""))
	got, err = h.Interface(ctx, i.ID)
	check(err)
	if got.Status != "ok" || got.Mode != ModeOwn || len(h.sweepIDs()) != 1 || len(fake.SetCalls()) != 0 {
		t.Fatal("возврат должен возобновлять только наблюдение")
	}
	audit, err := h.Store.Audit(ctx, store.AuditFilter{TargetType: "interface", TargetID: i.ID, Limit: 5})
	check(err)
	if len(audit) != 2 || audit[0].Action != "interface.restore" || audit[1].Action != "interface.archive" {
		t.Fatal("журнал архива")
	}
}

func TestArchiveMissingInterface(t *testing.T) {
	h, _, i := testHub(t)
	ctx := context.Background()
	if err := os.Remove(h.Node.ConfPath(i.Name)); err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{store.StatusGone, store.StatusArchived, store.StatusGone} {
		if status == store.StatusArchived || i.Archived() {
			if err := h.SetInterfaceArchived(ctx, i.ID, !i.Archived(), store.ActorAdmin, ""); err != nil {
				t.Fatal(err)
			}
		}
		if err := h.discover(ctx); err != nil {
			t.Fatal(err)
		}
		var err error
		i, err = h.Interface(ctx, i.ID)
		if err != nil || i.Status != status {
			t.Fatalf("ожидали %s, получили %s, %v", status, i.Status, err)
		}
	}
}
