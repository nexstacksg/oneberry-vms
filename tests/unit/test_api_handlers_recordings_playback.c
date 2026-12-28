#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "unity.h"
#include "pread_fault.h"
#include "database/db_recordings.h"
#include "video/recording_path.h"
#include "video/recording_transcode.h"
#include "web/api_handlers_recordings_playback.h"
#include "web/httpd_utils.h"
#include "storage/storage_source.h"

static char directory[] = "/tmp/lightnvr_playback_apiXXXXXX";
static recording_metadata_t recording;
static http_request_t request;
static http_response_t response;
static bool hevc, allowed;
static int probe_calls, prepare_calls, serve_calls;
static recording_transcode_status_t transcode_status;
static char served_path[MAX_PATH_LENGTH];
static int source_status;
static size_t served_limit;

int __wrap_storage_source_remote(uint64_t id, storage_remote_source_t *source) {
    (void)source;
    TEST_ASSERT_TRUE(allowed);
    TEST_ASSERT_EQUAL_UINT64(42, id);
    return STORAGE_SOURCE_MISSING;
}

int __wrap_storage_source_resolve(uint64_t id, char path[MAX_PATH_LENGTH], char error[256]) {
    TEST_ASSERT_TRUE(allowed);
    TEST_ASSERT_EQUAL_UINT64(42, id);
    snprintf(path, MAX_PATH_LENGTH, "%s", recording.file_path);
    error[0] = 0;
    return source_status;
}

static int lookups, closes_at_lookup;

int __wrap_get_recording_metadata_by_id(uint64_t id, recording_metadata_t *out) {
    if (++lookups == closes_at_lookup) recording.is_complete = true;
    *out = recording;
    return id == 42 ? 0 : -1;
}

int __wrap_httpd_authorize_camera_identity_action_with_context(
    const http_request_t *req, http_response_t *res,
    authorization_action_t action, const char *camera_uuid,
    const char *legacy_stream_name, user_t *user, fleet_camera_t *camera,
    authorization_evaluation_t *evaluation) {
    (void)req; (void)camera_uuid; (void)legacy_stream_name;
    (void)user; (void)camera; (void)evaluation;
    TEST_ASSERT_EQUAL_INT(AUTHZ_RECORDINGS_REPLAY, action);
    if (!allowed) http_response_set_json_error(res, 403, "Forbidden");
    return allowed;
}

bool __wrap_recording_needs_hevc_transcode(const char *path) {
    TEST_ASSERT_EQUAL_STRING(recording.file_path, path);
    probe_calls++;
    return hevc;
}

recording_transcode_status_t __wrap_request_recording_transcode_cache(
    const char *source, const char *cache) {
    TEST_ASSERT_EQUAL_STRING(recording.file_path, source);
    TEST_ASSERT_NOT_NULL(strstr(cache, "/transcoded/42.mp4"));
    prepare_calls++;
    return transcode_status;
}

int __wrap_http_serve_file(const http_request_t *req, const http_response_t *res,
                         const char *path, const char *type, const char *headers) {
    (void)res;
    TEST_ASSERT_EQUAL_STRING("video/mp4", type);
    TEST_ASSERT_NOT_NULL(strstr(headers, "Accept-Ranges: bytes"));
    TEST_ASSERT_EQUAL_STRING("bytes=0-1023", http_request_get_header(req, "Range"));
    snprintf(served_path, sizeof(served_path), "%s", path);
    serve_calls++;
    return 0;
}

int __wrap_http_serve_file_prefix(const http_request_t *req, const http_response_t *res,
                                  const char *path, size_t size, const char *type,
                                  const char *headers) {
    (void)req; (void)res;
    TEST_ASSERT_EQUAL_STRING("video/mp4", type);
    TEST_ASSERT_NOT_NULL(strstr(headers, "no-store"));
    snprintf(served_path, sizeof(served_path), "%s", path);
    served_limit = size;
    serve_calls++;
    return 0;
}

void setUp(void) {
    recording.playback_issue[0] = '\0';
    http_request_init(&request);
    http_response_init(&response);
    strcpy(request.path, "/api/recordings/play/42");
    strcpy(request.query_string, "prepare=1");
    strcpy(request.headers[0].name, "Range");
    strcpy(request.headers[0].value, "bytes=0-1023");
    request.num_headers = 1;
    hevc = allowed = true;
    probe_calls = prepare_calls = serve_calls = 0;
    transcode_status = RECORDING_TRANSCODE_PENDING;
    source_status = STORAGE_SOURCE_READY;
    served_limit = 0;
    lookups = closes_at_lookup = 0;
    pread_fault_set(PREAD_OK, 0, 0);
}

void tearDown(void) { http_response_free(&response); }

static const char *response_header(const char *name) {
    for (int i = 0; i < response.num_headers; i++) {
        if (strcasecmp(response.headers[i].name, name) == 0) return response.headers[i].value;
    }
    return NULL;
}

void test_hevc_preparation_returns_retryable_json_without_serving_media(void) {
    handle_recordings_playback(&request, &response);
    TEST_ASSERT_EQUAL_INT(202, response.status_code);
    TEST_ASSERT_EQUAL_STRING("{\"status\":\"preparing\"}", response.body);
    TEST_ASSERT_EQUAL_STRING("2", response_header("Retry-After"));
    TEST_ASSERT_NOT_NULL(strstr(response_header("Cache-Control"), "no-store"));
    TEST_ASSERT_EQUAL_INT(1, prepare_calls);
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
}

void test_uncached_media_request_returns_prompt_retry_instead_of_waiting(void) {
    strcpy(request.query_string, "transcode=1");
    handle_recordings_playback(&request, &response);
    TEST_ASSERT_EQUAL_INT(503, response.status_code);
    TEST_ASSERT_EQUAL_STRING("2", response_header("Retry-After"));
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
}

void test_hevc_media_plays_original_without_probe_or_preparation(void) {
    request.query_string[0] = '\0';
    handle_recordings_playback(&request, &response);
    TEST_ASSERT_EQUAL_INT(200, response.status_code);
    TEST_ASSERT_EQUAL_INT(1, serve_calls);
    TEST_ASSERT_EQUAL_STRING(recording.file_path, served_path);
    TEST_ASSERT_EQUAL_INT(0, probe_calls);
    TEST_ASSERT_EQUAL_INT(0, prepare_calls);
}

void test_h264_preparation_is_ready_without_a_transcode(void) {
    hevc = false;
    handle_recordings_playback(&request, &response);
    TEST_ASSERT_EQUAL_INT(200, response.status_code);
    TEST_ASSERT_EQUAL_STRING("{\"status\":\"ready\"}", response.body);
    TEST_ASSERT_EQUAL_INT(0, prepare_calls);
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
}

void test_h264_media_uses_original_with_range_support(void) {
    hevc = false;
    request.query_string[0] = '\0';
    handle_recordings_playback(&request, &response);
    TEST_ASSERT_EQUAL_INT(1, serve_calls);
    TEST_ASSERT_EQUAL_STRING(recording.file_path, served_path);
}

void test_failed_transcode_reports_error_instead_of_unplayable_original(void) {
    transcode_status = RECORDING_TRANSCODE_FAILED;
    handle_recordings_playback(&request, &response);
    TEST_ASSERT_EQUAL_INT(500, response.status_code);
    TEST_ASSERT_NOT_NULL(strstr(response.body, "Unable to prepare recording"));
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
}

void test_preparation_requires_recording_replay_authorization(void) {
    allowed = false;
    handle_recordings_playback(&request, &response);
    TEST_ASSERT_EQUAL_INT(403, response.status_code);
    TEST_ASSERT_EQUAL_INT(0, probe_calls);
    TEST_ASSERT_EQUAL_INT(0, prepare_calls);
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
}

void test_cached_hevc_media_skips_probe_and_conversion(void) {
    char cache[MAX_PATH_LENGTH], cache_dir[MAX_PATH_LENGTH];
    snprintf(cache_dir, sizeof(cache_dir), "%s/transcoded", directory);
    TEST_ASSERT_EQUAL_INT(0, mkdir(cache_dir, 0700));
    TEST_ASSERT_EQUAL_INT(0, build_recording_transcode_cache_path(directory, 42, cache, sizeof(cache)));
    FILE *file = fopen(cache, "w");
    TEST_ASSERT_NOT_NULL(file);
    fputs("cached video", file);
    fclose(file);
    strcpy(request.query_string, "transcode=1");
    handle_recordings_playback(&request, &response);
    unlink(cache);
    rmdir(cache_dir);
    TEST_ASSERT_EQUAL_INT(1, serve_calls);
    TEST_ASSERT_EQUAL_STRING(cache, served_path);
    TEST_ASSERT_EQUAL_INT(0, probe_calls);
    TEST_ASSERT_EQUAL_INT(0, prepare_calls);
}

void test_archive_preparation_returns_retry_without_starting_transcode(void) {
    source_status = STORAGE_SOURCE_PREPARING;
    strcpy(request.query_string, "prepare=1&transcode=0");
    handle_recordings_playback(&request, &response);
    TEST_ASSERT_EQUAL_INT(202, response.status_code);
    TEST_ASSERT_EQUAL_STRING("2", response_header("Retry-After"));
    TEST_ASSERT_NOT_NULL(strstr(response.body, "\"source\":\"archive\""));
    TEST_ASSERT_EQUAL_INT(0, probe_calls);
    TEST_ASSERT_EQUAL_INT(0, prepare_calls);
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
}

void test_archive_media_preparation_failure_and_deletion_are_not_served(void) {
    const int sources[] = {STORAGE_SOURCE_PREPARING, STORAGE_SOURCE_ERROR, STORAGE_SOURCE_MISSING, STORAGE_SOURCE_DELETING};
    const int statuses[] = {503, 503, 404, 409};
    for (size_t i = 0; i < sizeof(sources) / sizeof(sources[0]); i++) {
        source_status = sources[i];
        request.query_string[0] = '\0';
        handle_recordings_playback(&request, &response);
        TEST_ASSERT_EQUAL_INT(statuses[i], response.status_code);
        TEST_ASSERT_EQUAL_INT(0, probe_calls);
        TEST_ASSERT_EQUAL_INT(0, prepare_calls);
        TEST_ASSERT_EQUAL_INT(0, serve_calls);
        http_response_free(&response);
        http_response_init(&response);
    }
}

void test_source_only_preparation_never_probes_or_transcodes_hevc(void) {
    strcpy(request.query_string, "prepare=1&transcode=0");
    handle_recordings_playback(&request, &response);
    TEST_ASSERT_EQUAL_INT(200, response.status_code);
    TEST_ASSERT_EQUAL_INT(0, probe_calls);
    TEST_ASSERT_EQUAL_INT(0, prepare_calls);
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
}

/* A segment that is still being recorded cannot be played yet: the MP4
 * index (moov) is only written when the segment is finalized, so playback
 * must fail fast with a clear HTTP 409 instead of serving an undecodable
 * partial file (#482). */
void test_in_progress_recording_is_rejected_with_conflict(void) {
    bool saved_is_complete = recording.is_complete;
    recording.is_complete = false;
    handle_recordings_playback(&request, &response);
    recording.is_complete = saved_is_complete;
    TEST_ASSERT_EQUAL_INT(409, response.status_code);
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
    TEST_ASSERT_EQUAL_INT(0, prepare_calls);
}

/* The smallest fragmented recording the index accepts: 1 s fragments. */
typedef struct {
    uint8_t data[4096];
    size_t size;
} bytes_t;

static void put32(bytes_t *out, uint32_t value) {
    for (int shift = 24; shift >= 0; shift -= 8) out->data[out->size++] = (uint8_t)(value >> shift);
}

static size_t begin(bytes_t *out, const char *type) {
    size_t at = out->size;
    put32(out, 0);
    memcpy(out->data + out->size, type, 4);
    out->size += 4;
    return at;
}

static void end(bytes_t *out, size_t at) {
    size_t size = out->size;
    out->size = at;
    put32(out, (uint32_t)(size - at));
    out->size = size;
}

static void full_box(bytes_t *out, const char *type, const uint32_t *values, size_t count) {
    size_t at = begin(out, type);
    for (size_t i = 0; i < count; i++) put32(out, values[i]);
    end(out, at);
}

#define FULL_BOX(out, type, ...) \
    full_box(out, type, (const uint32_t[]){__VA_ARGS__}, sizeof((const uint32_t[]){__VA_ARGS__}) / 4)

static size_t fragment(bytes_t *out, uint32_t number) {
    size_t moof = begin(out, "moof"), traf = begin(out, "traf");
    FULL_BOX(out, "tfhd", 0, 1);
    FULL_BOX(out, "tfdt", 0, number * 1000);
    FULL_BOX(out, "trun", 0x104, 1, 0, 1000); // One keyframe lasting a second
    end(out, traf);
    end(out, moof);
    FULL_BOX(out, "mdat", 1, 2, 3, 4);
    return out->size;
}

static size_t init_end, sealed_ends[2];

static void write_open_recording(void) {
    bytes_t out = {0};
    FULL_BOX(&out, "free", 0, 0);
    FULL_BOX(&out, "ftyp", 0x69736f6d, 0);
    size_t moov = begin(&out, "moov"), trak = begin(&out, "trak");
    FULL_BOX(&out, "tkhd", 0, 0, 0, 1);
    size_t mdia = begin(&out, "mdia");
    FULL_BOX(&out, "mdhd", 0, 0, 0, 1000);
    FULL_BOX(&out, "hdlr", 0, 0, 0x76696465);
    end(&out, mdia);
    end(&out, trak);
    size_t mvex = begin(&out, "mvex");
    FULL_BOX(&out, "trex", 0, 1, 1, 0, 0, 0);
    end(&out, mvex);
    end(&out, moov);
    init_end = out.size;
    sealed_ends[0] = fragment(&out, 0);
    sealed_ends[1] = fragment(&out, 1);
    // The fragment being written has no media yet
    size_t torn = fragment(&out, 2) - 10;
    FILE *file = fopen(recording.file_path, "w");
    TEST_ASSERT_NOT_NULL(file);
    TEST_ASSERT_EQUAL_size_t(torn, fwrite(out.data, 1, torn, file));
    fclose(file);
}

static void restore_recording(void) {
    FILE *file = fopen(recording.file_path, "w");
    fputs("source video", file);
    fclose(file);
    recording.is_complete = true;
}

static int ask(const char *query, const char *range) {
    http_response_free(&response);
    http_response_init(&response);
    serve_calls = 0;
    served_limit = 0;
    strcpy(request.query_string, query);
    strcpy(request.headers[0].value, range);
    handle_recordings_playback(&request, &response);
    return response.status_code;
}

void test_open_recording_plays_up_to_its_last_whole_fragment(void) {
    char query[64], expected[192];
    recording.is_complete = false;
    write_open_recording();
    int status = ask("open=1", "bytes=0-");
    snprintf(expected, sizeof(expected), "{\"sealed_bytes\":%zu,\"duration_ms\":2000,\"init_bytes\":%zu,"
             "\"from_byte\":%zu}", sealed_ends[1], init_end, init_end);
    TEST_ASSERT_EQUAL_INT(200, status);
    TEST_ASSERT_EQUAL_STRING(expected, response.body);
    TEST_ASSERT_NOT_NULL(strstr(response_header("Cache-Control"), "no-store"));
    TEST_ASSERT_EQUAL_INT(0, serve_calls);

    // Where to begin reading for a time inside the second fragment
    ask("open=1&from=1500", "bytes=0-");
    snprintf(expected, sizeof(expected), "\"from_byte\":%zu}", sealed_ends[0]);
    TEST_ASSERT_NOT_NULL(strstr(response.body, expected));

    // An older, shorter answer stays valid while the file grows
    for (int i = 0; i < 2; i++) {
        snprintf(query, sizeof(query), "pieces=1&sealed=%zu", sealed_ends[i]);
        ask(query, "bytes=0-");
        TEST_ASSERT_EQUAL_INT(1, serve_calls);
        TEST_ASSERT_EQUAL_size_t(sealed_ends[i], served_limit);
    }
    // Only a fragment boundary is accepted
    const char *bad[] = {"sealed=1", "sealed=0", "sealed=-5", "sealed=99999999", "sealed=12x", "", "prepare=1"};
    for (size_t i = 0; i < sizeof(bad) / sizeof(*bad); i++) {
        TEST_ASSERT_EQUAL_INT(409, ask(bad[i], "bytes=0-"));
        TEST_ASSERT_EQUAL_INT(0, serve_calls);
    }
    restore_recording();
}

void test_open_recording_requires_authorization_for_every_request(void) {
    recording.is_complete = false;
    write_open_recording();
    char query[64];
    snprintf(query, sizeof(query), "sealed=%zu", sealed_ends[1]);
    allowed = false;
    TEST_ASSERT_EQUAL_INT(403, ask("open=1", "bytes=0-"));
    TEST_ASSERT_EQUAL_INT(403, ask(query, "bytes=100-"));
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
    restore_recording();
}

void test_recording_closed_while_playing_keeps_serving_media_only(void) {
    // Bytes from 16 on are the same after closing; the header is not
    write_open_recording();
    char query[64];
    snprintf(query, sizeof(query), "sealed=%zu", sealed_ends[1]);
    ask(query, "bytes=16-");
    TEST_ASSERT_EQUAL_INT(1, serve_calls);
    TEST_ASSERT_EQUAL_size_t(sealed_ends[1], served_limit);
    TEST_ASSERT_EQUAL_INT(410, ask(query, "bytes=0-"));
    TEST_ASSERT_EQUAL_INT(410, ask(query, "bytes=15-"));
    TEST_ASSERT_EQUAL_INT(410, ask("sealed=99999999", "bytes=16-"));
    // Asking how much is ready must not send the whole finished file
    TEST_ASSERT_EQUAL_INT(410, ask("open=1", ""));
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
    restore_recording();
}

static void write_file(const void *data, size_t size) {
    FILE *file = fopen(recording.file_path, "w");
    TEST_ASSERT_NOT_NULL(file);
    TEST_ASSERT_EQUAL_size_t(size, fwrite(data, 1, size, file));
    fclose(file);
}

static void expect_retry(const char *query) {
    TEST_ASSERT_EQUAL_INT_MESSAGE(503, ask(query, "bytes=16-"), query);
    TEST_ASSERT_EQUAL_STRING("1", response_header("Retry-After"));
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
}

// Nothing in an open file may be sent before its fragments were read and found
// whole, however plausible the request is.
void test_open_file_without_a_known_boundary_is_never_served(void) {
    char query[64];
    recording.is_complete = false;

    // A normal MP4 is being written: a placeholder length, then media
    unsigned char normal[256] = {0, 0, 0, 16, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm', 0, 0, 0, 0,
                                 0, 0, 0, 0, 'm', 'd', 'a', 't'};
    write_file(normal, sizeof(normal));
    expect_retry("sealed=200");
    TEST_ASSERT_EQUAL_INT(409, ask("open=1", "bytes=0-"));
    TEST_ASSERT_EQUAL_INT(409, ask("", "bytes=0-"));
    TEST_ASSERT_EQUAL_INT(0, serve_calls);

    // A fragmented file holds only its header, then part of a first fragment
    write_open_recording();
    TEST_ASSERT_EQUAL_INT(0, truncate(recording.file_path, (off_t)init_end));
    snprintf(query, sizeof(query), "sealed=%zu", init_end);
    expect_retry(query);
    expect_retry("open=1");
    write_open_recording();
    TEST_ASSERT_EQUAL_INT(0, truncate(recording.file_path, (off_t)sealed_ends[0] - 1));
    snprintf(query, sizeof(query), "sealed=%zu", sealed_ends[0] - 1);
    expect_retry(query);
    expect_retry("open=1");

    // The file can't be read, or only as far as its first fragment
    write_open_recording();
    snprintf(query, sizeof(query), "sealed=%zu", sealed_ends[1]);
    for (int i = 0; i < 2; i++) {
        pread_fault_set(PREAD_EIO, i ? (int64_t)sealed_ends[0] : 0, 0);
        expect_retry(query);
        expect_retry("open=1");
        TEST_ASSERT_EQUAL_INT(2, pread_fault.fired);
    }
    pread_fault_set(PREAD_OK, 0, 0);
    ask(query, "bytes=16-");
    TEST_ASSERT_EQUAL_INT(1, serve_calls);
    restore_recording();
}

// The file can close between the catalog lookup and the read.
void test_file_closing_during_the_request_continues(void) {
    char query[64];
    write_open_recording();
    snprintf(query, sizeof(query), "sealed=%zu", sealed_ends[1]);
    // Closing turns everything before the final index into one media box
    FILE *file = fopen(recording.file_path, "r+");
    unsigned char closed[24] = {0, 0, 0, 16, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm', 0, 0, 0, 0,
                                0, 0, 0, 100, 'm', 'd', 'a', 't'};
    TEST_ASSERT_EQUAL_size_t(1, fwrite(closed, sizeof(closed), 1, file));
    fclose(file);

    recording.is_complete = false;
    expect_retry(query); // The catalog does not say so yet
    recording.is_complete = false;
    lookups = 0;
    closes_at_lookup = 2;
    ask(query, "bytes=16-");
    TEST_ASSERT_EQUAL_INT(1, serve_calls);
    TEST_ASSERT_EQUAL_size_t(sealed_ends[1], served_limit);
    recording.is_complete = false;
    lookups = 0;
    TEST_ASSERT_EQUAL_INT(410, ask(query, "bytes=0-"));
    recording.is_complete = false;
    lookups = 0;
    TEST_ASSERT_EQUAL_INT(410, ask("open=1", "bytes=0-"));
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
    restore_recording();
}

void test_damaged_recording_reports_recovery_without_transcoding(void) {
    strcpy(recording.playback_issue, "invalid_media");
    handle_recordings_playback(&request, &response);
    TEST_ASSERT_EQUAL_INT(422, response.status_code);
    TEST_ASSERT_NOT_NULL(strstr(response.body, "Download the original"));
    TEST_ASSERT_EQUAL_INT(0, serve_calls);
    TEST_ASSERT_EQUAL_INT(0, prepare_calls);
}

void test_inconclusive_probe_still_allows_playback(void) {
    strcpy(recording.playback_issue, "probe_limit");
    request.query_string[0] = '\0';
    handle_recordings_playback(&request, &response);
    TEST_ASSERT_EQUAL_INT(1, serve_calls);
    TEST_ASSERT_EQUAL_INT(0, prepare_calls);
}

int main(void) {
    if (!mkdtemp(directory)) return 1;
    strcpy(g_config.storage_path, directory);
    snprintf(recording.file_path, sizeof(recording.file_path), "%s/original.mp4", directory);
    FILE *file = fopen(recording.file_path, "w");
    if (!file) return 1;
    fputs("source video", file);
    fclose(file);
    /* The fixtures below all represent completed, playable recordings. */
    recording.is_complete = true;
    recording.id = 42;
    UNITY_BEGIN();
    RUN_TEST(test_hevc_preparation_returns_retryable_json_without_serving_media);
    RUN_TEST(test_uncached_media_request_returns_prompt_retry_instead_of_waiting);
    RUN_TEST(test_hevc_media_plays_original_without_probe_or_preparation);
    RUN_TEST(test_h264_preparation_is_ready_without_a_transcode);
    RUN_TEST(test_h264_media_uses_original_with_range_support);
    RUN_TEST(test_failed_transcode_reports_error_instead_of_unplayable_original);
    RUN_TEST(test_preparation_requires_recording_replay_authorization);
    RUN_TEST(test_cached_hevc_media_skips_probe_and_conversion);
    RUN_TEST(test_archive_preparation_returns_retry_without_starting_transcode);
    RUN_TEST(test_archive_media_preparation_failure_and_deletion_are_not_served);
    RUN_TEST(test_source_only_preparation_never_probes_or_transcodes_hevc);
    RUN_TEST(test_damaged_recording_reports_recovery_without_transcoding);
    RUN_TEST(test_inconclusive_probe_still_allows_playback);
    RUN_TEST(test_in_progress_recording_is_rejected_with_conflict);
    RUN_TEST(test_open_recording_plays_up_to_its_last_whole_fragment);
    RUN_TEST(test_open_recording_requires_authorization_for_every_request);
    RUN_TEST(test_recording_closed_while_playing_keeps_serving_media_only);
    RUN_TEST(test_open_file_without_a_known_boundary_is_never_served);
    RUN_TEST(test_file_closing_during_the_request_continues);
    int result = UNITY_END();
    unlink(recording.file_path);
    rmdir(directory);
    return result;
}
