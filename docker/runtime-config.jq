def ipv4:
  split(".") | length == 4 and all(.[]; test("\\A(0|[1-9][0-9]{0,2})\\z") and tonumber <= 255);

def ipv6_identity:
  split("::") | map(if . == "" then [] else split(":") end) as $parts
  | ($parts | add) as $groups
  | if ($groups | all(.[]; test("\\A[0-9a-f]{1,4}\\z")))
      and (($parts | length) == 1 and ($groups | length) == 8
        or ($parts | length) == 2 and ($groups | length) < 8)
    then
      (if ($parts | length) == 2
        then $parts[0] + [range(8 - ($groups | length)) | "0"] + $parts[1]
        else $groups end)
      | map(sub("\\A0{1,3}(?=[0-9a-f])"; "")) | join(":")
    else null
    end;

def host_identity:
  if startswith("[") then .[1:-1] | ipv6_identity
  elif (rtrimstr(".") | split(".") | last | test("\\A(?:[0-9]+|0x[0-9a-f]*)\\z")) then select(ipv4)
  else select(length <= 253 and (rtrimstr(".") | split(".") | all(.[];
    test("\\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\z"))))
  end;

def exact_origin($name):
  def invalid: error($name + " must be an HTTPS origin or an HTTP loopback origin");
  if type != "string" then invalid else ascii_downcase end
  | capture("\\A(?<scheme>https?)://(?<host>[a-z0-9.-]+|\\[[0-9a-f:]+\\])(?::(?<port>[0-9]{1,5}))?/?\\z") // invalid
  | ((.port | tonumber?) // null) as $port
  | ((.host | host_identity) // invalid) as $host
  | if ($port == null or ($port > 0 and $port <= 65535))
      and (.scheme == "https" or ($host == "localhost" or $host == "127.0.0.1" or $host == "0:0:0:0:0:0:0:1"))
    then
      (if $port == null or (.scheme == "https" and $port == 443) or (.scheme == "http" and $port == 80)
        then "" else ":\($port)" end) as $suffix
      | (.scheme + "://" + .host + $suffix) as $origin
      | {
          url: $origin,
          identity: [.scheme, $host, $suffix],
          cspSource: (if .host == "127.0.0.1" or (.host | (startswith("[") or ipv4) | not)
                      then $origin else "" end)
        }
    else invalid
    end;

(($ENV.KUCHITORU_APP_ORIGIN // $ENV.KUCHITORU_BUILD_APP_ORIGIN) | exact_origin("KUCHITORU_APP_ORIGIN")) as $app
| (($ENV.KUCHITORU_SUPABASE_URL // $ENV.KUCHITORU_BUILD_SUPABASE_URL) | exact_origin("KUCHITORU_SUPABASE_URL")) as $supabase
| if $supabase.cspSource == "" and $supabase.identity != $app.identity
  then error("KUCHITORU_SUPABASE_URL uses an IP address that cannot match the cross-origin Content-Security-Policy. Use a DNS hostname or a same-origin reverse proxy.")
  else {
    appSource: $app.cspSource,
    supabaseSource: $supabase.cspSource,
    runtimeConfig: ({
      appOrigin: $app.url,
      supabaseUrl: $supabase.url,
      supabasePublishableKey: $ENV.KUCHITORU_SUPABASE_PUBLISHABLE_KEY,
      turnstileSiteKey: $ENV.KUCHITORU_TURNSTILE_SITE_KEY
    } | with_entries(select(.value != null)))
  } end
