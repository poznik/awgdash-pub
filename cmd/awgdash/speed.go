package main

import (
	"context"
	"flag"
	"fmt"
	"github.com/poznik/awgdash-pub/internal/config"
	"github.com/poznik/awgdash-pub/internal/hub"
	"github.com/poznik/awgdash-pub/internal/store"
	"os"
)

func speedCmd(cfg *config.Config, args []string) int {
	fs := flag.NewFlagSet("speed", flag.ContinueOnError)
	mode := fs.String("set", "", "off | observe | throttle")
	expected := fs.Int64("version", 0, "ожидаемая версия правил")
	if fs.Parse(args) != nil || fs.NArg() != 0 || cfg.Mode != "hub" || cfg.ServerSlug != "edge" || os.Getenv("AWGDASH_SPEED_SOCKET") == "" {
		return fail(fmt.Errorf("нужен хаб edge с локальной службой скорости"))
	}
	return withHub(cfg, func(ctx context.Context, h *hub.Hub, s *store.Store) int {
		c, err := s.TrafficConfig(ctx)
		if err != nil {
			return fail(err)
		}
		if *mode != "" {
			if *expected != c.Version {
				return fail(store.ErrTrafficVersion)
			}
			if *mode == "throttle" && c.Mode != "throttle" {
				if err = h.SyncSpeed(ctx); err != nil {
					return fail(err)
				}
			}
			if *mode != c.Mode {
				if err = s.UpdateTrafficRules(ctx, c.Version, store.TrafficRuleChange{Mode: mode}, "operator:speed"); err != nil {
					return fail(err)
				}
			}
			if err = h.SyncSpeed(ctx); err != nil {
				return fail(err)
			}
			if c, err = s.TrafficConfig(ctx); err != nil {
				return fail(err)
			}
		}
		fmt.Printf("mode=%s version=%d since_ns=%d\n", c.Mode, c.Version, c.SpeedSince)
		return 0
	})
}
