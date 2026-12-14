#include <arpa/inet.h>
#include <poll.h>
#include <stdio.h>
#include <sys/socket.h>

#include "unity.h"
#include "video/onvif_discovery.h"

static const char *reply_addresses[] = {"192.168.11.8", "192.168.10.9"};
static size_t next_reply;
static uint32_t destinations[4];
static size_t destination_count;

void setUp(void) {
    next_reply = 0;
    destination_count = 0;
}

void tearDown(void) {}

ssize_t __wrap_sendto(int fd, const void *buffer, size_t length, int flags,
                      const struct sockaddr *destination, socklen_t address_length) {
    (void)fd;
    (void)buffer;
    (void)flags;
    TEST_ASSERT_EQUAL_UINT(sizeof(struct sockaddr_in), address_length);
    TEST_ASSERT_TRUE(destination_count < sizeof(destinations) / sizeof(destinations[0]));
    const struct sockaddr_in *address = (const struct sockaddr_in *)destination;
    destinations[destination_count++] = ntohl(address->sin_addr.s_addr);
    return (ssize_t)length;
}

int __wrap_poll(struct pollfd *fds, nfds_t count, int timeout) {
    (void)fds;
    (void)count;
    (void)timeout;
    return next_reply < sizeof(reply_addresses) / sizeof(reply_addresses[0]);
}

ssize_t __wrap_recvfrom(int fd, void *buffer, size_t length, int flags,
                        struct sockaddr *source, socklen_t *address_length) {
    (void)fd;
    (void)flags;
    TEST_ASSERT_TRUE(next_reply < sizeof(reply_addresses) / sizeof(reply_addresses[0]));
    TEST_ASSERT_TRUE(*address_length >= sizeof(struct sockaddr_in));
    struct sockaddr_in *address = (struct sockaddr_in *)source;
    const char *ip = reply_addresses[next_reply++];
    address->sin_family = AF_INET;
    TEST_ASSERT_EQUAL_INT(1, inet_pton(AF_INET, ip, &address->sin_addr));
    return snprintf(buffer, length, "<ProbeMatch><Types>NetworkVideoTransmitter</Types>"
                    "<XAddrs>http://%s/onvif/device_service</XAddrs></ProbeMatch>", ip);
}

static void test_multicast_only_returns_devices_in_range(void) {
    const uint32_t camera_ip = 0xC0A80A09u; // 192.168.10.9
    const uint32_t multicast_ip = 0xEFFFFFFAu; // 239.255.255.250
    onvif_device_info_t devices[2];

    TEST_ASSERT_EQUAL_INT(1, discover_onvif_devices_in_range(camera_ip, camera_ip, true, devices, 2));
    TEST_ASSERT_EQUAL_STRING("192.168.10.9", devices[0].ip_address);
    TEST_ASSERT_EQUAL_UINT(2, destination_count);
    TEST_ASSERT_EQUAL_UINT32(camera_ip, destinations[0]);
    TEST_ASSERT_EQUAL_UINT32(multicast_ip, destinations[1]);
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_multicast_only_returns_devices_in_range);
    return UNITY_END();
}
