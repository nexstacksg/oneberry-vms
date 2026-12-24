/* Exercise the actual reader loop: a failed segment must keep each recording row
 * paired with its own file. Swapping the output path while the row was still open
 * left the retried file with no row and gave the old row the wrong size.
 *
 * Preserve interrupted footage for reconciliation and give the retry its own row. */
#include "../../src/video/mp4_writer_thread.c"
#include "unity.h"

#define MAX_ROWS 4

typedef struct {
    char path[MAX_PATH_LENGTH];
    time_t start, end;
    uint64_t size;
    bool complete;
    bool deleted;
} row_t;

static mp4_writer_t writer;
static mp4_writer_thread_t reader;
static char test_dir[64];
static row_t rows[MAX_ROWS];
static bool rollback, late_start;
static time_t clock_value = 1700000000;
time_t __wrap_time(time_t *value) {
    if (value) *value = clock_value;
    return clock_value;
}

static int row_count, segment_calls, paths_prepared, placement_failures, placement_waits;

static void write_file(const char *path, size_t size) {
    FILE *file = fopen(path, "wb");
    TEST_ASSERT_NOT_NULL(file);
    for (size_t i = 0; i < size; i++) fputc('x', file);
    fclose(file);
}

uint64_t __wrap_add_recording_metadata(const recording_metadata_t *metadata) {
    TEST_ASSERT_LESS_THAN_INT(MAX_ROWS, row_count);
    safe_strcpy(rows[row_count].path, metadata->file_path, MAX_PATH_LENGTH, 0);
    rows[row_count].start = metadata->start_time;
    return (uint64_t)++row_count;
}

int __wrap_update_recording_metadata(uint64_t id, time_t end_time, uint64_t size, bool complete) {
    TEST_ASSERT_TRUE(id >= 1 && id <= (uint64_t)row_count);
    rows[id - 1].end = end_time;
    rows[id - 1].size = size;
    rows[id - 1].complete = complete;
    return 0;
}

/* The discard path: only a row that is still incomplete may be removed this way. */
int __wrap_delete_stale_incomplete_recording_metadata(uint64_t id) {
    TEST_ASSERT_TRUE(id >= 1 && id <= (uint64_t)row_count);
    TEST_ASSERT_FALSE(rows[id - 1].complete);
    TEST_ASSERT_FALSE(rows[id - 1].deleted);
    rows[id - 1].deleted = true;
    return 0;
}

static int archive_updates;
static time_t archive_first_keyframe_time;
int __wrap_update_recording_archive_metadata(uint64_t id, const char *container,
    time_t first_keyframe_time, time_t last_keyframe_time,
    int64_t first_pts, int64_t last_pts) {
    (void)last_keyframe_time; (void)first_pts; (void)last_pts;
    TEST_ASSERT_TRUE(id >= 1 && id <= (uint64_t)row_count);
    TEST_ASSERT_EQUAL_STRING("mp4", container);
    archive_updates++;
    archive_first_keyframe_time = first_keyframe_time;
    return 0;
}

int __wrap_update_stream_storage_cache_add_recording(const char *name, uint64_t size) {
    (void)name; (void)size;
    return 0;
}

int __wrap_av_usleep(unsigned usec) {
    if (rollback && usec == 500000) {
        clock_value -= 3600;
        rollback = false;
    }
    if (usec == 1000000) placement_waits++;
    return 0;
}

int __wrap_get_stream_config_by_name(const char *name, stream_config_t *config) {
    (void)name; (void)config;
    return -1;
}

bool __wrap_storage_should_pause_recording(void) { return false; }

int __wrap_prepare_placed_mp4_recording_path(const config_t *config, const char *name,
    time_t timestamp, char *path, size_t size, storage_placement_t *placement) {
    (void)config; (void)name; (void)timestamp;
    memset(placement, 0, sizeof(*placement));
    if (placement_failures > 0) {
        placement_failures--;
        return -1;
    }
    snprintf(path, size, "%s/segment_%d.mp4", test_dir, ++paths_prepared);
    return 0;
}

int __wrap_record_segment(const char *url, const char *path, int duration, int audio,
    AVFormatContext **input, segment_info_t *segment,
    record_segment_started_cb started, record_segment_activity_cb activity,
    void *opaque, atomic_int *shutdown_flag) {
    (void)url; (void)duration; (void)audio; (void)input; (void)segment;
    (void)activity; (void)shutdown_flag;
    segment_calls++;
    TEST_ASSERT_LESS_OR_EQUAL_INT(2, segment_calls);
    if (late_start && segment_calls == 1) clock_value += 2;
    started(opaque, clock_value, 1234);
    if (late_start && segment_calls == 1) {
        clock_value += 3;
        write_file(path, 10);
        return 0;
    }
    if (segment_calls == 1) {
        write_file(path, 10);
        return AVERROR(ENOSPC);
    }
    write_file(path, 20);
    reader.running = 0;
    return 0;
}

void setUp(void) {
    rollback = late_start = false;
    clock_value = 1700000000;
    g_config.max_streams = MAX_STREAMS;
    strcpy(test_dir, "/tmp/lightnvr_retry_pairing_XXXXXX");
    TEST_ASSERT_NOT_NULL(mkdtemp(test_dir));
    memset(&writer, 0, sizeof(writer));
    memset(&reader, 0, sizeof(reader));
    memset(rows, 0, sizeof(rows));
    row_count = segment_calls = paths_prepared = placement_failures = placement_waits = 0;
    archive_updates = 0;
    archive_first_keyframe_time = 0;
    strcpy(writer.stream_name, "retry-pairing");
    snprintf(writer.output_path, sizeof(writer.output_path), "%s/segment_0.mp4", test_dir);
    writer.segment_duration = 30;
    writer.last_rotation_time = time(NULL);
    writer.thread_ctx = &reader;
    reader.writer = &writer;
    reader.running = 1;
    strcpy(reader.rtsp_url, "rtsp://unused/test");
}

void tearDown(void) {
    char path[MAX_PATH_LENGTH];
    for (int i = 0; i <= paths_prepared; i++) {
        snprintf(path, sizeof(path), "%s/segment_%d.mp4", test_dir, i);
        unlink(path);
    }
    rmdir(test_dir);
}

static void assert_each_file_kept_its_own_row(void) {
    TEST_ASSERT_EQUAL_INT(2, segment_calls);
    TEST_ASSERT_EQUAL_INT(2, row_count);
    TEST_ASSERT_TRUE(strcmp(rows[0].path, rows[1].path) != 0);

    /* Keep uncertain footage paired with its incomplete row for reconciliation. */
    struct stat st;
    TEST_ASSERT_FALSE(rows[0].deleted);
    TEST_ASSERT_FALSE(rows[0].complete);
    TEST_ASSERT_EQUAL_INT(0, stat(rows[0].path, &st));
    TEST_ASSERT_EQUAL_INT(10, st.st_size);

    /* The retried file keeps its own row, with its own size. */
    TEST_ASSERT_FALSE(rows[1].deleted);
    TEST_ASSERT_EQUAL_INT(0, stat(rows[1].path, &st));
    TEST_ASSERT_EQUAL_INT(20, (int)st.st_size);
    TEST_ASSERT_EQUAL_UINT64(20, rows[1].size);

    /* Each started segment recorded its keyframe time for the archive index. */
    TEST_ASSERT_EQUAL_INT(2, archive_updates);
    TEST_ASSERT_EQUAL_INT64(clock_value, archive_first_keyframe_time);
}

static void test_failed_segment_finalizes_its_row_before_the_retry_file(void) {
    mp4_writer_rtsp_thread(&reader);
    assert_each_file_kept_its_own_row();
}

static void test_blocked_placement_waits_and_keeps_the_rows_paired(void) {
    placement_failures = 2;
    mp4_writer_rtsp_thread(&reader);
    assert_each_file_kept_its_own_row();
    TEST_ASSERT_EQUAL_INT(2, placement_waits);
}

static void test_clock_rollback_keeps_new_file_and_row_pairing(void) {
    rollback = true;
    mp4_writer_rtsp_thread(&reader);
    assert_each_file_kept_its_own_row();
}

/* The camera connects just before a boundary and its first picture comes after. */
static void test_file_that_starts_after_its_boundary_stays_in_order(void) {
    late_start = true;
    clock_value = 1700000009; /* One second before a 30 second boundary */
    mp4_writer_rtsp_thread(&reader);
    TEST_ASSERT_EQUAL_INT(2, row_count);
    TEST_ASSERT_EQUAL_INT64(1700000011, rows[0].start);
    TEST_ASSERT_EQUAL_INT64(1700000014, rows[0].end);
    TEST_ASSERT_EQUAL_INT64(1700000014, rows[1].start);
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_clock_rollback_keeps_new_file_and_row_pairing);
    RUN_TEST(test_failed_segment_finalizes_its_row_before_the_retry_file);
    RUN_TEST(test_file_that_starts_after_its_boundary_stays_in_order);
    RUN_TEST(test_blocked_placement_waits_and_keeps_the_rows_paired);
    return UNITY_END();
}
