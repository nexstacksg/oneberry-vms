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

#define MAX_HEADER_BOX 0x100000 // 1 MiB. moov and moof hold tables, not media
#define MAX_FRAGMENTS 16384U
#define MAX_CLOSING_INDEX 0x1000000 // 16 MiB. It describes every picture of the file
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

// Some filesystems report bad media with the codes that describe content here.
static int io_error(void) {
    return errno == EINVAL || errno == ENODATA || errno == EBADMSG || errno == EFBIG ? -EIO : -errno;
}

// The caller only asks for bytes inside the size it measured, so an early end
// is a failure too: it says nothing about what the file holds.
static int read_at(int fd, void *buffer, size_t size, int64_t offset) {
    uint8_t *at = buffer;
    while (size) {
        ssize_t count = pread(fd, at, size, offset);
        if (count < 0 && errno == EINTR) continue;
        if (count < 0) return io_error();
        if (!count) return -EIO;
        at += count;
        offset += count;
        size -= (size_t)count;
    }
    return 0;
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

// How a scan ended, for deciding what may be cut.
typedef struct {
    dev_t device;      // The file that was scanned
    ino_t inode;
    int64_t size;      // and its size
    int64_t torn;      // Where a piece starts that ends with the file, or -1
    int64_t moof;      // Last fragment header, whether its media is whole or not
    int64_t media;     // Where that media starts
    int64_t media_end; // and should end, or -1 without a header of its own
    bool whole;        // Nothing follows the last fragment but complete, known boxes
} tail_t;

static int scan(fmp4_index_t *index, int fd, tail_t *tail) {
    struct stat st;
    if (fstat(fd, &st)) return io_error();
    *tail = (tail_t){.device = st.st_dev, .inode = st.st_ino, .size = st.st_size, .torn = -1};
    int added = 0;
    int64_t at = index->end, moof_at = -1;
    fmp4_fragment_t fragment = {0};
    bool closed = false; // An index that only a finished or closing file has
    while (true) {
        int64_t left = st.st_size - at;
        uint8_t head[16];
        if (left < 8) {
            if (!left && moof_at < 0) tail->whole = true;
            else if (!closed) tail->torn = moof_at < 0 ? at : moof_at;
            break;
        }
        int result = read_at(fd, head, 8, at);
        if (result) return result;
        uint64_t size = AV_RB32(head);
        uint32_t type = AV_RB32(head + 4), header = 8;
        if (!at && type != BOX('f','t','y','p') && type != BOX('f','r','e','e')) return -EINVAL;
        if (size == 1) {
            if (left < 16) break;
            result = read_at(fd, head + 8, 8, at + 8);
            if (result) return result;
            size = AV_RB64(head + 8);
            header = 16;
        }
        uint64_t likely = type == BOX('m','o','o','f') ? MAX_HEADER_BOX :
            type == BOX('m','o','o','v') ? MAX_CLOSING_INDEX : 0;
        if (moof_at >= 0 && type == BOX('m','d','a','t') && size <= UINT32_MAX) tail->media_end = at + (int64_t)size;
        if (size < header || size > (uint64_t)left) {
            // A finished conventional file is whole, so this is a torn one.
            if (!index->init_size && type == BOX('m','d','a','t')) return -EINVAL;
            // The writer was here if this is what it writes next at a likely length.
            if (size >= header && !closed &&
                (moof_at < 0 ? size <= likely : type == BOX('m','d','a','t'))) {
                tail->torn = moof_at < 0 ? at : moof_at;
            }
            break;
        }
        // Only complete boxes that carry no media may follow a closing index.
        if (closed && type != BOX('f','r','e','e')) break;
        if (type == BOX('m','d','a','t')) {
            if (!index->init_size) return -EINVAL;
            if (moof_at < 0 || (uint64_t)(at - moof_at) + size > UINT32_MAX) break;
            fragment.offset = moof_at;
            fragment.size = (uint32_t)((uint64_t)(at - moof_at) + size);
            result = append(index, &fragment);
            if (result) return result;
            added++;
            moof_at = -1;
            index->end = at + (int64_t)size;
        } else if (type == BOX('m','o','o','v') || type == BOX('m','o','o','f')) {
            bool init = type == BOX('m','o','o','v');
            if (!init && !index->init_size) return -EINVAL;
            if (moof_at >= 0) break;
            if (init && index->init_size) {
                closed = true; // The index a finished file gets on closing
            } else {
                if (size > MAX_HEADER_BOX) break;
                uint8_t *data = malloc(size);
                if (!data) return -ENOMEM;
                result = read_at(fd, data, size, at);
                span_t body = {data + header, (size_t)size - header};
                bool ok = !result && (init ? parse_moov(index, body) : parse_moof(index, body, &fragment));
                free(data);
                if (result) return result;
                if (!ok) {
                    if (init) return -EINVAL;
                    break;
                }
                if (init) {
                    index->init_offset = at;
                    index->init_size = (uint32_t)size;
                    index->end = at + (int64_t)size;
                } else {
                    moof_at = tail->moof = at;
                    tail->media = at + (int64_t)size;
                    tail->media_end = -1;
                }
            }
        } else if (moof_at >= 0) {
            break;
        } else if (type == BOX('m','f','r','a')) {
            closed = true;
        }
        at += (int64_t)size;
    }
    return added;
}

int fmp4_index_update(fmp4_index_t *index, int fd) {
    tail_t tail;
    return scan(index, fd, &tail);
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

// Bytes a sample of this track has when its fragment does not say.
static bool default_sample_size(span_t moov, uint32_t track, uint32_t *size) {
    span_t mvex, trex;
    uint32_t type;
    if (!find_box(moov, BOX('m','v','e','x'), &mvex)) return false;
    while (next_box(&mvex, &type, &trex)) {
        if (type != BOX('t','r','e','x') || trex.size < 24 || AV_RB32(trex.data + 4) != track) continue;
        *size = AV_RB32(trex.data + 16);
        return true;
    }
    return false;
}

/* Where the samples of every track begin and end, counted from the moof. False
 * for anything but the plain layout the recorder writes, so that a header that
 * is not fully understood never justifies a cut. */
static bool sample_extent(span_t moov, span_t moof, int64_t *begin, int64_t *end) {
    const int64_t limit = (int64_t)UINT32_MAX * 2;
    uint32_t type;
    span_t traf, tfhd, body;
    *begin = limit;
    *end = 0;
    while (next_box(&moof, &type, &traf)) {
        if (type == BOX('m','f','h','d')) continue;
        if (type != BOX('t','r','a','f') || !find_box(traf, BOX('t','f','h','d'), &tfhd)) return false;
        fields_t f = {tfhd, true};
        uint32_t flags = field(&f) & 0xffffff, track = field(&f), size = 0;
        // Offsets must count from this moof
        if ((flags & 0x01) || !(flags & 0x20000) || !default_sample_size(moov, track, &size)) return false;
        if (flags & 0x02) field(&f);
        if (flags & 0x08) field(&f);
        if (flags & 0x10) size = field(&f);
        if (!f.ok) return false;
        int64_t at = -1;
        while (next_box(&traf, &type, &body)) {
            if (type != BOX('t','r','u','n')) continue;
            f = (fields_t){body, true};
            uint32_t head = field(&f), count = field(&f);
            if (head & 0x01) at = (int32_t)field(&f);
            if (head & 0x04) field(&f);
            if (!f.ok || at < 0) return false;
            *begin = FFMIN(*begin, at);
            if (!(head & 0xf00)) {
                if ((uint64_t)count * size > (uint64_t)limit) return false;
                at += (int64_t)count * size;
                count = 0;
            }
            for (uint32_t i = 0; f.ok && i < count; i++) {
                if (head & 0x100) field(&f);
                at += head & 0x200 ? field(&f) : size;
                if (head & 0x400) field(&f);
                if (head & 0x800) field(&f);
                if (at > limit) return false;
            }
            if (!f.ok || at > limit) return false;
            *end = FFMAX(*end, at);
        }
        if (traf.size) return false;
    }
    return !moof.size && *end;
}

static int read_box(int fd, int64_t at, int64_t size, uint8_t **data, span_t *body) {
    if (size < 8 || size > MAX_HEADER_BOX) return -EBADMSG;
    *data = malloc((size_t)size);
    if (!*data) return -ENOMEM;
    *body = (span_t){*data + 8, (size_t)size - 8};
    return read_at(fd, *data, (size_t)size, at);
}

/* A moof or closing index the writer did not finish: known parts, one after the
 * other, until the file ends inside one. When the parts are all there, the
 * length is wrong instead. */
static int check_torn_box(int fd, int64_t at, int64_t size) {
    static const uint32_t header_parts[] = {BOX('m','f','h','d'), BOX('t','r','a','f'), 0};
    static const uint32_t index_parts[] = {BOX('m','v','h','d'), BOX('t','r','a','k'), BOX('m','v','e','x'),
                                           BOX('u','d','t','a'), BOX('m','e','t','a'), 0};
    uint8_t head[8] = {0};
    int result = read_at(fd, head, (size_t)FFMIN(size - at, 8), at);
    if (result) return result;
    if (size - at < 4) return 0;
    int64_t box_end = at + AV_RB32(head);
    if (box_end < at + 8) return -EBADMSG;
    if (size - at < 8) return 0;
    const uint32_t *parts = AV_RB32(head + 4) == BOX('m','o','o','f') ? header_parts : index_parts;
    int64_t part = at + 8;
    while (size - part >= 8) {
        result = read_at(fd, head, 8, part);
        if (result) return result;
        int64_t part_end = part + AV_RB32(head);
        const uint32_t *known = parts;
        while (*known && *known != AV_RB32(head + 4)) known++;
        if (!*known || part_end < part + 8 || part_end > box_end) return -EBADMSG;
        if (part_end > size) return 0;
        part = part_end;
    }
    return part == size && part > at + 8 ? -EBADMSG : 0;
}

/* One wrong length looks like a torn piece, and nothing may follow that gives it
 * away. The sample tables tell how much media there should be, so they must
 * agree with the box that holds it. Returns 0 when the piece may be cut. */
static int check_torn(int fd, const fmp4_index_t *index, const tail_t *tail) {
    uint8_t *moov_data = NULL, *moof_data = NULL;
    span_t moov, moof;
    int64_t begin = 0, end = 0;
    int result = read_box(fd, index->init_offset, index->init_size, &moov_data, &moov);
    if (!result) result = read_box(fd, tail->moof, tail->media - tail->moof, &moof_data, &moof);
    if (!result && !sample_extent(moov, moof, &begin, &end)) result = -EBADMSG;
    free(moov_data);
    free(moof_data);
    if (result) return result;
    begin += tail->moof;
    end += tail->moof;
    if (begin < tail->media + 8 || (tail->media_end >= 0 && end != tail->media_end)) return -EBADMSG;
    if (tail->torn == tail->moof) return end > tail->size ? 0 : -EBADMSG;
    return check_torn_box(fd, tail->torn, tail->size);
}

static bool is_scanned_file(const struct stat *st, const tail_t *tail, int64_t size) {
    return st->st_dev == tail->device && st->st_ino == tail->inode && st->st_size == size;
}

// Only the file that was scanned may be cut, whatever the name stands for now.
static int cut(int fd, const tail_t *tail) {
    struct stat st;
    if (fstat(fd, &st)) return io_error();
    if (!is_scanned_file(&st, tail, tail->size)) return -EAGAIN;
    int result;
    do result = ftruncate(fd, tail->torn); while (result && errno == EINTR);
    return result ? io_error() : 0;
}

static int sync_file(int fd) {
    int result;
    do result = fsync(fd); while (result && errno == EINTR);
    return result ? io_error() : 0;
}

/* Request cache eviction and compare the fragment lists after syncing. */
static int check_saved(int fd, const fmp4_index_t *index) {
    (void)posix_fadvise(fd, 0, 0, POSIX_FADV_DONTNEED);
    fmp4_index_t saved = {0};
    tail_t tail;
    int result = scan(&saved, fd, &tail);
    if (result >= 0) {
        bool same = tail.whole && saved.count == index->count && saved.end == index->end &&
            !memcmp(saved.fragments, index->fragments, index->count * sizeof(*index->fragments));
        result = same ? 0 : -EAGAIN;
    } else if (!fmp4_error_is_temporary(result)) {
        // The first scan recognized this file. A conflicting readback cannot
        // establish its format or justify finalizing the catalog row.
        result = -EAGAIN;
    }
    fmp4_index_clear(&saved);
    return result;
}

int64_t fmp4_recover(const char *path, bool *unsaved) {
    *unsaved = false;
    int fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC), writable = -1;
    if (fd < 0) return io_error();
    fmp4_index_t index = {0};
    tail_t tail = {.torn = -1};
    int64_t result = scan(&index, fd, &tail);
    if (result >= 0) {
        if (!index.count) result = -ENODATA;
        else if (tail.torn >= 0) result = check_torn(fd, &index, &tail);
        else result = tail.whole ? 0 : -EBADMSG;
    }
    int64_t size = tail.size;
    if (!result && tail.torn >= 0) {
        writable = open(path, O_RDWR | O_NOFOLLOW | O_CLOEXEC);
        result = writable < 0 ? io_error() : cut(writable, &tail);
        size = tail.torn;
    }
    // Every time, since an earlier attempt may have cut the file and then failed
    if (!result || (result == -EBADMSG && index.count)) {
        int synced = sync_file(writable < 0 ? fd : writable);
        if (synced) {
            *unsaved = true;
            result = synced;
        }
    }
    if (!result) result = check_saved(fd, &index);
    // The answer must be about the file the caller will find under this name
    struct stat st;
    if (!fmp4_error_is_temporary(result)) {
        if (lstat(path, &st)) result = io_error();
        else if (!is_scanned_file(&st, &tail, size)) result = -EAGAIN;
    }
    if (!result) {
        const fmp4_fragment_t *last = &index.fragments[index.count - 1];
        result = last->start_us + last->duration_us;
    }
    if (writable >= 0) close(writable);
    close(fd);
    fmp4_index_clear(&index);
    return result;
}

bool fmp4_error_is_temporary(int64_t result) {
    return result < 0 && result != -EINVAL && result != -ENODATA && result != -EBADMSG && result != -EFBIG;
}
