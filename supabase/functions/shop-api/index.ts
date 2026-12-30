import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const MAX_BODY_BYTES = 32_000;

// Rate limit settings
const GENERAL_WINDOW_SEC = 60;
const GENERAL_MAX_HITS = 60;

const PIN_FAIL_WINDOW_SEC = 15 * 60; // 15 minutes
const PIN_FAIL_MAX_PER_IP = 5;
const PIN_FAIL_MAX_GLOBAL = 20;

const ALLOWED_ORIGINS = new Set<string>([
  "https://rainb0wcanary.github.io",
]);

function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function corsHeaders(origin: string | null): Record<string, string> {
  const allowOrigin =
    origin && isAllowedOrigin(origin)
      ? origin
      : "https://rainb0wcanary.github.io";
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, apikey, authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  };
}

function jsonResponse(
  body: unknown,
  status: number,
  origin: string | null,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(origin),
      ...extraHeaders,
    },
  });
}

async function hashClientIp(req: Request): Promise<string> {
  const forwarded = req.headers.get("x-forwarded-for") ?? "";
  const rawIp =
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("true-client-ip") ??
    forwarded.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    "unknown";
  const data = new TextEncoder().encode(`shop_list:${rawIp}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

interface RateLimitRow {
  allowed: boolean;
  hits: number;
  retry_after_sec: number;
}

async function callRpc<T>(
  fnName: string,
  payload: Record<string, unknown>,
): Promise<
  | { ok: true; data: T }
  | { ok: false; code: string; status: number }
> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    },
    body: JSON.stringify(payload),
  });

  if (res.ok) {
    const data = (await res.json()) as T;
    return { ok: true, data };
  }

  let errMsg = "";
  let errCode = "";
  try {
    const errJson = (await res.json()) as { message?: string; code?: string };
    errMsg = String(errJson.message ?? "");
    errCode = String(errJson.code ?? "");
  } catch {
    errMsg = "";
  }

  if (errMsg.includes("INVALID_PIN") || errCode === "28000") {
    return { ok: false, code: "INVALID_PIN", status: 401 };
  }
  if (errMsg.includes("EMPTY_TITLE")) {
    return { ok: false, code: "EMPTY_TITLE", status: 400 };
  }
  if (errMsg.includes("EMPTY_BODY")) {
    return { ok: false, code: "EMPTY_BODY", status: 400 };
  }

  return { ok: false, code: "SERVER_ERROR", status: 500 };
}

async function checkRateLimit(
  bucket: string,
  windowSeconds: number,
  maxHits: number,
  increment: boolean,
): Promise<RateLimitRow | null> {
  const res = await callRpc<RateLimitRow[]>("shop_rate_limit", {
    p_bucket: bucket,
    p_window_seconds: windowSeconds,
    p_max_hits: maxHits,
    p_increment: increment,
  });
  if (!res.ok || !Array.isArray(res.data) || res.data.length === 0) {
    return null;
  }
  return res.data[0];
}

async function recordPinFailure(ipHash: string): Promise<void> {
  await Promise.all([
    checkRateLimit(`pin_fail_ip:${ipHash}`, PIN_FAIL_WINDOW_SEC, PIN_FAIL_MAX_PER_IP, true),
    checkRateLimit("pin_fail_global", PIN_FAIL_WINDOW_SEC, PIN_FAIL_MAX_GLOBAL, true),
  ]);
}

async function clearIpPinFailures(ipHash: string): Promise<void> {
  const bucket = encodeURIComponent(`pin_fail_ip:${ipHash}`);
  await fetch(`${SUPABASE_URL}/rest/v1/shop_rate_limits?bucket=eq.${bucket}`, {
    method: "DELETE",
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    },
  }).catch(() => {});
}

function asString(val: unknown): string {
  return typeof val === "string" ? val : "";
}

function asInt(val: unknown): number | null {
  if (typeof val === "number" && Number.isSafeInteger(val)) return val;
  if (typeof val === "string" && /^\d+$/.test(val.trim())) {
    const n = Number(val.trim());
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

const VALID_ACTIONS = new Set([
  "verify_pin",
  "get_items",
  "add_item",
  "update_item",
  "toggle_item",
  "delete_item",
  "clear_bought",
  "get_messages",
  "send_message",
  "delete_message",
  "clear_messages",
]);

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");

  if (!isAllowedOrigin(origin)) {
    return jsonResponse({ error: "ORIGIN_NOT_ALLOWED" }, 403, origin);
  }

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED" }, 405, origin);
  }

  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return jsonResponse({ error: "SERVER_NOT_CONFIGURED" }, 500, origin);
  }

  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return jsonResponse({ error: "PAYLOAD_TOO_LARGE" }, 413, origin);
  }

  const rawBody = await req.text();
  if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) {
    return jsonResponse({ error: "PAYLOAD_TOO_LARGE" }, 413, origin);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ error: "INVALID_REQUEST" }, 400, origin);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "INVALID_JSON" }, 400, origin);
  }

  const action = asString(body.action);
  if (!VALID_ACTIONS.has(action)) {
    return jsonResponse({ error: "INVALID_ACTION" }, 400, origin);
  }

  const ipHash = await hashClientIp(req);

  // 1. General per-IP flood protection (60 req/min)
  const generalRl = await checkRateLimit(
    `req_ip:${ipHash}`,
    GENERAL_WINDOW_SEC,
    GENERAL_MAX_HITS,
    true,
  );
  if (!generalRl) {
    return jsonResponse({ error: "SERVER_ERROR" }, 500, origin);
  }
  if (!generalRl.allowed) {
    return jsonResponse(
      { error: "RATE_LIMIT_EXCEEDED", retryAfterSec: generalRl.retry_after_sec },
      429,
      origin,
      { "Retry-After": String(generalRl.retry_after_sec) },
    );
  }

  // 2. Check PIN brute-force limits (per-IP + global) before touching PIN verification
  const [pinIpRl, pinGlobalRl] = await Promise.all([
    checkRateLimit(`pin_fail_ip:${ipHash}`, PIN_FAIL_WINDOW_SEC, PIN_FAIL_MAX_PER_IP, false),
    checkRateLimit("pin_fail_global", PIN_FAIL_WINDOW_SEC, PIN_FAIL_MAX_GLOBAL, false),
  ]);
  if (!pinIpRl || !pinGlobalRl) {
    return jsonResponse({ error: "SERVER_ERROR" }, 500, origin);
  }
  if (!pinIpRl.allowed || !pinGlobalRl.allowed) {
    const retryAfterSec = Math.max(pinIpRl.retry_after_sec, pinGlobalRl.retry_after_sec, 1);
    return jsonResponse(
      { error: "PIN_RATE_LIMITED", retryAfterSec },
      429,
      origin,
      { "Retry-After": String(retryAfterSec) },
    );
  }

  const pin = asString(body.pin).trim();
  if (!pin || pin.length > 32) {
    await recordPinFailure(ipHash);
    return jsonResponse({ error: "INVALID_PIN" }, 401, origin);
  }

  // 3. Route action to public.shop_* RPC with service_role
  let rpcName = "";
  let rpcPayload: Record<string, unknown> = { p_pin: pin };

  switch (action) {
    case "verify_pin":
      rpcName = "shop_verify_pin";
      rpcPayload = { p_pin: pin };
      break;

    case "get_items":
      rpcName = "shop_get_items";
      rpcPayload = { p_pin: pin };
      break;

    case "add_item":
      rpcName = "shop_add_item";
      rpcPayload = {
        p_pin: pin,
        p_title: asString(body.title),
        p_note: asString(body.note),
        p_added_by: asString(body.added_by ?? body.addedBy),
      };
      break;

    case "update_item": {
      const id = asInt(body.id);
      if (id === null) {
        return jsonResponse({ error: "INVALID_ID" }, 400, origin);
      }
      rpcName = "shop_update_item";
      rpcPayload = {
        p_pin: pin,
        p_id: id,
        p_title: asString(body.title),
        p_note: asString(body.note),
      };
      break;
    }

    case "toggle_item": {
      const id = asInt(body.id);
      if (id === null || typeof body.bought !== "boolean") {
        return jsonResponse({ error: "INVALID_REQUEST" }, 400, origin);
      }
      rpcName = "shop_toggle_item";
      rpcPayload = {
        p_pin: pin,
        p_id: id,
        p_bought: body.bought,
      };
      break;
    }

    case "delete_item": {
      const id = asInt(body.id);
      if (id === null) {
        return jsonResponse({ error: "INVALID_ID" }, 400, origin);
      }
      rpcName = "shop_delete_item";
      rpcPayload = { p_pin: pin, p_id: id };
      break;
    }

    case "clear_bought":
      rpcName = "shop_clear_bought";
      rpcPayload = { p_pin: pin };
      break;

    case "get_messages": {
      const limit = asInt(body.limit);
      rpcName = "shop_get_messages";
      rpcPayload = {
        p_pin: pin,
        p_limit: limit !== null ? limit : 100,
      };
      break;
    }

    case "send_message": {
      const itemIdRaw = body.item_id ?? body.itemId;
      const replyToIdRaw = body.reply_to_id ?? body.replyToId;
      rpcName = "shop_send_message";
      rpcPayload = {
        p_pin: pin,
        p_sender: asString(body.sender),
        p_body: asString(body.body),
        p_item_id: itemIdRaw == null ? null : asInt(itemIdRaw),
        p_item_title: asString(body.item_title ?? body.itemTitle),
        p_reply_to_id: replyToIdRaw == null ? null : asInt(replyToIdRaw),
      };
      break;
    }

    case "delete_message": {
      const id = asInt(body.id);
      if (id === null) {
        return jsonResponse({ error: "INVALID_ID" }, 400, origin);
      }
      rpcName = "shop_delete_message";
      rpcPayload = { p_pin: pin, p_id: id };
      break;
    }

    case "clear_messages":
      rpcName = "shop_clear_messages";
      rpcPayload = { p_pin: pin };
      break;
  }

  const res = await callRpc<unknown>(rpcName, rpcPayload);

  if (!res.ok) {
    if (res.code === "INVALID_PIN") {
      await recordPinFailure(ipHash);
      return jsonResponse({ error: "INVALID_PIN" }, 401, origin);
    }
    return jsonResponse({ error: res.code }, res.status, origin);
  }

  if (action === "verify_pin") {
    if (!res.data) {
      await recordPinFailure(ipHash);
      return jsonResponse({ error: "INVALID_PIN" }, 401, origin);
    }
    await clearIpPinFailures(ipHash);
    return jsonResponse({ data: true }, 200, origin);
  }

  return jsonResponse({ data: res.data }, 200, origin);
});
