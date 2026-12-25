package web

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestArchiveInterfacePage(t *testing.T) {
	e := newEnv(t)
	path := ifacePath(e.iface)
	if r, _ := e.post(t, path+"/archive", nil); r.StatusCode != http.StatusUnauthorized {
		t.Fatal("действие без входа")
	}
	token := e.login(t)
	if r, _ := e.post(t, path+"/archive", nil); r.StatusCode != http.StatusForbidden {
		t.Fatal("действие без CSRF")
	}
	form := url.Values{"csrf": {token}}
	if r, _ := e.post(t, path+"/archive", form); r.StatusCode != http.StatusSeeOther {
		t.Fatal(r.StatusCode)
	}
	_, body := e.get(t, path+"?plan=1")
	for _, label := range []string{"Вернуть из архива", "За всё время", "Пиры"} {
		if !strings.Contains(body, label) {
			t.Errorf("нет %s", label)
		}
	}
	for _, label := range []string{"/forget", "/adopt", "/mode", "/endpoints", "/live/interfaces/", "не поднят", "Обслуживание"} {
		if strings.Contains(body, label) {
			t.Errorf("осталось %s", label)
		}
	}
	if _, body := e.get(t, "/servers/de"); !strings.Contains(body, "Архив интерфейсов") || !strings.Contains(body, path) {
		t.Error("нет архива на странице сервера")
	}
	if _, body := e.get(t, "/"); strings.Contains(body, e.iface.Name) {
		t.Error("архив на обзоре")
	}
	if r, _ := e.post(t, path+"/restore", form); r.StatusCode != http.StatusSeeOther {
		t.Fatal(r.StatusCode)
	}
	if _, body := e.get(t, path); !strings.Contains(body, path+"/archive") || strings.Contains(body, "Вернуть из архива") {
		t.Fatal("не вернулся из архива")
	}
}
