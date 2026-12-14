/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2025-2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <netdb.h>
#include <ifaddrs.h>
#include <errno.h>
#include <net/if.h>
#include <stdbool.h>

#include "video/onvif_discovery_network.h"
#include "core/logger.h"
#include "utils/strings.h"

// Define constants if not already defined
#ifndef NI_MAXHOST
#define NI_MAXHOST 1025
#endif

#ifndef NI_NUMERICHOST
#define NI_NUMERICHOST 0x01
#endif

// Define interface flags if not already defined
#ifndef IFF_LOOPBACK
#define IFF_LOOPBACK 0x8
#endif

#ifndef IFF_UP
#define IFF_UP 0x1
#endif

// Maximum number of networks to detect
#define MAX_DETECTED_NETWORKS 10

// Parse network string (e.g., "192.168.1.0/24") into base address and subnet mask
int parse_network(const char *network, uint32_t *base_addr, uint32_t *subnet_mask) {
    char network_copy[64];
    char *slash;
    int prefix_len;
    struct in_addr addr;
    
    if (!network || !base_addr || !subnet_mask) {
        return -1;
    }
    
    // Make a copy of the network string
    safe_strcpy(network_copy, network, sizeof(network_copy), 0);
    
    // Find the slash
    slash = strchr(network_copy, '/');
    if (!slash) {
        log_error("Invalid network format: %s (expected format: x.x.x.x/y)", network);
        return -1;
    }
    
    // Split the string
    *slash = '\0';
    prefix_len = (int)strtol(slash + 1, NULL, 10);
    
    // Validate prefix length
    if (prefix_len < 0 || prefix_len > 32) {
        log_error("Invalid prefix length: %d (must be between 0 and 32)", prefix_len);
        return -1;
    }
    
    // Convert IP address
    if (inet_aton(network_copy, &addr) == 0) {
        log_error("Invalid IP address: %s", network_copy);
        return -1;
    }
    
    // Calculate subnet mask
    *base_addr = ntohl(addr.s_addr);
    *subnet_mask = prefix_len == 0 ? 0 : ~((1 << (32 - prefix_len)) - 1);
    
    return 0;
}

/* Name of a container/VM bridge that never carries the camera LAN */
static bool is_virtual_interface_name(const char *name) {
    return name && (strstr(name, "docker") || strstr(name, "veth") ||
                    strstr(name, "br-") || strstr(name, "lxc") ||
                    strstr(name, "virbr") || strstr(name, "cni") ||
                    strstr(name, "flannel") || strstr(name, "podman"));
}

int detect_local_interfaces(local_network_t *out, int max_networks) {
    struct ifaddrs *ifaddr, *ifa;

    if (!out || max_networks <= 0) {
        return -1;
    }
    if (getifaddrs(&ifaddr) == -1) {
        log_error("Failed to get interface addresses: %s", strerror(errno));
        return -1;
    }

    bool in_docker = access("/.dockerenv", F_OK) == 0;
    int count = 0;
    for (ifa = ifaddr; ifa != NULL && count < max_networks; ifa = ifa->ifa_next) {
        if (ifa->ifa_addr == NULL || ifa->ifa_addr->sa_family != AF_INET || !ifa->ifa_netmask) {
            continue;
        }
        if ((ifa->ifa_flags & IFF_LOOPBACK) || !(ifa->ifa_flags & IFF_UP)) {
            continue;
        }
        if (is_virtual_interface_name(ifa->ifa_name)) {
            log_debug("Skipping Docker/virtual interface: %s", ifa->ifa_name);
            continue;
        }

        uint32_t ip = ntohl(((struct sockaddr_in *)ifa->ifa_addr)->sin_addr.s_addr);
        uint32_t mask = ntohl(((struct sockaddr_in *)ifa->ifa_netmask)->sin_addr.s_addr);
        int prefix_len = 0;
        for (uint32_t m = mask; m & 0x80000000u; m <<= 1) {
            prefix_len++;
        }

        // Inside a Docker container the interface is just "eth0" on
        // Docker's own bridge, so the name checks above miss it. Scanning
        // it only finds the container and the Docker host, which answer
        // RTSP on go2rtc's 8554 and look like cameras. Docker allocates
        // bridges from 172.17.0.0-172.31.255.255; camera LANs need an
        // explicit discovery network in that case.
        if (in_docker && ip >= 0xAC110000u && ip <= 0xAC1FFFFFu) {
            log_debug("Skipping Docker bridge network on %s", ifa->ifa_name);
            continue;
        }

        local_network_t *entry = &out[count];
        memset(entry, 0, sizeof(*entry));
        safe_strcpy(entry->interface_name, ifa->ifa_name ? ifa->ifa_name : "", sizeof(entry->interface_name), 0);
        struct in_addr addr = { .s_addr = htonl(ip) };
        inet_ntop(AF_INET, &addr, entry->address, sizeof(entry->address));
        struct in_addr net = { .s_addr = htonl(ip & mask) };
        char net_text[INET_ADDRSTRLEN];
        inet_ntop(AF_INET, &net, net_text, sizeof(net_text));
        snprintf(entry->network, sizeof(entry->network), "%s/%d", net_text, prefix_len);
        entry->prefix_len = prefix_len;
        entry->ip = ip;
        count++;
    }

    freeifaddrs(ifaddr);
    return count;
}

// Detect local networks (CIDR strings), skipping loopback, down, Docker and
// other virtual interfaces
int detect_local_networks(char networks[][64], int max_networks) {
    local_network_t found[16];
    int limit = max_networks < 16 ? max_networks : 16;
    int count = detect_local_interfaces(found, limit);
    if (count < 0) {
        return -1;
    }
    for (int i = 0; i < count; i++) {
        snprintf(networks[i], 64, "%s", found[i].network);
        log_info("Detected network: %s (interface: %s)", found[i].network, found[i].interface_name);
    }
    if (count == 0) {
        log_warn("No suitable network interfaces found");
    }
    return count;
}
