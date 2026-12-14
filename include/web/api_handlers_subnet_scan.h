#ifndef API_HANDLERS_SUBNET_SCAN_H
#define API_HANDLERS_SUBNET_SCAN_H

#include "web/request_response.h"

/**
 * Subnet Scan: find ONVIF and RTSP cameras in a start/end IPv4 range and try
 * common credentials on each (admin only). One scan runs at a time.
 *
 * POST   /api/discovery/subnet-scan               start a scan
 * GET    /api/discovery/subnet-scan               progress and results
 * DELETE /api/discovery/subnet-scan               cancel the running scan
 * POST   /api/discovery/subnet-scan/authenticate  retry one device with its own credentials
 */
void handle_post_subnet_scan(const http_request_t *req, http_response_t *res);
void handle_get_subnet_scan(const http_request_t *req, http_response_t *res);
void handle_delete_subnet_scan(const http_request_t *req, http_response_t *res);
void handle_post_subnet_scan_authenticate(const http_request_t *req, http_response_t *res);

/**
 * GET /api/discovery/networks
 * The server's IPv4 networks that can carry cameras, with the CIDR the Add
 * Camera dialog's Auto mode scans on each. Admin only.
 */
void handle_get_discovery_networks(const http_request_t *req, http_response_t *res);

/**
 * POST /api/discovery/probe-host  {host, username, password, rtspPort?, onvifPort?}
 * Find and log in to the camera at one address (ONVIF first, then RTSP) and
 * return it in the same form as a subnet scan result. Admin only.
 */
void handle_post_discovery_probe_host(const http_request_t *req, http_response_t *res);

#endif /* API_HANDLERS_SUBNET_SCAN_H */
