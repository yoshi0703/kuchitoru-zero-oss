# Use only fixed access log fields on both listeners.
/^ +inline_string:.*DOWNSTREAM_REMOTE_ADDRESS_WITHOUT_PORT.*REQ\(REFERER\)/ {
    log_formats++
    listener = NR == FNR ? "regular" : "trusted"
    $0 = "                        inline_string: \"envoy listener=" listener " status=%RESPONSE_CODE% duration_ms=%DURATION%\\n\""
}
NR == FNR {
    if (FNR == 1 && $0 != "resources:") invalid = 1
    if ($0 ~ /^  - /) resources++
    print
    next
}

# Add the same routes on the gateway loopback socket for the TLS proxy.
ingress != "https" || FNR == 1 { next }
/^    name: supabase$/ {
    names++
    $0 = "    name: community_trusted_https"
}
/^        address: 0[.]0[.]0[.]0$/ {
    addresses++
    $0 = "        address: 127.0.0.1"
}
/^        port_value: 8000$/ {
    ports++
    $0 = "        port_value: 8001"
}
{ print }
/^              use_remote_address: true$/ {
    managers++
    print "              scheme_header_transformation:"
    print "                scheme_to_overwrite: https"
}
END {
    if (invalid || resources != 1 || log_formats != 2) exit 1
    if (ingress == "https" && (names != 1 || addresses != 1 || ports != 1 || managers != 1)) exit 1
}
