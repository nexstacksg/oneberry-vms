/* SPDX-License-Identifier: GPL-3.0-or-later */
#define _POSIX_C_SOURCE 200809L
#define _FILE_OFFSET_BITS 64
#include "storage/recording_capacity.h"
#include "video/recording_file.h"
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/stat.h>
#include <libavutil/error.h>
#include <libavutil/mem.h>

typedef struct {
    int fd;
    recording_claim_t *claim;
    uint64_t admitted;
    bool finishing, video, order_header;
} recording_file_t;

void recording_file_video_packet(AVIOContext *io) {
    recording_file_t *file = io->opaque;
    file->video = true;
}

int recording_file_admit_packet(AVIOContext *io, int size) {
    if (io->error < 0) return io->error;
    if (size < 0) return AVERROR(EINVAL);
    recording_file_t *file = io->opaque;
    int64_t position = avio_tell(io);
    if (position < 0) return (int)position;
    // Interleaving can hold packets that aren't reflected in avio_tell yet.
    uint64_t end = FFMAX(file->admitted, (uint64_t)position) + (uint64_t)size;
    int result = recording_claim_check(file->claim, end, false);
    if (result == 0) file->admitted = end;
    return result;
}

void recording_file_finish(AVIOContext *io) {
    recording_file_t *file = io->opaque;
    file->finishing = true;
}

void recording_file_order_header(AVIOContext *io) {
    recording_file_t *file = io->opaque;
    file->order_header = true;
}

#if LIBAVFORMAT_VERSION_MAJOR >= 61
static int write_file(void *opaque, const uint8_t *buffer, int size) {
#else
static int write_file(void *opaque, uint8_t *buffer, int size) {
#endif
    recording_file_t *file = opaque;
    int fd = file->fd;
    off_t offset = lseek(fd, 0, SEEK_CUR);
    if (offset < 0) return AVERROR(errno);
    // A policy change must stop the next packet, not fail a buffered flush.
    // FFmpeg latches AVIO errors and cannot write the MP4 trailer afterward.
    uint64_t end = (uint64_t)offset + (uint64_t)size;
    bool draining = file->finishing || end <= file->admitted;
    int result = recording_claim_check(file->claim, end, draining);
    if (result < 0) return result;
    int done = 0;
    while (done < size) {
        ssize_t count = write(fd, buffer + done, (size_t)(size - done));
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return AVERROR(count < 0 ? errno : EIO);
        done += (int)count;
        recording_claim_written(file->claim, offset + done, file->video);
    }
    return done;
}

static int64_t seek_file(void *opaque, int64_t offset, int whence) {
    recording_file_t *file = opaque;
    int fd = file->fd;
    if (whence == AVSEEK_SIZE) {
        struct stat st;
        return fstat(fd, &st) == 0 ? st.st_size : AVERROR(errno);
    }
    if (file->order_header && file->finishing && whence == SEEK_SET &&
        offset < lseek(fd, 0, SEEK_CUR) && fdatasync(fd)) return AVERROR(errno);
    off_t result = lseek(fd, offset, whence & ~AVSEEK_FORCE);
    return result < 0 ? AVERROR(errno) : result;
}

int recording_file_open(AVIOContext **context, const char *path) {
    return recording_file_open_stream(context, path, NULL, 0);
}

int recording_file_open_stream(AVIOContext **context, const char *path,
                               const char *stream, int seconds) {
    if (!context || *context || !path || !*path) return AVERROR(EINVAL);
    recording_file_t *file = av_mallocz(sizeof(*file));
    unsigned char *buffer = av_malloc(32768);
    if (!file || !buffer) {
        av_free(file);
        av_free(buffer);
        return AVERROR(ENOMEM);
    }
    AVIOContext *io = avio_alloc_context(buffer, 32768, 1, file, NULL,
                                         write_file, seek_file);
    if (!io) {
        av_free(file);
        av_free(buffer);
        return AVERROR(ENOMEM);
    }
    file->fd = recording_claim_open(&file->claim, stream, path, seconds);
    if (file->fd < 0) {
        int error = AVERROR(errno);
        av_freep(&io->buffer);
        avio_context_free(&io);
        av_free(file);
        return error;
    }
    *context = io;
    return 0;
}

int recording_file_sync(AVIOContext *io) {
    avio_flush(io);
    if (io->error < 0) return io->error;
    recording_file_t *file = io->opaque;
    int result;
    do result = fdatasync(file->fd); while (result && errno == EINTR);
    return result ? AVERROR(errno) : 0;
}

int recording_file_close(AVIOContext **context) {
    if (!context || !*context) return 0;
    AVIOContext *io = *context;
    avio_flush(io);
    int error = io->error;
    recording_file_t *file = io->opaque;
    /* Never retry close after EINTR: on Linux the descriptor is already freed. */
    if (close(file->fd) < 0 && error >= 0) error = AVERROR(errno);
    recording_claim_close(file->claim, error);
    av_free(file);
    av_freep(&io->buffer);
    avio_context_free(context);
    return error < 0 ? error : 0;
}
