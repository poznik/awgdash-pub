package awg

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBackupsSameClockTick(t *testing.T) {
	root := t.TempDir()
	conf := filepath.Join(root, "awg-t0.conf")
	dir := filepath.Join(root, "versions")
	at := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	for i := 0; i < BackupsKept+3; i++ {
		if err := os.WriteFile(conf, []byte(fmt.Sprint(i)), 0600); err != nil {
			t.Fatal(err)
		}
		if err := backup(conf, dir, at); err != nil {
			t.Fatal(err)
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != BackupsKept {
		t.Fatalf("entries=%v err=%v", entries, err)
	}
	for i, e := range entries {
		bytes, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil || string(bytes) != fmt.Sprint(i+3) {
			t.Fatalf("old version lost: %s, bytes=%q err=%v", e.Name(), bytes, err)
		}
	}
}
