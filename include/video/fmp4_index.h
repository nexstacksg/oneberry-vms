/* SPDX-License-Identifier: GPL-3.0-or-later */
#ifndef LIGHTNVR_FMP4_INDEX_H
#define LIGHTNVR_FMP4_INDEX_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Seek entries read from the file's own boxes, so a growing file, a file left
 * by a crash and a rebuilt index all use the same rules. A fragment is listed
 * only when its moof and mdat are both complete. */

typedef struct {
    int64_t offset;       // First byte of the moof
    int64_t start_us;     // Presentation time of the first video sample
    int64_t keyframe_us;  // First keyframe inside the fragment, or -1
    uint32_t size;        // moof and mdat together
    uint32_t duration_us;
} fmp4_fragment_t;

typedef struct {
    int64_t init_offset;  // moov that initialises every fragment
    uint32_t init_size;
    int64_t end;          // Everything before this offset is complete
    int64_t synced;       // Everything before this offset survives a power cut
    fmp4_fragment_t *fragments;
    size_t count, capacity;
    // Video track, from the moov
    uint32_t track, timescale, default_duration, default_flags;
    int64_t edit_start;
} fmp4_index_t;

/* Add fragments completed since the last call. Returns how many were added, or
 * a negative errno: -EINVAL when the file is not a fragmented recording, -EFBIG
 * when it has too many fragments, anything else when it could not be read. A
 * damaged or unfinished tail is not an error; it ends the index. Fragments
 * found before an error stay listed, and a later call continues after them. */
int fmp4_index_update(fmp4_index_t *index, int fd);
void fmp4_index_clear(fmp4_index_t *index);

/* The last fragment holding a keyframe at or before the time, or -1. */
int64_t fmp4_index_seek(const fmp4_index_t *index, int64_t time_us);

/* Cut an interrupted recording back to its last complete fragment. Returns the
 * playable duration in microseconds, or a negative errno.
 *
 * Only an unfinished last piece is cut, and only when the file's own tables agree
 * that it is unfinished: the media they describe must reach beyond the end of
 * the file. A wrong length alone never costs footage. Until all of that was read
 * any failure leaves the file as it was.
 *
 * A duration is returned only once the kept media was synced and its structure
 * read back. Each call does this, also when there is nothing left to cut, so a
 * failure is safe to repeat, even after a restart. unsaved is set when the sync
 * itself failed: the file may be shorter already, and because a later sync cannot
 * bring back what the disk lost, the caller should remember it. -EAGAIN means the
 * file was changed or replaced meanwhile; a replacement is never modified.
 *
 * These results describe the content, so trying again gives the same answer:
 *   -EINVAL   not a fragmented recording, or an ordinary finished file
 *   -ENODATA  no complete fragment
 *   -EBADMSG  something follows the last fragment that recovery cannot explain
 *   -EFBIG    too many fragments
 * Every other error is a failure to read or write the file. */
int64_t fmp4_recover(const char *path, bool *unsaved);

/* Whether an error of either call above came from reading the file, not from what
 * it holds, so that trying again can give another answer. */
bool fmp4_error_is_temporary(int64_t result);

#endif
