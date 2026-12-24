// SPDX-License-Identifier: GPL-3.0-or-later
#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#include "video/fmp4_index.h"

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include <libavutil/common.h>
#include <libavutil/intreadwrite.h>
#include <libavutil/mathematics.h>

#define MAX_HEADER_BOX (1024U * 1024) // moov and moof hold tables, not media
#define MAX_FRAGMENTS 16384U
#define SAMPLE_IS_NON_SYNC 0x10000U

#define BOX(a, b, c, d) MKBETAG(a, b, c, d)

typedef struct {
    const uint8_t *data;
    size_t size;
} span_t;

// Take the next child box. False at the end or when its length is not credible.
static bool next_box(span_t *in, uint32_t *type, span_t *body) {
    if (in->size < 8) return false;
    uint64_t size = AV_RB32(in->data);
    size_t header = 8;
    if (size == 1 && in->size >= 16) {
        size = AV_RB64(in->data + 8);
        header = 16;
    }
    if (size < header || size > in->size) return false;
    *type = AV_RB32(in->data + 4);
    *body = (span_t){in->data + header, (size_t)size - header};
    in->data += size;
    in->size -= size;
    return true;
}

static bool find_box(span_t in, uint32_t wanted, span_t *body) {
    uint32_t type;
    while (next_box(&in, &type, body))
        if (type == wanted) return true;
    return false;
}

static bool parse_track(fmp4_index_t *index, span_t trak) {
    span_t tkhd, mdia, mdhd, hdlr, edts, elst;
    if (!find_box(trak, BOX('t','k','h','d'), &tkhd) || !find_box(trak, BOX('m','d','i','a'), &mdia) ||
        !find_box(mdia, BOX('m','d','h','d'), &mdhd) || !find_box(mdia, BOX('h','d','l','r'), &hdlr) ||
        hdlr.size < 12 || AV_RB32(hdlr.data + 8) != BOX('v','i','d','e')) return false;
    size_t wide = tkhd.size && tkhd.data[0] == 1 ? 8 : 0;
    if (tkhd.size < 16 + wide) return false;
    index->track = AV_RB32(tkhd.data + 12 + wide);
    wide = mdhd.size && mdhd.data[0] == 1 ? 8 : 0;
    if (mdhd.size < 16 + wide) return false;
    index->timescale = AV_RB32(mdhd.data + 12 + wide);
    if (find_box(trak, BOX('e','d','t','s'), &edts) && find_box(edts, BOX('e','l','s','t'), &elst) &&
        elst.size >= 8) {
        size_t entry = elst.data[0] == 1 ? 20 : 12;
        for (size_t i = 0, at = 8; i < AV_RB32(elst.data + 4) && at + entry <= elst.size; i++, at += entry) {
            int64_t media = entry == 20 ? (int64_t)AV_RB64(elst.data + at + 8)
                                        : (int32_t)AV_RB32(elst.data + at + 4);
            if (media < 0) continue; // An empty edit only delays the track.
            index->edit_start = media;
            break;
        }
    }
    return index->track && index->timescale;
}

static bool parse_moov(fmp4_index_t *index, span_t moov) {
    span_t in = moov, body, mvex, trex;
    uint32_t type;
    if (!find_box(moov, BOX('m','v','e','x'), &mvex)) return false;
    bool found = false;
    while (!found && next_box(&in, &type, &body))
        if (type == BOX('t','r','a','k')) found = parse_track(index, body);
    if (!found) return false;
    while (next_box(&mvex, &type, &trex)) {
        if (type != BOX('t','r','e','x') || trex.size < 24 || AV_RB32(trex.data + 4) != index->track) continue;
        index->default_duration = AV_RB32(trex.data + 12);
        index->default_flags = AV_RB32(trex.data + 20);
    }
    return true;
}

typedef struct {
    span_t in;
    bool ok;
} fields_t;

static uint32_t field(fields_t *fields) {
    if (fields->in.size < 4) {
        fields->ok = false;
        return 0;
    }
    uint32_t value = AV_RB32(fields->in.data);
    fields->in.data += 4;
    fields->in.size -= 4;
    return value;
}

static int64_t to_us(const fmp4_index_t *index, int64_t ticks) {
    return av_rescale(ticks, 1000000, index->timescale);
}

// Fill the timing from the video track. False when it has no usable samples.
static bool parse_moof(const fmp4_index_t *index, span_t moof, fmp4_fragment_t *out) {
    span_t traf, tfhd, tfdt, body;
    uint32_t type;
    while (next_box(&moof, &type, &traf)) {
        if (type != BOX('t','r','a','f') || !find_box(traf, BOX('t','f','h','d'), &tfhd) ||
            !find_box(traf, BOX('t','f','d','t'), &tfdt)) continue;
        fields_t f = {tfhd, true};
        uint32_t flags = field(&f) & 0xffffff;
        if (field(&f) != index->track) continue;
        uint32_t duration = index->default_duration, sample_flags = index->default_flags;
        if (flags & 0x01) { field(&f); field(&f); }
        if (flags & 0x02) field(&f);
        if (flags & 0x08) duration = field(&f);
        if (flags & 0x10) field(&f);
        if (flags & 0x20) sample_flags = field(&f);
        if (!f.ok || tfdt.size < 8 || (tfdt.data[0] == 1 && tfdt.size < 12)) return false;
        uint64_t base = tfdt.data[0] == 1 ? AV_RB64(tfdt.data + 4) : AV_RB32(tfdt.data + 4);
        if (base > INT64_MAX / 2) return false;

        int64_t dts = (int64_t)base;
        bool first = true;
        out->keyframe_us = -1;
        while (next_box(&traf, &type, &body)) {
            if (type != BOX('t','r','u','n')) continue;
            f = (fields_t){body, true};
            uint32_t head = field(&f), count = field(&f);
            if (head & 0x01) field(&f);
            bool has_first = head & 0x04;
            uint32_t first_flags = has_first ? field(&f) : 0;
            for (uint32_t i = 0; f.ok && i < count; i++) {
                uint32_t length = head & 0x100 ? field(&f) : duration;
                if (head & 0x200) field(&f);
                uint32_t sample = head & 0x400 ? field(&f) : sample_flags;
                if (!i && has_first) sample = first_flags;
                int64_t offset = head & 0x800 ? (int32_t)field(&f) : 0;
                // Without per-sample fields nothing bounds the count.
                if (!f.ok || (!(head & 0xf00) && count > 1000000)) return false;
                int64_t pts = dts + offset - index->edit_start;
                if (first) out->start_us = to_us(index, pts);
                if (out->keyframe_us < 0 && !(sample & SAMPLE_IS_NON_SYNC))
                    out->keyframe_us = FFMAX(to_us(index, pts), 0);
                first = false;
                dts += length;
            }
            if (!f.ok) return false;
        }
        int64_t length = to_us(index, dts) - to_us(index, (int64_t)base);
        if (first || length < 0 || length > UINT32_MAX) return false;
        out->duration_us = (uint32_t)length;
        return true;
    }
    return false;
}

static bool read_at(int fd, void *buffer, size_t size, int64_t offset) {
    uint8_t *at = buffer;
    while (size) {
        ssize_t count = pread(fd, at, size, offset);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return false;
        at += count;
        offset += count;
        size -= (size_t)count;
    }
    return true;
}

static int append(fmp4_index_t *index, const fmp4_fragment_t *fragment) {
    if (index->count >= MAX_FRAGMENTS) return -EFBIG;
    if (index->count == index->capacity) {
        size_t capacity = index->capacity ? index->capacity * 2 : 32;
        fmp4_fragment_t *grown = realloc(index->fragments, capacity * sizeof(*grown));
        if (!grown) return -ENOMEM;
        index->fragments = grown;
        index->capacity = capacity;
    }
    index->fragments[index->count++] = *fragment;
    return 0;
}

int fmp4_index_update(fmp4_index_t *index, int fd) {
    struct stat st;
    if (fstat(fd, &st)) return -errno;
    int added = 0, result = 0;
    int64_t at = index->end, moof_at = -1;
    fmp4_fragment_t fragment = {0};
    while (!result) {
        uint8_t head[16];
        if (st.st_size - at < 8 || !read_at(fd, head, 8, at)) break;
        uint64_t size = AV_RB32(head);
        uint32_t type = AV_RB32(head + 4), header = 8;
        if (!at && type != BOX('f','t','y','p') && type != BOX('f','r','e','e')) return -EINVAL;
        if (size == 1) {
            if (st.st_size - at < 16 || !read_at(fd, head + 8, 8, at + 8)) break;
            size = AV_RB64(head + 8);
            header = 16;
        }
        if (size < header || size > (uint64_t)(st.st_size - at)) {
            // A finished conventional file is whole, so this is a torn one.
            if (!index->init_size && type == BOX('m','d','a','t')) return -EINVAL;
            break;
        }
        if (type == BOX('m','d','a','t')) {
            if (!index->init_size) return -EINVAL;
            if (moof_at < 0 || (uint64_t)(at - moof_at) + size > UINT32_MAX) break;
            fragment.offset = moof_at;
            fragment.size = (uint32_t)((uint64_t)(at - moof_at) + size);
            result = append(index, &fragment);
            if (result) break;
            added++;
            moof_at = -1;
            index->end = at + (int64_t)size;
        } else if (type == BOX('m','o','o','v') || type == BOX('m','o','o','f')) {
            bool init = type == BOX('m','o','o','v');
            // A second moov is the index a finished file gets on closing.
            if (init == (index->init_size != 0) || moof_at >= 0) {
                if (!init && !index->init_size) return -EINVAL;
                break;
            }
            if (size > MAX_HEADER_BOX) break;
            uint8_t *data = malloc(size);
            if (!data) return -ENOMEM;
            bool ok = read_at(fd, data, size, at);
            span_t body = {data + header, (size_t)size - header};
            if (ok) ok = init ? parse_moov(index, body) : parse_moof(index, body, &fragment);
            free(data);
            if (!ok) {
                if (init) return -EINVAL;
                break;
            }
            if (init) {
                index->init_offset = at;
                index->init_size = (uint32_t)size;
                index->end = at + (int64_t)size;
            } else moof_at = at;
        } else if (moof_at >= 0 || type == BOX('m','f','r','a')) {
            break;
        }
        at += (int64_t)size;
    }
    return result ? result : added;
}

void fmp4_index_clear(fmp4_index_t *index) {
    free(index->fragments);
    memset(index, 0, sizeof(*index));
}

int64_t fmp4_index_seek(const fmp4_index_t *index, int64_t time_us) {
    size_t low = 0, high = index->count;
    while (low < high) {
        size_t middle = low + (high - low) / 2;
        if (index->fragments[middle].start_us <= time_us) low = middle + 1;
        else high = middle;
    }
    while (low--) {
        const fmp4_fragment_t *fragment = &index->fragments[low];
        if (fragment->keyframe_us >= 0 && fragment->keyframe_us <= time_us) return (int64_t)low;
    }
    return -1;
}

int64_t fmp4_recover(const char *path) {
    int fd = open(path, O_RDWR | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return -errno;
    fmp4_index_t index = {0};
    struct stat st;
    int64_t result = fmp4_index_update(&index, fd);
    if (result >= 0 && !index.count) result = -ENODATA;
    if (result >= 0) {
        const fmp4_fragment_t *last = &index.fragments[index.count - 1];
        result = last->start_us + last->duration_us;
        if (fstat(fd, &st) || (st.st_size > index.end && (ftruncate(fd, index.end) || fsync(fd))))
            result = -errno;
    }
    fmp4_index_clear(&index);
    close(fd);
    return result;
}
