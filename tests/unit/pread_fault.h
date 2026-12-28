/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Fails chosen reads of the fragment scanner, which is built with 64-bit file
 * offsets, and makes recovery meet a changing file or a disk that does not save.
 * Link the test with -Wl,--wrap for pread64, __pread64_chk, open64 and fsync. */
#ifndef LIGHTNVR_PREAD_FAULT_H
#define LIGHTNVR_PREAD_FAULT_H

#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <sys/types.h>

typedef enum {
    PREAD_OK, PREAD_EIO, PREAD_EOF, PREAD_SHORT_THEN_EIO, PREAD_EINTR_ONCE, PREAD_SHORT_ONCE,
    PREAD_ZERO_FILL
} pread_fault_kind_t;

static struct {
    pread_fault_kind_t kind;
    int64_t offset;  // Reads starting here fail
    size_t min_size; // and asking for at least this much
    int skip;        // Matching reads to let through first
    int fired;
    bool rest;       // The next read continues a short one
} pread_fault;

ssize_t __real_pread64(int fd, void *buffer, size_t size, int64_t offset);
ssize_t __wrap_pread64(int fd, void *buffer, size_t size, int64_t offset);
ssize_t __wrap___pread64_chk(int fd, void *buffer, size_t size, int64_t offset, size_t room);

ssize_t __wrap_pread64(int fd, void *buffer, size_t size, int64_t offset) {
    bool rest = pread_fault.rest && offset == pread_fault.offset + 1;
    pread_fault.rest = false;
    if (pread_fault.kind == PREAD_OK || (!rest && (offset != pread_fault.offset || size < pread_fault.min_size)))
        return __real_pread64(fd, buffer, size, offset);
    if (pread_fault.skip > 0) {
        pread_fault.skip--;
        return __real_pread64(fd, buffer, size, offset);
    }
    int fired = pread_fault.fired++;
    switch (pread_fault.kind) {
        case PREAD_EOF: return 0;
        case PREAD_ZERO_FILL:
            memset(buffer, 0, size);
            return (ssize_t)size;
        case PREAD_EINTR_ONCE:
            if (fired) break;
            errno = EINTR;
            return -1;
        case PREAD_SHORT_ONCE:
            return __real_pread64(fd, buffer, fired ? size : 1, offset);
        case PREAD_SHORT_THEN_EIO:
            pread_fault.rest = !rest;
            if (!rest) return __real_pread64(fd, buffer, 1, offset);
            errno = EIO;
            return -1;
        default:
            errno = EIO;
            return -1;
    }
    return __real_pread64(fd, buffer, size, offset);
}

ssize_t __wrap___pread64_chk(int fd, void *buffer, size_t size, int64_t offset, size_t room) {
    (void)room;
    return __wrap_pread64(fd, buffer, size, offset);
}

static void pread_fault_set(pread_fault_kind_t kind, int64_t offset, size_t min_size) {
    pread_fault.kind = kind;
    pread_fault.offset = offset;
    pread_fault.min_size = min_size;
    pread_fault.fired = 0;
    pread_fault.skip = 0;
    pread_fault.rest = false;
}

typedef enum { NO_EVENT, ON_WRITABLE_OPEN, ON_SYNC } file_event_t;

static struct {
    const char *path;        // Only this file is affected
    dev_t device;
    ino_t inode;
    file_event_t event;      // When to change the file, once
    const char *replacement; // Move this one over it
    bool append;             // or add a byte to it
    int sync_error;          // errno of every sync
    bool sync_once;          // or of the next one only
    int syncs;
} file_fault;

__attribute__((unused)) static void file_fault_set(const char *path) {
    memset(&file_fault, 0, sizeof(file_fault));
    struct stat st;
    if (!path || stat(path, &st)) return;
    file_fault.path = path;
    file_fault.device = st.st_dev;
    file_fault.inode = st.st_ino;
}

int __real_open64(const char *path, int flags, ...);
int __wrap_open64(const char *path, int flags, ...);
int __real_fsync(int fd);
int __wrap_fsync(int fd);

static void file_fault_happen(file_event_t event) {
    if (file_fault.event != event) return;
    file_fault.event = NO_EVENT;
    if (file_fault.replacement) (void)!rename(file_fault.replacement, file_fault.path);
    if (file_fault.append) {
        int fd = __real_open64(file_fault.path, O_WRONLY | O_APPEND);
        (void)!write(fd, "+", 1);
        close(fd);
    }
}

int __wrap_open64(const char *path, int flags, ...) {
    va_list list;
    va_start(list, flags);
    mode_t mode = flags & O_CREAT ? va_arg(list, mode_t) : 0;
    va_end(list);
    if (file_fault.path && (flags & O_ACCMODE) == O_RDWR && !strcmp(path, file_fault.path))
        file_fault_happen(ON_WRITABLE_OPEN);
    return __real_open64(path, flags, mode);
}

int __wrap_fsync(int fd) {
    struct stat st;
    if (!file_fault.path || fstat(fd, &st) || st.st_dev != file_fault.device || st.st_ino != file_fault.inode)
        return __real_fsync(fd);
    file_fault.syncs++;
    int error = file_fault.sync_error;
    if (file_fault.sync_once) file_fault.sync_error = 0;
    if (error) {
        errno = error;
        return -1;
    }
    int result = __real_fsync(fd);
    file_fault_happen(ON_SYNC);
    return result;
}
#endif
