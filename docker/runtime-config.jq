def ipv4:
  split(".") | length == 4 and all(.[]; test("\\A(0|[1-9][0-9]{0,2})\\z") and tonumber <= 255);

def ipv6:
  split("::") as $parts
  | [$parts[] | select(length > 0) | split(":")[]] as $groups
  | ($groups | all(.[]; test("\\A[0-9a-f]{1,4}\\z")))
    and (($parts | length) == 1 and ($groups | length) == 8
      or ($parts | length) == 2 and ($groups | length) < 8);

def valid_host:
  if startswith("[") then .[1:-1] | ipv6
  elif (rtrimstr(".") | split(".") | last | test("\\A(?:[0-9]+|0x[0-9a-f]*)\\z")) then ipv4
  else length <= 253 and (rtrimstr(".") | split(".") | all(.[];
    test("\\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\z")))
  end;

def exact_origin($name):
  def invalid: error($name + " must be an HTTPS origin or an HTTP loopback origin");
  if type != "string" then invalid else ascii_downcase end
  | capture("\\A(?<scheme>https?)://(?<host>[a-z0-9.-]+|\\[[0-9a-f:]+\\])(?::(?<port>[0-9]{1,5}))?/?\\z") // invalid
  | ((.port | tonumber?) // null) as $port
  | if (.host | valid_host)
      and ($port == null or ($port > 0 and $port <= 65535))
      and (.scheme == "https" or (.host == "localhost" or .host == "127.0.0.1" or .host == "[::1]"))
    then
      .scheme + "://" + .host +
      (if $port == null or (.scheme == "https" and $port == 443) or (.scheme == "http" and $port == 80)
        then "" else ":\($port)" end)
    else invalid
    end;

{
  appOrigin: (($ENV.KUCHITORU_APP_ORIGIN // $ENV.KUCHITORU_BUILD_APP_ORIGIN) | exact_origin("KUCHITORU_APP_ORIGIN")),
  supabaseUrl: (($ENV.KUCHITORU_SUPABASE_URL // $ENV.KUCHITORU_BUILD_SUPABASE_URL) | exact_origin("KUCHITORU_SUPABASE_URL")),
  supabasePublishableKey: $ENV.KUCHITORU_SUPABASE_PUBLISHABLE_KEY,
  turnstileSiteKey: $ENV.KUCHITORU_TURNSTILE_SITE_KEY
} | with_entries(select(.value != null))
