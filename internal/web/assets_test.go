package web

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStaticEncoding(t *testing.T) {
	s := &Server{assets: map[string]asset{}}
	if err := s.loadAssets(); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		file, accept string
		compressed   bool
	}{
		{"traffic.css", "gzip, deflate, br", true},
		{"traffic.js", "br, GZip; q=0.8", true},
		{"app.css", "gzip;q=0, br", false},
		{"live.js", "", false},
		{"icon.svg", "gzip", false},
	} {
		a := s.assets[test.file]
		for _, path := range []string{a.name, "/static/" + test.file} {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.SetPathValue("file", strings.TrimPrefix(path, "/static/"))
			req.Header.Set("Accept-Encoding", test.accept)
			w := httptest.NewRecorder()
			s.serveAsset(w, req)
			if w.Code != 200 || (w.Header().Get("Content-Encoding") == "gzip") != test.compressed {
				t.Fatalf("%s, %q: %d %s", path, test.accept, w.Code, w.Header())
			}
			if (path == a.name) != strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
				t.Fatal(path)
			}
			var r io.Reader = w.Body
			if test.compressed {
				if w.Header().Get("Vary") != "Accept-Encoding" {
					t.Fatal(path)
				}
				z, err := gzip.NewReader(r)
				if err != nil {
					t.Fatal(err)
				}
				defer z.Close()
				r = z
			}
			got, err := io.ReadAll(r)
			if err != nil || !bytes.Equal(got, a.body) {
				t.Fatalf("%s: содержимое не совпало: %v", path, err)
			}
		}
	}
}
