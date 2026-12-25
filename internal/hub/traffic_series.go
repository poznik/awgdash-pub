package hub

import (
	"encoding/binary"
	"math"
	"time"

	"github.com/poznik/awgdash-pub/internal/traffic"
)

// Блок занимает 1 КиБ. У целых блоков достаточно прочитать сумму,
// метки и байты нужны лишь на границах окна. Смещения от начала блока
// сохраняют наносекунды, включая запоздалые и совпадающие замеры.
type trafficBlock struct {
	base, minNS, maxNS int64
	total              uint64
	used               int
	data               [984]byte
}

type trafficSeries struct {
	blocks []*trafficBlock
}

func addTraffic(a, b uint64) uint64 {
	if b > math.MaxUint64-a {
		return math.MaxUint64
	}
	return a + b
}

func (s *trafficSeries) append(p traffic.Point) {
	if p.Bytes == 0 {
		return
	}
	ns := p.At.UnixNano()
	var b *trafficBlock
	if n := len(s.blocks); n > 0 {
		b = s.blocks[n-1]
	}
	if b == nil || len(b.data)-b.used < 2*binary.MaxVarintLen64 {
		b = &trafficBlock{base: ns, minNS: ns, maxNS: ns}
		s.blocks = append(s.blocks, b)
	}
	b.minNS = min(b.minNS, ns)
	b.maxNS = max(b.maxNS, ns)
	b.total = addTraffic(b.total, p.Bytes)
	b.used += binary.PutVarint(b.data[b.used:], ns-b.base)
	b.used += binary.PutUvarint(b.data[b.used:], p.Bytes)
}

func (s *trafficSeries) prune(before time.Time) {
	// Частично истёкший блок освобождается целиком после последней точки.
	// Его старые точки уже не учитываются при запросе.
	cut := before.UnixNano()
	alive := s.blocks[:0]
	for _, b := range s.blocks {
		if b.maxNS > cut {
			alive = append(alive, b)
		}
	}
	clear(s.blocks[len(alive):])
	s.blocks = alive
}

// Один ряд принадлежит конкретной привязке и признаку участия в бюджете.
// Бюджет использует ссылки на эти же ряды, включая вклад бывших устройств.
type trafficWindow []*trafficSeries

func (w trafficWindow) sum(left, right int64) uint64 {
	var sum uint64
	for _, s := range w {
		for _, b := range s.blocks {
			if b.maxNS <= left || b.minNS > right {
				continue
			}
			if b.minNS > left && b.maxNS <= right {
				sum = addTraffic(sum, b.total)
				continue
			}
			for buf := b.data[:b.used]; len(buf) > 0; {
				offset, n := binary.Varint(buf)
				v, m := binary.Uvarint(buf[n:])
				buf = buf[n+m:]
				ns := b.base + offset
				if ns > left && ns <= right {
					sum = addTraffic(sum, v)
				}
			}
		}
	}
	return sum
}

func (w trafficWindow) usageSince(now time.Time, loc *time.Location, cutoff time.Time) traffic.Usage {
	t := now.In(loc)
	day := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, loc)
	since := func(left time.Time) uint64 {
		if cutoff.After(left) {
			left = cutoff
		}
		return w.sum(left.UnixNano(), now.UnixNano())
	}
	return traffic.Usage{
		M15: since(now.Add(-15 * time.Minute)), M60: since(now.Add(-time.Hour)),
		M120: since(now.Add(-2 * time.Hour)), H24: since(now.Add(-24 * time.Hour)),
		Today: since(day.Add(-time.Nanosecond)),
	}
}

func (w trafficWindow) releaseSince(now, cutoff time.Time, limit uint64) time.Time {
	left := now.Add(-24 * time.Hour)
	if cutoff.After(left) {
		left = cutoff
	}
	start, end := left.UnixNano(), now.UnixNano()
	if limit == 0 || w.sum(start, end) < limit {
		return time.Time{}
	}
	// Сумма монотонно убывает при сдвиге левого края. Первая метка,
	// на которой сумма строго ниже порога, даёт срок для всех рядов сразу.
	for end-start > 1 {
		mid := start + (end-start)/2
		if w.sum(mid, now.UnixNano()) < limit {
			end = mid
		} else {
			start = mid
		}
	}
	return time.Unix(0, end).UTC().Add(24 * time.Hour)
}
