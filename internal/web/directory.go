package web

import (
	"context"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
)

type deviceDirectory struct {
	Query, State, Order, Server string
	Views                       []deviceView
}

func directoryFrom(q url.Values) deviceDirectory {
	return deviceDirectory{Query: strings.TrimSpace(q.Get("q")), State: q.Get("state"), Order: q.Get("order"), Server: q.Get("server")}
}

func (d deviceDirectory) selectViews(views []deviceView) []deviceView {
	out := make([]deviceView, 0, len(views))
	cutoff := time.Now().AddDate(0, 0, -30)
	q := strings.ToLower(d.Query)
	for _, v := range views {
		if d.Server != "" && d.Server != v.Slug {
			continue
		}
		if q != "" && !strings.HasPrefix(v.PublicKey, d.Query) &&
			!strings.Contains(strings.ToLower(strings.Join([]string{v.Name, v.UserName, v.Address, v.Iface, v.Server, v.Slug}, " ")), q) {
			continue
		}
		switch d.State {
		case "online":
			if v.Level != "ok" {
				continue
			}
		case "never":
			if !v.LastHandshake.IsZero() {
				continue
			}
		case "silent":
			if v.CreatedAt.After(cutoff) || v.LastHandshake.After(cutoff) {
				continue
			}
		case "keyless":
			if v.HasKey() {
				continue
			}
		case "disabled":
			if v.Status == "active" {
				continue
			}
		}
		out = append(out, v)
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		switch d.Order {
		case "volume":
			if a.Tx24+a.Rx24 != b.Tx24+b.Rx24 {
				return a.Tx24+a.Rx24 > b.Tx24+b.Rx24
			}
		case "activity":
			if !a.LastHandshake.Equal(b.LastHandshake) {
				return a.LastHandshake.After(b.LastHandshake)
			}
		case "owner":
			if a.UserName != b.UserName {
				return a.UserName < b.UserName
			}
		}
		return a.Name < b.Name || (a.Name == b.Name && a.ID < b.ID)
	})
	return out
}

func listPages(r *http.Request, page, pages int) (prev, next string) {
	q := r.URL.Query()
	if page > 1 {
		q.Set("page", strconv.Itoa(page-1))
		prev = "?" + q.Encode()
	}
	if page < pages {
		q.Set("page", strconv.Itoa(page+1))
		next = "?" + q.Encode()
	}
	return
}

// Состояние в общем списке совпадает с карточкой. После сброса рукопожатий
// смотрим на последнюю активность. Для остальных устройств историю не читаем.
func (s *Server) listDeviceViews(ctx context.Context, devs []store.Device) []deviceView {
	var peers, silent []int64
	for _, d := range devs {
		if d.PeerID == 0 {
			continue
		}
		peers = append(peers, d.PeerID)
		if d.LastHandshake.IsZero() {
			silent = append(silent, d.PeerID)
		}
	}
	g, _ := s.Hub.Store.PeerGrowth(ctx, peers, 5*time.Minute)
	last, _ := s.Hub.Store.LastTrafficAt(ctx, silent)
	growth := map[int64]uint64{}
	lastSeen := map[int64]time.Time{}
	for _, d := range devs {
		growth[d.ID] = g[d.PeerID]
		lastSeen[d.ID] = last[d.PeerID]
	}
	return s.deviceViews(ctx, devs, growth, lastSeen)
}

func (s *Server) devices(w http.ResponseWriter, r *http.Request, sc sessionCtx) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	q := r.URL.Query()
	d := usersData{Base: s.base(r, &sc, "Устройства"), Directory: directoryFrom(q)}
	d.Section = "users"
	devs, err := s.Hub.Store.DirectoryDevices(ctx, d.Directory.Server)
	if err != nil {
		s.fail(w, err)
		return
	}
	views := d.Directory.selectViews(s.listDeviceViews(ctx, devs))
	d.Total = len(views)
	d.Pages = (d.Total + usersPerPage - 1) / usersPerPage
	d.Page = max(1, min(d.Pages, int(atoi64(q.Get("page")))))
	start := (d.Page - 1) * usersPerPage
	d.Directory.Views = views[start:min(start+usersPerPage, len(views))]
	d.PrevPage, d.NextPage = listPages(r, d.Page, d.Pages)
	w.Header().Add("Vary", "Accept")
	if wantsPanel(r) {
		s.panelFrame(w, r, sc, d.Title, d)
		return
	}
	s.render(w, "devices.html", d)
}
