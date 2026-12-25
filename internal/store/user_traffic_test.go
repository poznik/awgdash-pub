package store

import (
	"context"
	"testing"
	"time"
)

func TestUserTrafficBoundaries(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()
	iface := testIface(t, s).ID
	now := time.Date(2026, 3, 1, 0, 2, 0, 0, time.UTC)
	midnight := now.Truncate(time.Hour)
	since := midnight.Add(-2 * time.Hour)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := s.DB().Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	user, _, err := s.CreateUser(ctx, User{Name: "Анна"})
	if err != nil {
		t.Fatal(err)
	}
	other, _, err := s.CreateUser(ctx, User{Name: "Борис"})
	if err != nil {
		t.Fatal(err)
	}
	var first int64
	for i, id := range []int64{user, user, user, other} {
		key := "key" + itoa(int64(i))
		dev, err := s.CreateDevice(ctx, Device{UserID: id, InterfaceID: iface, Name: key, PublicKey: key, Address: "10.20.0." + itoa(int64(i+2))})
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			first = dev
		}
		if i == 1 {
			if err := s.SetDeviceStatus(ctx, dev, "disabled"); err != nil {
				t.Fatal(err)
			}
		}
		if i == 2 {
			if err := s.DeleteDevice(ctx, dev); err != nil {
				t.Fatal(err)
			}
		}
		exec("INSERT INTO peers (id,interface_id,public_key,device_id,first_seen_at,last_seen_at) VALUES (?,?,?,?,1,2)", i+1, iface, key, dev)
		for h := -3; h <= 0; h++ {
			ts := midnight.Add(time.Duration(h) * time.Hour).Unix()
			exec("INSERT INTO traffic_1h (peer_id,bucket,rx,tx) VALUES (?,?,10,20)", i+1, ts)
			exec("INSERT INTO traffic_raw (peer_id,ts,rx,tx) VALUES (?,?,1,3)", i+1, ts)
		}
		exec("INSERT INTO traffic_raw (peer_id,ts,rx,tx) VALUES (?,?,2,6)", i+1, midnight.Unix()-1)
		exec("INSERT INTO traffic_raw (peer_id,ts,rx,tx) VALUES (?,?,400,500)", i+1, now.Unix())
	}
	hours, _, err := s.UserTraffic(ctx, user, 1, since, now, now)
	if err != nil {
		t.Fatal(err)
	}
	var rx, tx uint64
	for _, h := range hours {
		rx += h.Rx
		tx += h.Tx
		if h.TS < since.Unix() || h.TS >= now.Unix() {
			t.Fatal(h)
		}
	}
	if len(hours) != 6 || rx != 28 || tx != 64 {
		t.Fatalf("часы или суммы не совпадают: %+v", hours)
	}
	// Показание на секунду раньше границы суток исключается.
	start := now.Add(-24 * time.Hour)
	exec("INSERT INTO traffic_raw (peer_id,ts,rx,tx) VALUES (1,?,700,900),(1,?,7,9)", start.Unix()-1, start.Unix())
	day, _, err := s.UserTraffic(ctx, user, 1, start, now, now)
	if err != nil {
		t.Fatal(err)
	}
	rx, tx = 0, 0
	for _, h := range day {
		rx += h.Rx
		tx += h.Tx
	}
	if rx != 19 || tx != 45 {
		t.Fatalf("скользящие сутки: %d/%d", rx, tx)
	}
	exec("UPDATE peers SET device_id=NULL WHERE device_id=?", first)
	old, _, err := s.UserTraffic(ctx, user, 1, since, since.Add(time.Hour), now)
	if err != nil || len(old) != 1 || old[0].Rx != 10 || old[0].DeviceID == first {
		t.Fatalf("отвязанный пир или верхняя граница: %+v, %v", old, err)
	}
}
