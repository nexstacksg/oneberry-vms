#!/usr/bin/env bash
set -euo pipefail
cd /workspace

mkdir -p /etc/lightnvr/go2rtc /var/lib/lightnvr/data/{recordings/mp4,recordings/hls,models} web/dist
if [[ ! -f /etc/lightnvr/lightnvr.ini ]]; then
    sed -e 's|/tmp/lightnvr-test/go2rtc|/etc/lightnvr/go2rtc|g' \
        -e 's|/tmp/lightnvr-test|/var/lib/lightnvr/data|g' \
        -e 's|^binary_path = .*|binary_path = /usr/local/bin/go2rtc|' \
        -e 's|^root = .*|root = /workspace/web/dist|' \
        config/lightnvr-test.ini > /etc/lightnvr/lightnvr.ini.tmp
    mv /etc/lightnvr/lightnvr.ini.tmp /etc/lightnvr/lightnvr.ini
fi

npm ci --ignore-scripts
npm --prefix web ci --ignore-scripts
npm --prefix web run generate:version
