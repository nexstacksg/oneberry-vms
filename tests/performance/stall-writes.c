// SPDX-License-Identifier: GPL-3.0-or-later
// LD_PRELOAD helper for ingestion-baseline.py --faults. While STALL_FILE exists,
// writes to an MP4 whose path contains the text in that file block, as on a disk
// that has stopped answering.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

static int stalled(int fd) {
    const char *control = getenv("STALL_FILE");
    int file = control ? open(control, O_RDONLY | O_CLOEXEC) : -1;
    if (file < 0) return 0;
    char text[64] = {0}, link[64], path[4096] = {0};
    ssize_t length = read(file, text, sizeof(text) - 1);
    close(file);
    snprintf(link, sizeof(link), "/proc/self/fd/%d", fd);
    return length > 0 && readlink(link, path, sizeof(path) - 1) > 0 &&
           strstr(path, ".mp4") && strstr(path, text);
}

ssize_t write(int fd, const void *data, size_t size) {
    while (stalled(fd)) usleep(100000);
    return syscall(SYS_write, fd, data, size);
}
