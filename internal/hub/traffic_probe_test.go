package hub

// Регрессионные проверки учёта трафика и оповещений.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/awg"
	"github.com/poznik/awgdash-pub/internal/awgtest"
	"github.com/poznik/awgdash-pub/internal/node"
	"github.com/poznik/awgdash-pub/internal/nodeclient"
)

// Задерживаем готовый HTTP-ответ, пока второй вызов работает с тем же курсором.
type heldBatch struct {
	Agent
	arrived, release chan struct{}
	requests         atomic.Int32
}

func (a *heldBatch) Samples(ctx context.Context, since time.Time, limit int) ([]node.Sample, error) {
	rows, err := a.Agent.Samples(ctx, since, limit)
	if a.requests.Add(1) == 2 {
		close(a.arrived)
		select {
		case <-a.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return rows, err
}

// Одновременные фоновый и ручной опросы не должны повторно начислять трафик.
func TestTrafficProbeConcurrent(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	h, _, iface := testHub(t)
	buf := node.NewBuffer()
	mux := http.NewServeMux()
	(&node.API{Node: h.Node, Token: "synthetic", Samples: buf}).Register(mux)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	c := nodeclient.New(srv.URL, "synthetic")
	c.HTTP = srv.Client()
	a := &heldBatch{Agent: remoteAgent{Client: c}, arrived: make(chan struct{}), release: make(chan struct{})}
	h.servers.put(&Server{ID: h.ServerID, Slug: "synthetic", Agent: a})
	h.ifaces[iface.ID] = ifaceRef{Name: iface.Name, ServerID: h.ServerID}
	base := time.Now().Add(-80 * time.Second).Truncate(time.Second).Add(540 * time.Millisecond)
	add := func(i int) {
		buf.Add(node.Sample{At: base.Add(time.Duration(i) * 15 * time.Second), Interface: iface.Name, Peers: []awg.PeerDump{{PublicKey: awgtest.KeyA, AllowedIPs: []string{"10.20.0.2/32"}, Tx: 70000000000 + uint64(i)*1000000}}})
	}
	add(0)
	if err := h.sampleOne(ctx, iface.ID); err != nil {
		t.Fatal(err)
	}
	repeated, err := c.Samples(ctx, base, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("Тот же момент. Прямой буфер %d, через HTTP %d", len(buf.Since(base, 0)), len(repeated))
	if len(repeated) != 0 {
		t.Fatal("API повторил уже учтённую выборку")
	}
	add(1)
	done := make(chan error, 1)
	go func() { done <- h.sampleOne(ctx, iface.ID) }()
	select {
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	case <-a.arrived:
	}
	// Если появится сериализация, второй запрос может ждать первого.
	live, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	h.SampleNow(live, iface.ID)
	close(a.release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	peers, err := h.Store.Peers(ctx, iface.ID, false)
	if err != nil || len(peers) != 1 {
		t.Fatalf("пиров %d, ошибка %v", len(peers), err)
	}
	p := peers[0]
	tt, err := h.Store.TrafficSince(ctx, []int64{p.ID}, base)
	if err != nil {
		t.Fatal(err)
	}
	events, err := h.Store.Events(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}
	resets := 0
	for _, e := range events {
		if e.Kind == "counters_reset" {
			resets++
		}
	}
	t.Logf("Два опроса. Прирост 1000000, traffic_raw %d, tx_total %d, сбросов %d", tt[p.ID][1], p.TxTotal, resets)
	if tt[p.ID][1] != 1000000 || p.TxTotal != 1000000 || resets != 0 || a.requests.Load() != 2 {
		t.Fatal("повторный опрос исказил расход")
	}
	if err := h.sampleOne(ctx, iface.ID); err != nil {
		t.Fatal(err)
	}
	if at, err := h.Store.LastSampleAt(ctx, iface.ID); err != nil || !at.Equal(base.Add(15*time.Second)) {
		t.Fatalf("пустой буфер передвинул курсор %v: %v", at, err)
	}
}

// Прежний узел знает только целые секунды и может повторить последнюю выборку.
type legacyBatch struct {
	Agent
	rows []node.Sample
}

func (a legacyBatch) Samples(context.Context, time.Time, int) ([]node.Sample, error) {
	return a.rows, nil
}

func TestLegacyNodeRepeatedBatchAndStaleList(t *testing.T) {
	h, _, iface := testHub(t)
	ctx := context.Background()
	h.Cfg.SampleEvery = 15 * time.Second
	h.ifaces[iface.ID] = ifaceRef{Name: iface.Name, ServerID: h.ServerID}
	base := time.Now().Add(-10 * time.Minute).Truncate(time.Second).Add(time.Millisecond)
	sample := func(offset time.Duration, tx uint64) node.Sample {
		return node.Sample{Interface: iface.Name, At: base.Add(offset), Peers: []awg.PeerDump{{PublicKey: awgtest.KeyA, Tx: tx}}}
	}
	baseSample := sample(0, 70_000_000_000)
	newer := sample(15*time.Second, 70_001_000_000)
	batch := func(rows ...node.Sample) {
		t.Helper()
		h.servers.put(&Server{ID: h.ServerID, Agent: legacyBatch{rows: rows}})
		if err := h.sampleOne(ctx, iface.ID); err != nil {
			t.Fatal(err)
		}
	}
	batch(baseSample, newer)
	batch(baseSample, newer, node.Sample{Interface: iface.Name, At: base})
	batch(sample(2*time.Minute, 170_000_000_000), sample(2*time.Minute+time.Second, 170_000_000_023))
	ps, err := h.Store.Peers(ctx, iface.ID, false)
	if err != nil || len(ps) != 1 || ps[0].TxTotal != 1_000_023 {
		t.Fatalf("старый узел: %+v %v", ps, err)
	}
	events, err := h.Store.Events(ctx, 20)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, e := range events {
		if e.Kind == "sample_gap" {
			found = true
		}
		if e.Kind == "counters_reset" {
			t.Fatal("ложный сброс на старом узле")
		}
	}
	if !found {
		t.Fatal("разрыв пропал из журнала")
	}
	if err := h.Store.Rollup(ctx, time.Hour); err != nil {
		t.Fatal(err)
	}
	for _, step := range []time.Duration{5 * time.Minute, time.Hour} {
		points, err := h.Store.PeerSeries(ctx, []int64{ps[0].ID}, h.ServerID, base.Add(-time.Hour), step)
		if err != nil {
			t.Fatal(err)
		}
		var total uint64
		for _, p := range points {
			total += p.Tx
		}
		if total != 1_000_023 {
			t.Fatalf("итог %s: %d", step, total)
		}
	}
}
