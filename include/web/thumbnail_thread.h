/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

/**
 * @file thumbnail_thread.h
 * @brief Detached pthread-based thumbnail generation with async completion
 *
 * This module offloads thumbnail generation to detached pthreads to avoid
 * blocking the libuv thread pool. When generation completes, a uv_async
 * callback is triggered to send the response back to the client.
 */

#ifndef THUMBNAIL_THREAD_H
#define THUMBNAIL_THREAD_H

#include <stdint.h>
#include <uv.h>

struct libuv_connection;

/**
 * @brief Initialize the thumbnail thread subsystem
 *
 * Must be called once during server initialization, before any thumbnail
 * requests are processed.
 *
 * @param loop The libuv event loop (for uv_async callbacks)
 * @return 0 on success, -1 on error
 */
int thumbnail_thread_init(uv_loop_t *loop);

/**
 * @brief Shutdown the thumbnail thread subsystem
 *
 * Waits for all in-flight thumbnail generations to complete, then cleans up
 * resources. Must be called during server shutdown.
 */
void thumbnail_thread_shutdown(void);

/** Prepare a request on the HTTP worker. The connection owns it until start. */
int thumbnail_thread_defer(struct libuv_connection *conn, uint64_t recording_id,
                           int64_t sample_key, const char *input_path,
                           const char *output_path, double seek_seconds);

/** Consume the deferred request on the loop after the HTTP worker returns. */
int thumbnail_thread_start(struct libuv_connection *conn);

/**
 * @brief Get the number of active thumbnail generation threads
 *
 * Useful for monitoring and debugging.
 *
 * @return Number of active threads
 */
int thumbnail_thread_get_active_count(void);

#endif /* THUMBNAIL_THREAD_H */
