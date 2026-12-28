/* SPDX-License-Identifier: GPL-3.0-or-later */
#ifndef LIGHTNVR_RECORDING_FILE_H
#define LIGHTNVR_RECORDING_FILE_H
#include <libavformat/avio.h>

/* Own a newly created regular file for the lifetime of the custom AVIO context.
 * Existing paths (including symlinks) are never opened or removed. Call only
 * recording_file_close on contexts returned by recording_file_open. */
int recording_file_open(AVIOContext **context, const char *path);
int recording_file_open_stream(AVIOContext **context, const char *path,
                               const char *stream, int seconds);
void recording_file_video_packet(AVIOContext *io);
int recording_file_admit_packet(AVIOContext *io, int size);
void recording_file_finish(AVIOContext *io);
/* Sync before the closing seek back to the header, so a power cut can never
 * keep the new header without the index it relies on. */
void recording_file_order_header(AVIOContext *io);
/* Write out what FFmpeg buffered, then wait until the disk has it. */
int recording_file_sync(AVIOContext *io);
int recording_file_close(AVIOContext **context);
#endif
