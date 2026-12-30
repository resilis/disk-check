// disk-check writes files with checksums to an app's disk, reads them back and
// measures small synchronous writes. Every route but / needs CHECK_TOKEN.
package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"sync"
	"syscall"
	"time"
)

var (
	dir      = env("DISK_PATH", "/var/data")
	started  = time.Now().UTC()
	nameRule = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)
	busy     sync.Mutex
)

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// writeFile stores size random bytes and then their checksum. A file without
// its .sum was cut short and is reported as such, not as damaged.
func writeFile(name string, size int64) (string, time.Duration, error) {
	begin := time.Now()
	path := filepath.Join(dir, name+".bin")
	f, err := os.Create(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	hash := sha256.New()
	if _, err = io.CopyN(io.MultiWriter(f, hash), rand.Reader, size); err != nil {
		return "", 0, err
	}
	if err = f.Sync(); err != nil {
		return "", 0, err
	}
	sum := hex.EncodeToString(hash.Sum(nil))
	return sum, time.Since(begin), writeSynced(filepath.Join(dir, name+".sum"), []byte(sum))
}

func writeSynced(path string, data []byte) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err = f.Write(data); err != nil {
		return err
	}
	return f.Sync()
}

func verify() (map[string]any, error) {
	files, err := filepath.Glob(filepath.Join(dir, "*.bin"))
	if err != nil {
		return nil, err
	}
	good, bad, unfinished := 0, []string{}, []string{}
	var bytes int64
	for _, path := range files {
		base := filepath.Base(path)
		want, err := os.ReadFile(path[:len(path)-4] + ".sum")
		if errors.Is(err, os.ErrNotExist) || err == nil && len(want) == 0 {
			unfinished = append(unfinished, base)
			continue
		}
		if err != nil {
			return nil, err
		}
		f, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		hash := sha256.New()
		n, err := io.Copy(hash, f)
		f.Close()
		bytes += n
		if err != nil || hex.EncodeToString(hash.Sum(nil)) != string(want) {
			bad = append(bad, fmt.Sprintf("%s: %v", base, err))
			continue
		}
		good++
	}
	return map[string]any{"good": good, "bad": bad, "unfinished": unfinished, "bytes": bytes}, nil
}

// small appends synced 4 KiB records for the given time and reports how long
// each took. slow lists the ones over a second, with their time of day.
func small(length time.Duration) (map[string]any, error) {
	f, err := os.OpenFile(filepath.Join(dir, "small.log"), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	record, took, slow := make([]byte, 4096), []time.Duration{}, []string{}
	for end := time.Now().Add(length); time.Now().Before(end); {
		begin := time.Now()
		if _, err = f.Write(record); err == nil {
			err = f.Sync()
		}
		if err != nil {
			return map[string]any{"writes": len(took), "error": err.Error()}, nil
		}
		d := time.Since(begin)
		took = append(took, d)
		if d > time.Second && len(slow) < 100 {
			slow = append(slow, begin.UTC().Format("15:04:05.000")+" "+d.String())
		}
	}
	sort.Slice(took, func(i, j int) bool { return took[i] < took[j] })
	at := func(q float64) float64 { return float64(took[int(q*float64(len(took)-1))].Microseconds()) / 1000 }
	return map[string]any{"writes": len(took), "p50_ms": at(.5), "p99_ms": at(.99), "max_ms": at(1), "slow": slow}, nil
}

func space() (map[string]any, error) {
	var s syscall.Statfs_t
	if err := syscall.Statfs(dir, &s); err != nil {
		return nil, err
	}
	block := uint64(s.Bsize)
	return map[string]any{"path": dir, "total_mib": s.Blocks * block >> 20, "free_mib": s.Bavail * block >> 20, "started": started}, nil
}

func number(r *http.Request, key string, fallback, most int64) (int64, error) {
	raw := r.URL.Query().Get(key)
	if raw == "" {
		return fallback, nil
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n < 1 || n > most {
		return 0, fmt.Errorf("%s must be 1 to %d", key, most)
	}
	return n, nil
}

func reply(w http.ResponseWriter, value any, err error) {
	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		value = map[string]string{"error": err.Error()}
	}
	_ = json.NewEncoder(w).Encode(value)
}

// guard answers only callers that know CHECK_TOKEN, one at a time.
func guard(next func(*http.Request) (any, error)) http.HandlerFunc {
	token := os.Getenv("CHECK_TOKEN")
	return func(w http.ResponseWriter, r *http.Request) {
		if token == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Check-Token")), []byte(token)) != 1 {
			http.Error(w, "not allowed", http.StatusForbidden)
			return
		}
		if !busy.TryLock() {
			http.Error(w, "another check is running", http.StatusConflict)
			return
		}
		defer busy.Unlock()
		value, err := next(r)
		reply(w, value, err)
	}
}

func main() {
	// Trial: a version that cannot start, after it has written to the disk.
	_ = os.WriteFile(os.Getenv("DISK_PATH")+"/bad-start.txt", []byte("written by the version that ends at once\n"), 0o644)
	fmt.Fprintln(os.Stderr, "ending at once, on purpose")
	os.Exit(1)
	http.HandleFunc("GET /{$}", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprintln(w, "disk-check") })
	http.HandleFunc("GET /space", guard(func(*http.Request) (any, error) { return space() }))
	http.HandleFunc("GET /verify", guard(func(*http.Request) (any, error) { return verify() }))
	http.HandleFunc("POST /write", guard(func(r *http.Request) (any, error) {
		name := r.URL.Query().Get("name")
		if !nameRule.MatchString(name) {
			return nil, errors.New("name must be 1 to 40 letters, digits or dashes")
		}
		mib, err := number(r, "mib", 16, 4096)
		if err != nil {
			return nil, err
		}
		sum, took, err := writeFile(name, mib<<20)
		return map[string]any{"name": name, "mib": mib, "sha256": sum, "ms": took.Milliseconds()}, err
	}))
	http.HandleFunc("POST /small", guard(func(r *http.Request) (any, error) {
		seconds, err := number(r, "seconds", 10, 120)
		if err != nil {
			return nil, err
		}
		return small(time.Duration(seconds) * time.Second)
	}))
	address := "0.0.0.0:" + env("PORT", "8080")
	log.Printf("disk-check on %s, disk %s", address, dir)
	log.Fatal(http.ListenAndServe(address, nil))
}
