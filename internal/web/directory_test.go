package web

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
)

func TestDeviceDirectoryAndTabs(t *testing.T) {
	e := newEnv(t)
	if res, _ := e.get(t, "/devices"); res.StatusCode != http.StatusSeeOther {
		t.Fatal("общий список открыт без входа")
	}
	u, _ := e.portalUser(t, "Первый", true, 2)
	e.portalUser(t, "Второй", false, 1)
	devices, err := e.store.DevicesByUser(t.Context(), u.ID)
	if err != nil {
		t.Fatal(err)
	}
	e.login(t)
	if res, _ := e.withHost(t, "portal.example.com", "/devices"); res.StatusCode != 404 {
		t.Fatal("список доступен на портале")
	}
	d := devices[0]
	for _, q := range []string{d.Address, d.PublicKey[:10], "пЕрВыЙ"} {
		res, body := e.get(t, "/devices?q="+url.QueryEscape(q))
		if res.StatusCode != 200 || !strings.Contains(body, "Первый") || strings.Contains(body, "Второй") || strings.Contains(body, d.PrivateKey) {
			t.Fatal("поиск по устройству или владельцу")
		}
	}
	path := "/users/" + itoa(u.ID)
	_, body := e.get(t, path)
	if !strings.Contains(body, "data-sheet") || strings.Contains(body, "traffic__plot") || !strings.Contains(body, "/traffic-policy") || !strings.Contains(body, "Скопировать сообщение") {
		t.Fatal("карточка должна открываться на устройствах со ссылкой и ограничениями")
	}
	_, body = e.get(t, path+"?tab=traffic")
	if !strings.Contains(body, `id="traffic"`) || strings.Contains(body, `id="devices"`) {
		t.Fatal("трафик должен открываться отдельно")
	}
	_, body = e.get(t, "/devices?state=keyless")
	if strings.Contains(body, "Первый") {
		t.Fatal("фильтр без ключа вернул устройство с ключом")
	}
}

func TestDroughtInPark(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	now := time.Now()
	if err := e.store.InsertHostMetric(ctx, store.HostMetric{ServerID: e.hub.ServerID, TS: now, MemTotal: 1000, DiskTotal: 1000}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.store.DB().ExecContext(ctx, `UPDATE interfaces SET unit_active=1 WHERE id=?`, e.iface.ID); err != nil {
		t.Fatal(err)
	}
	u, _ := e.portalUser(t, "Пример", true, 3)
	devs, _ := e.store.DevicesByUser(ctx, u.ID)
	var sample []store.PeerSample
	for _, d := range devs {
		sample = append(sample, store.PeerSample{PublicKey: d.PublicKey, AllowedIPs: d.Address, LastHandshake: now.Add(-20 * time.Minute)})
	}
	if _, err := e.store.ApplySample(ctx, e.iface.ID, now, sample, store.OnlineWindow); err != nil {
		t.Fatal(err)
	}
	e.login(t)
	_, body := e.get(t, "/")
	if !strings.Contains(body, "возможна блокировка адреса") || strings.Contains(body, "Всё работает.") {
		t.Fatal("обзор пропустил отсутствие рукопожатий")
	}
	_, body = e.get(t, "/servers/de")
	if !strings.Contains(body, "нет рукопожатий") {
		t.Fatal("сервер пропустил отсутствие рукопожатий")
	}
	sample[0].LastHandshake = now
	if _, err := e.store.ApplySample(ctx, e.iface.ID, now.Add(time.Second), sample, store.OnlineWindow); err != nil {
		t.Fatal(err)
	}
	_, body = e.get(t, "/")
	if strings.Contains(body, "возможна блокировка адреса") {
		t.Fatal("предупреждение осталось после восстановления")
	}
}
