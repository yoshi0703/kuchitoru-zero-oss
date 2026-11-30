import type { Context } from "hono";

export function appRedirect(
  origin: string,
  returnPath: string,
  status: string,
  parameters: Readonly<Record<string, string>> = {},
): Response {
  const url = new URL(returnPath, origin);
  url.searchParams.set("connection", status);
  for (const [key, value] of Object.entries(parameters)) {
    url.searchParams.set(key, value);
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: url.toString(),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export function appFragmentRedirect(
  origin: string,
  returnPath: string,
  parameters: Readonly<Record<string, string>>,
): Response {
  const url = new URL(returnPath, origin);
  url.hash = new URLSearchParams(parameters).toString();
  return new Response(null, {
    status: 303,
    headers: {
      Location: url.toString(),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

type OauthFailureReason = "generic" | "expired";
type OauthFailureLocale = "ja" | "en";

const OAUTH_FAILURE_COPY: Record<
  OauthFailureLocale,
  Record<"title" | "heading" | OauthFailureReason | "guidance", string>
> = {
  ja: {
    title: "接続エラー",
    heading: "接続を完了できませんでした",
    generic: "外部サービスとの接続を完了できませんでした。",
    expired: "接続の有効時間が切れています。",
    guidance: "クチトルZeroへ戻り、もう一度お試しください。",
  },
  en: {
    title: "Connection error",
    heading: "We couldn't complete the connection",
    generic: "We couldn't complete the connection to the external service.",
    expired: "This connection attempt has expired.",
    guidance: "Return to Kuchitoru Zero and try again.",
  },
};

function oauthFailureLocale(
  acceptLanguage: string | undefined,
): OauthFailureLocale {
  if (!acceptLanguage) return "ja";
  let selected:
    | { locale: OauthFailureLocale; quality: number; order: number }
    | undefined;
  for (const [order, preference] of acceptLanguage.split(",").entries()) {
    const parts = preference.trim().split(";");
    const language = parts.shift()?.trim().toLowerCase();
    if (!language || !/^[a-z]{1,8}(?:-[a-z0-9]{1,8})*$/.test(language)) {
      continue;
    }
    const locale = language.split("-")[0];
    if (locale !== "ja" && locale !== "en") continue;
    let quality = 1;
    for (const parameter of parts) {
      const match = /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/i.exec(
        parameter.trim(),
      );
      if (!match) {
        quality = -1;
        break;
      }
      quality = Number(match[1]);
    }
    if (quality <= 0) continue;
    if (
      !selected || quality > selected.quality ||
      (quality === selected.quality && order < selected.order)
    ) {
      selected = { locale, quality, order };
    }
  }
  return selected?.locale ?? "ja";
}

export function oauthFailure(
  c: Context,
  reason: OauthFailureReason = "generic",
): Response {
  const locale = oauthFailureLocale(c.req.header("Accept-Language"));
  const copy = OAUTH_FAILURE_COPY[locale];
  return new Response(
    `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${copy.title}</title><body><main><h1>${copy.heading}</h1><p>${
      copy[reason]
    }</p><p>${copy.guidance}</p></main></body></html>`,
    {
      status: 400,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Language": locale,
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}
