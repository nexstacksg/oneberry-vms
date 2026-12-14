/**
 * @file test_local_networks.c
 * @brief Layer 2 tests for detect_local_interfaces(), which lists the networks
 *        the Add Camera dialog's Auto mode can scan.
 *
 * The result depends on the machine running the test, so these check the
 * rules every entry must follow rather than specific addresses.
 */

#include <arpa/inet.h>
#include <stdio.h>
#include <string.h>

#include "unity.h"
#include "video/onvif_discovery_network.h"

void setUp(void) {}
void tearDown(void) {}

void test_rejects_bad_arguments(void) {
    local_network_t one;
    TEST_ASSERT_EQUAL_INT(-1, detect_local_interfaces(NULL, 4));
    TEST_ASSERT_EQUAL_INT(-1, detect_local_interfaces(&one, 0));
}

void test_entries_are_consistent_and_skip_loopback_and_bridges(void) {
    local_network_t networks[16];
    int count = detect_local_interfaces(networks, 16);
    TEST_ASSERT_TRUE(count >= 0);

    for (int i = 0; i < count; i++) {
        const local_network_t *n = &networks[i];
        struct in_addr parsed;
        TEST_ASSERT_EQUAL_INT(1, inet_pton(AF_INET, n->address, &parsed));
        TEST_ASSERT_EQUAL_UINT32(ntohl(parsed.s_addr), n->ip);
        TEST_ASSERT_TRUE(n->prefix_len >= 0 && n->prefix_len <= 32);
        TEST_ASSERT_NOT_EQUAL(127, (int)(n->ip >> 24));
        TEST_ASSERT_NULL(strstr(n->interface_name, "docker"));
        TEST_ASSERT_NULL(strstr(n->interface_name, "veth"));

        // network is "<ip & mask>/<prefix>"
        uint32_t mask = n->prefix_len == 0 ? 0 : 0xFFFFFFFFu << (32 - n->prefix_len);
        struct in_addr net = { .s_addr = htonl(n->ip & mask) };
        char expected[40], net_text[INET_ADDRSTRLEN];
        inet_ntop(AF_INET, &net, net_text, sizeof(net_text));
        snprintf(expected, sizeof(expected), "%s/%d", net_text, n->prefix_len);
        TEST_ASSERT_EQUAL_STRING(expected, n->network);
    }
}

void test_detect_local_networks_matches_interfaces(void) {
    local_network_t networks[10];
    char cidrs[10][64];
    int count = detect_local_interfaces(networks, 10);
    TEST_ASSERT_EQUAL_INT(count, detect_local_networks(cidrs, 10));
    for (int i = 0; i < count; i++) {
        TEST_ASSERT_EQUAL_STRING(networks[i].network, cidrs[i]);
    }
}

void test_respects_the_array_size(void) {
    local_network_t networks[1];
    int count = detect_local_interfaces(networks, 1);
    TEST_ASSERT_TRUE(count == 0 || count == 1);
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_rejects_bad_arguments);
    RUN_TEST(test_entries_are_consistent_and_skip_loopback_and_bridges);
    RUN_TEST(test_detect_local_networks_matches_interfaces);
    RUN_TEST(test_respects_the_array_size);
    return UNITY_END();
}
