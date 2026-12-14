/* Exercise the scan worker with simulated open web ports and camera replies. */
#include "../../src/web/api_handlers_subnet_scan.c"
#include "unity.h"

static int responding_port;
static int probes;
static int rtsp_calls;

void setUp(void) {
    responding_port = 0;
    probes = rtsp_calls = 0;
    g_scan.next_device = 0;
    g_scan.device_count = 1;
    g_scan.devices[0] = (subnet_device_t){ .ip = "192.168.1.10", .rtsp_port = 554 };
}

void tearDown(void) {}

int __wrap_connect(int fd, const struct sockaddr *address, socklen_t length) {
    (void)fd;
    (void)address;
    (void)length;
    return 0;
}

bool __wrap_onvif_probe_device_service(const char *url) {
    const char *expected = probes == 0 ? "http://192.168.1.10:80/onvif/device_service"
                                       : "https://192.168.1.10:443/onvif/device_service";
    TEST_ASSERT_EQUAL_STRING(expected, url);
    probes++;
    return onvif_port_from_url(url) == responding_port;
}

int __wrap_get_scan_device_profiles(const char *url, const char *ip, const char *username,
                                    const char *password, onvif_profile_t *profiles, int max_profiles) {
    (void)username;
    (void)password;
    TEST_ASSERT_TRUE(max_profiles > 0);
    TEST_ASSERT_TRUE(lan_endpoint_matches(url, ip, false));
    TEST_ASSERT_EQUAL_INT(responding_port, onvif_port_from_url(url));
    profiles[0] = (onvif_profile_t){ .stream_uri = "rtsp://192.168.1.10/live" };
    return 1;
}

rtsp_probe_result_t __wrap_discovery_find_rtsp_stream(const char *ip, int port,
        const char *username, const char *password, const char *manufacturer,
        const char *model, const volatile bool *cancel, rtsp_found_stream_t *out) {
    (void)ip;
    (void)port;
    (void)username;
    (void)password;
    (void)manufacturer;
    (void)model;
    (void)cancel;
    rtsp_calls++;
    *out = (rtsp_found_stream_t){ .main_url = "rtsp://192.168.1.10/video" };
    return RTSP_PROBE_FOUND;
}

static void test_http_first(void) {
    responding_port = 80;
    auth_worker(NULL);
    TEST_ASSERT_EQUAL_INT(1, probes);
    TEST_ASSERT_TRUE(g_scan.devices[0].onvif_login_ok);
    TEST_ASSERT_EQUAL_INT(80, g_scan.devices[0].onvif_port);
    TEST_ASSERT_EQUAL_INT(0, rtsp_calls);
}

static void test_https_second(void) {
    responding_port = 443;
    auth_worker(NULL);
    TEST_ASSERT_EQUAL_INT(2, probes);
    TEST_ASSERT_TRUE(g_scan.devices[0].onvif_login_ok);
    TEST_ASSERT_EQUAL_INT(443, g_scan.devices[0].onvif_port);
    TEST_ASSERT_EQUAL_INT(0, rtsp_calls);
}

static void test_rtsp_only(void) {
    auth_worker(NULL);
    TEST_ASSERT_EQUAL_INT(2, probes);
    TEST_ASSERT_EQUAL_INT(1, rtsp_calls);
    TEST_ASSERT_FALSE(g_scan.devices[0].onvif);
    TEST_ASSERT_EQUAL_INT(AUTH_OK, g_scan.devices[0].auth);
}

static void test_discovery_reply_skips_web_probes(void) {
    responding_port = 8899;
    g_scan.devices[0].onvif = true;
    strcpy(g_scan.devices[0].onvif_url, "http://192.168.1.10:8899/onvif/device_service");
    auth_worker(NULL);
    TEST_ASSERT_EQUAL_INT(0, probes);
    TEST_ASSERT_TRUE(g_scan.devices[0].onvif_login_ok);
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_http_first);
    RUN_TEST(test_https_second);
    RUN_TEST(test_rtsp_only);
    RUN_TEST(test_discovery_reply_skips_web_probes);
    return UNITY_END();
}
