#define _POSIX_C_SOURCE 200809L

#include <string.h>

#include "unity.h"
#include "core/url_utils.h"

void setUp(void) {}
void tearDown(void) {}

void test_url_apply_credentials_injects_credentials(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_apply_credentials("rtsp://camera/live", "alice", "secret", url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("rtsp://alice:secret@camera/live", url);
}

void test_url_apply_credentials_replaces_existing_credentials(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_apply_credentials("rtsp://old:creds@camera/live", "new@user", "p:ss", url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("rtsp://new%40user:p%3ass@camera/live", url);
}

void test_url_apply_credentials_encodes_reserved_password_chars(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_apply_credentials("rtsp://camera/live", "user", "U$er@1234", url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("rtsp://user:U%24er%401234@camera/live", url);
}

void test_url_apply_credentials_preserves_fragment_suffix(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_apply_credentials("rtsp://camera/live#transport=tcp#timeout=30", "alice", "secret", url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("rtsp://alice:secret@camera/live#transport=tcp#timeout=30", url);
}

void test_url_strip_credentials_preserves_suffix(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_strip_credentials("rtsp://alice:secret@camera/live#transport=tcp#timeout=30", url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("rtsp://camera/live#transport=tcp#timeout=30", url);
}

void test_url_credentials_round_trip_keeps_single_encoding(void) {
    // Re-applying extracted credentials must not double-encode them
    // ("%21" must not become "%2521")
    const char *url = "rtsp://root:secret%21@10.0.0.5:554/axis-media/media.amp";
    char username[64], password[64], out[256];
    TEST_ASSERT_EQUAL_INT(0, url_extract_credentials(url, username, sizeof(username), password, sizeof(password)));
    TEST_ASSERT_EQUAL_STRING("secret!", password);
    TEST_ASSERT_EQUAL_INT(0, url_apply_credentials(url, username, password, out, sizeof(out)));
    TEST_ASSERT_NULL(strstr(out, "%25"));
    TEST_ASSERT_EQUAL_STRING(url, out);
}

void test_url_extract_credentials_decodes_values(void) {
    char username[64];
    char password[64];
    TEST_ASSERT_EQUAL_INT(0, url_extract_credentials("rtsp://alice%40cam:p%3Ass@camera/live", username, sizeof(username), password, sizeof(password)));
    TEST_ASSERT_EQUAL_STRING("alice@cam", username);
    TEST_ASSERT_EQUAL_STRING("p:ss", password);
}

void test_url_build_onvif_device_service_url_overrides_port_and_strips_credentials(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_build_onvif_device_service_url("rtsp://alice:secret@camera:554/live", 8899, url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("http://camera:8899/onvif/device_service", url);
}

void test_url_build_onvif_device_service_url_preserves_https_scheme(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_build_onvif_device_service_url("https://alice:secret@camera/onvif/device_service", 7443, url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("https://camera:7443/onvif/device_service", url);
}

/* ---- url_build_onvif_service_url ---- */

void test_url_build_onvif_service_url_rtsp_to_http_with_device_service(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_build_onvif_service_url("rtsp://alice:secret@camera:554/live", 8080, "/onvif/device_service", url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("http://camera:8080/onvif/device_service", url);
}

void test_url_build_onvif_service_url_rtsps_maps_to_https(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_build_onvif_service_url("rtsps://camera:322/live", 0, "/onvif/ptz_service", url, sizeof(url)));
    /* rtsps + port 322 -> https + port 443 */
    TEST_ASSERT_EQUAL_STRING("https://camera:443/onvif/ptz_service", url);
}

void test_url_build_onvif_service_url_rtsp_port_554_maps_to_80(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_build_onvif_service_url("rtsp://camera:554/live", 0, "/onvif/device_service", url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("http://camera:80/onvif/device_service", url);
}

void test_url_build_onvif_service_url_explicit_onvif_port_overrides_mapping(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_build_onvif_service_url("rtsp://user:pass@camera:554/stream", 8899, "/onvif/ptz_service", url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("http://camera:8899/onvif/ptz_service", url);
}

void test_url_build_onvif_service_url_strips_credentials(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_build_onvif_service_url("rtsp://admin:secret@192.168.1.1:8554/ch0", 80, "/onvif/device_service", url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("http://192.168.1.1:80/onvif/device_service", url);
}

void test_url_build_onvif_service_url_null_path_returns_base_url(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_build_onvif_service_url("rtsp://user:pass@camera:8080/stream", 8080, NULL, url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("http://camera:8080", url);
}

void test_url_build_onvif_service_url_https_source_preserved(void) {
    char url[256];
    TEST_ASSERT_EQUAL_INT(0, url_build_onvif_service_url("https://camera:443/onvif/device_service", 0, "/onvif/ptz_service", url, sizeof(url)));
    TEST_ASSERT_EQUAL_STRING("https://camera:443/onvif/ptz_service", url);
}

static const char *source_key(const char *url) {
    static char key[256];
    return url_camera_source_key(url, key, sizeof(key)) == 0 ? key : NULL;
}

void test_url_camera_source_key_ignores_credentials_scheme_and_options(void) {
    TEST_ASSERT_EQUAL_STRING("192.0.2.19:554/streaming/channels/101?transportmode=unicast&profile=profile_1",
        source_key("rtsp://admin:p%40ss@192.0.2.19:554/Streaming/Channels/101?transportmode=unicast&profile=Profile_1#transport=tcp#timeout=30"));
    // no credentials, no port, other case: the same stream
    TEST_ASSERT_EQUAL_STRING("192.0.2.19:554/streaming/channels/101?transportmode=unicast&profile=profile_1",
        source_key("RTSP://192.0.2.19/streaming/channels/101?transportmode=unicast&profile=Profile_1"));
    // '@' in the password
    TEST_ASSERT_EQUAL_STRING("camera:554/live", source_key("rtsp://user:p@ss@camera/live/"));
    TEST_ASSERT_EQUAL_STRING("camera:322/live", source_key("rtsps://camera/live"));
    TEST_ASSERT_EQUAL_STRING("[fe80::1]:8554/live", source_key("rtsp://u:p@[fe80::1]:8554/live"));
    TEST_ASSERT_EQUAL_STRING("[fe80::1]:554", source_key("rtsp://[fe80::1]"));
}

void test_url_camera_source_key_keeps_what_tells_streams_apart(void) {
    char a[256], b[256];
    // another channel of the same recorder
    TEST_ASSERT_EQUAL_INT(0, url_camera_source_key("rtsp://nvr/Streaming/Channels/101", a, sizeof(a)));
    TEST_ASSERT_EQUAL_INT(0, url_camera_source_key("rtsp://nvr/Streaming/Channels/201", b, sizeof(b)));
    TEST_ASSERT_TRUE(strcmp(a, b) != 0);
    // main and sub stream chosen in the query
    TEST_ASSERT_EQUAL_INT(0, url_camera_source_key("rtsp://cam/cam/realmonitor?channel=1&subtype=0", a, sizeof(a)));
    TEST_ASSERT_EQUAL_INT(0, url_camera_source_key("rtsp://cam/cam/realmonitor?channel=1&subtype=1", b, sizeof(b)));
    TEST_ASSERT_TRUE(strcmp(a, b) != 0);
    // another port of a relay
    TEST_ASSERT_EQUAL_INT(0, url_camera_source_key("rtsp://192.0.2.38:8576/cam", a, sizeof(a)));
    TEST_ASSERT_EQUAL_INT(0, url_camera_source_key("rtsp://192.0.2.38:8594/cam", b, sizeof(b)));
    TEST_ASSERT_TRUE(strcmp(a, b) != 0);
}

void test_url_camera_source_key_rejects_what_is_not_a_camera_address(void) {
    char key[16];
    TEST_ASSERT_NULL(source_key(""));
    TEST_ASSERT_NULL(source_key(NULL));
    TEST_ASSERT_NULL(source_key("/dev/video0"));
    TEST_ASSERT_NULL(source_key("ffmpeg:rtsp://camera/live#video=h264"));
    TEST_ASSERT_NULL(source_key("rtsp://user:pass@/live"));
    TEST_ASSERT_NULL(source_key("rtsp://camera:port/live"));
    // does not fit
    TEST_ASSERT_EQUAL_INT(-1, url_camera_source_key("rtsp://camera/a/long/path/to/the/stream", key, sizeof(key)));
}

void test_simple_url_escape(void) {
    char url[256];
    simple_url_escape("^.*$ /cgi-bin/httpreq.pl", url, 256);
    TEST_ASSERT_EQUAL_STRING("%5E.%2A%24%20%2Fcgi-bin%2Fhttpreq.pl", url);
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_url_apply_credentials_injects_credentials);
    RUN_TEST(test_url_apply_credentials_replaces_existing_credentials);
    RUN_TEST(test_url_apply_credentials_encodes_reserved_password_chars);
    RUN_TEST(test_url_apply_credentials_preserves_fragment_suffix);
    RUN_TEST(test_url_strip_credentials_preserves_suffix);
    RUN_TEST(test_url_extract_credentials_decodes_values);
    RUN_TEST(test_url_credentials_round_trip_keeps_single_encoding);
    RUN_TEST(test_url_build_onvif_device_service_url_overrides_port_and_strips_credentials);
    RUN_TEST(test_url_build_onvif_device_service_url_preserves_https_scheme);
    RUN_TEST(test_url_build_onvif_service_url_rtsp_to_http_with_device_service);
    RUN_TEST(test_url_build_onvif_service_url_rtsps_maps_to_https);
    RUN_TEST(test_url_build_onvif_service_url_rtsp_port_554_maps_to_80);
    RUN_TEST(test_url_build_onvif_service_url_explicit_onvif_port_overrides_mapping);
    RUN_TEST(test_url_build_onvif_service_url_strips_credentials);
    RUN_TEST(test_url_build_onvif_service_url_null_path_returns_base_url);
    RUN_TEST(test_url_build_onvif_service_url_https_source_preserved);
    RUN_TEST(test_url_camera_source_key_ignores_credentials_scheme_and_options);
    RUN_TEST(test_url_camera_source_key_keeps_what_tells_streams_apart);
    RUN_TEST(test_url_camera_source_key_rejects_what_is_not_a_camera_address);
    RUN_TEST(test_simple_url_escape);
    return UNITY_END();
}
