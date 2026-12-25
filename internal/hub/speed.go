package hub

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"slices"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
)

func speedRequest(ctx context.Context, socket string, snap store.SpeedSnapshot) error {
	d := net.Dialer{Timeout: 2 * time.Second}
	c, err := d.DialContext(ctx, "unix", socket)
	if err != nil {
		return err
	}
	defer c.Close()
	if err = c.SetDeadline(time.Now().Add(8 * time.Second)); err != nil {
		return err
	}
	if err = json.NewEncoder(c).Encode(snap); err != nil {
		return err
	}
	reply, err := bufio.NewReader(c).ReadString('\n')
	if err != nil {
		return err
	}
	if reply != "OK\n" {
		return fmt.Errorf("служба скорости отклонила снимок")
	}
	return nil
}

// Сокет задаётся только на хабе edge. Работает и после выключения режима,
// чтобы подтверждать снятие, даже если предыдущий ответ был потерян.
func (h *Hub) SpeedAvailable() bool {
	return h.Cfg.ServerSlug == "edge" && os.Getenv("AWGDASH_SPEED_SOCKET") != ""
}

// RefreshSpeed пересчитывает новый набор правил перед отправкой,
// чтобы правка соседа не снимала лимиты у других клиентов.
func (h *Hub) RefreshSpeed(ctx context.Context) error {
	if !h.SpeedAvailable() {
		return nil
	}
	return h.observeTraffic(ctx)
}

func (h *Hub) SyncSpeed(ctx context.Context) error {
	h.speedMu.Lock()
	defer h.speedMu.Unlock()
	return h.syncSpeedLocked(ctx, nil)
}

func (h *Hub) syncSpeedLocked(ctx context.Context, skip []int64) error {
	socket := os.Getenv("AWGDASH_SPEED_SOCKET")
	if h.Cfg.ServerSlug != "edge" || socket == "" {
		return nil
	}
	snap, err := h.Store.SpeedSnapshot(ctx, time.Now())
	if err != nil {
		return err
	}
	snap.Rules = slices.DeleteFunc(snap.Rules, func(r store.SpeedTarget) bool { return slices.Contains(skip, r.ID) })
	err = speedRequest(ctx, socket, snap)
	recordErr := h.Store.RecordSpeed(ctx, h.ServerID, snap, err == nil)
	if err != nil {
		return fmt.Errorf("исполнитель скорости хаба: %w", err)
	}
	return recordErr
}

// Удаляем прежнюю привязку до передачи владельцу, удерживая блокировку
// до фиксации нового поколения в БД.
func (h *Hub) moveWithoutSpeed(ctx context.Context, req MoveRequest) (store.MoveResult, error) {
	h.speedMu.Lock()
	defer h.speedMu.Unlock()
	if err := h.syncSpeedLocked(ctx, req.DeviceIDs); err != nil {
		return store.MoveResult{}, err
	}
	return h.Store.MoveDevices(ctx, req.DeviceIDs, req.ToUserID, store.MoveOptions{RaiseLimit: req.RaiseLimit})
}
