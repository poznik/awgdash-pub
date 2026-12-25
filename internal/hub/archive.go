package hub

import (
	"context"
	"fmt"

	"github.com/poznik/awgdash-pub/internal/store"
)

// SetInterfaceArchived меняет только учёт в панели. Ни архивирование, ни
// возврат не запускают юнит и не меняют конфиг или пиры на узле.
func (h *Hub) SetInterfaceArchived(ctx context.Context, id int64, archived bool, actor, ip string) error {
	h.archiveMu.Lock()
	iface, err := h.Interface(ctx, id)
	if err != nil || iface.Archived() == archived {
		h.archiveMu.Unlock()
		return err
	}
	if err := h.Store.SetInterfaceArchived(ctx, id, archived); err != nil {
		h.archiveMu.Unlock()
		return err
	}
	action := "interface.restore"
	if archived {
		h.mu.Lock()
		h.dropIface(id)
		h.mu.Unlock()
		action = "interface.archive"
	}
	h.audit(ctx, actor, action, "interface", id, ip, map[string]any{"interface": iface.Name, "server_id": iface.ServerID})
	h.archiveMu.Unlock()
	if !archived {
		if srv, ok := h.servers.get(iface.ServerID); ok {
			if err := h.discoverServer(ctx, srv); err != nil {
				h.Log.Warn("после возврата интерфейса нужен повторный обход", "server", srv.Slug, "err", err)
			}
		}
	}
	return nil
}

// История по-прежнему доступна через Interface. Для действий и выдачи
// конфигов проверяем статус заново, даже если форма открыта до архивации.
func (h *Hub) activeInterface(ctx context.Context, id int64) (store.Interface, error) {
	i, err := h.Interface(ctx, id)
	if err == nil && i.Archived() {
		return i, fmt.Errorf("интерфейс %s в архиве", i.Name)
	}
	return i, err
}
