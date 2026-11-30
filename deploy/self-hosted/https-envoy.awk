# Keep the pinned upstream listener intact. Add the same routes on the
# gateway loopback socket reached only by the TLS proxy in its namespace.
NR == FNR { print; next }
FNR == 1 { if ($0 != "resources:") invalid = 1; next }
/^  - / { resources++ }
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
    if (invalid || resources != 1 || names != 1 || addresses != 1 || ports != 1 || managers != 1) exit 1
}
