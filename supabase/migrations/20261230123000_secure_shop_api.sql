-- Secure shop_* RPC functions & add PIN brute-force / request rate limiting
-- Isolated from Florarium tables (player_saves, save_rate_limits) and functions.

-- 1. Create rate-limit table for shop-api
CREATE TABLE IF NOT EXISTS public.shop_rate_limits (
  bucket text PRIMARY KEY,
  hits integer NOT NULL DEFAULT 0,
  window_start timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Enable RLS on all shop_* tables (no anon/authenticated policies)
ALTER TABLE public.shop_list_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_list_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_list_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_rate_limits ENABLE ROW LEVEL SECURITY;

-- 3. Lock down table & sequence privileges strictly to service_role
REVOKE ALL ON TABLE
  public.shop_list_config,
  public.shop_list_items,
  public.shop_list_messages,
  public.shop_rate_limits
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON SEQUENCE
  public.shop_list_items_id_seq,
  public.shop_list_messages_id_seq
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.shop_list_config,
  public.shop_list_items,
  public.shop_list_messages,
  public.shop_rate_limits
TO service_role;

GRANT USAGE, SELECT ON SEQUENCE
  public.shop_list_items_id_seq,
  public.shop_list_messages_id_seq
TO service_role;

-- 4. Atomic rate-limit helper (SECURITY INVOKER, service_role only)
CREATE OR REPLACE FUNCTION public.shop_rate_limit(
  p_bucket text,
  p_window_seconds integer,
  p_max_hits integer,
  p_increment boolean DEFAULT true
)
RETURNS TABLE(allowed boolean, hits integer, retry_after_sec integer)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_hits integer := 0;
  v_window_start timestamptz;
  v_expires_at timestamptz;
BEGIN
  IF p_increment THEN
    INSERT INTO public.shop_rate_limits AS rl (bucket, hits, window_start, updated_at)
    VALUES (p_bucket, 1, v_now, v_now)
    ON CONFLICT (bucket) DO UPDATE
    SET
      hits = CASE
        WHEN rl.window_start + make_interval(secs => p_window_seconds) <= v_now THEN 1
        ELSE rl.hits + 1
      END,
      window_start = CASE
        WHEN rl.window_start + make_interval(secs => p_window_seconds) <= v_now THEN v_now
        ELSE rl.window_start
      END,
      updated_at = v_now
    RETURNING rl.hits, rl.window_start
    INTO v_hits, v_window_start;

    v_expires_at := v_window_start + make_interval(secs => p_window_seconds);

    RETURN QUERY SELECT
      (v_hits <= p_max_hits),
      v_hits,
      CASE
        WHEN v_hits <= p_max_hits THEN 0
        ELSE GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_expires_at - v_now)))::integer)
      END;
  ELSE
    SELECT rl.hits, rl.window_start
    INTO v_hits, v_window_start
    FROM public.shop_rate_limits AS rl
    WHERE rl.bucket = p_bucket;

    IF NOT FOUND OR v_window_start + make_interval(secs => p_window_seconds) <= v_now THEN
      RETURN QUERY SELECT true, 0, 0;
    ELSE
      v_expires_at := v_window_start + make_interval(secs => p_window_seconds);
      RETURN QUERY SELECT
        (v_hits < p_max_hits),
        v_hits,
        CASE
          WHEN v_hits < p_max_hits THEN 0
          ELSE GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_expires_at - v_now)))::integer)
        END;
    END IF;
  END IF;
END;
$$;

-- 5. Switch all 12 shop_* functions from SECURITY DEFINER to SECURITY INVOKER
ALTER FUNCTION public.shop_check_pin(text)
  SECURITY INVOKER SET search_path = public, pg_temp;
ALTER FUNCTION public.shop_verify_pin(text)
  SECURITY INVOKER SET search_path = public, pg_temp;
ALTER FUNCTION public.shop_get_items(text)
  SECURITY INVOKER SET search_path = public, pg_temp;
ALTER FUNCTION public.shop_add_item(text, text, text, text)
  SECURITY INVOKER SET search_path = public, pg_temp;
ALTER FUNCTION public.shop_toggle_item(text, bigint, boolean)
  SECURITY INVOKER SET search_path = public, pg_temp;
ALTER FUNCTION public.shop_update_item(text, bigint, text, text)
  SECURITY INVOKER SET search_path = public, pg_temp;
ALTER FUNCTION public.shop_delete_item(text, bigint)
  SECURITY INVOKER SET search_path = public, pg_temp;
ALTER FUNCTION public.shop_clear_bought(text)
  SECURITY INVOKER SET search_path = public, pg_temp;
ALTER FUNCTION public.shop_get_messages(text, integer)
  SECURITY INVOKER SET search_path = public, pg_temp;
ALTER FUNCTION public.shop_send_message(text, text, text, bigint, text, bigint)
  SECURITY INVOKER SET search_path = public, pg_temp;
ALTER FUNCTION public.shop_delete_message(text, bigint)
  SECURITY INVOKER SET search_path = public, pg_temp;
ALTER FUNCTION public.shop_clear_messages(text)
  SECURITY INVOKER SET search_path = public, pg_temp;

-- 6. Revoke EXECUTE from PUBLIC, anon, authenticated and grant only to service_role
REVOKE ALL ON FUNCTION public.shop_check_pin(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_verify_pin(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_get_items(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_add_item(text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_toggle_item(text, bigint, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_update_item(text, bigint, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_delete_item(text, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_clear_bought(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_get_messages(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_send_message(text, text, text, bigint, text, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_delete_message(text, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_clear_messages(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_rate_limit(text, integer, integer, boolean) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.shop_check_pin(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_verify_pin(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_get_items(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_add_item(text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_toggle_item(text, bigint, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_update_item(text, bigint, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_delete_item(text, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_clear_bought(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_get_messages(text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_send_message(text, text, text, bigint, text, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_delete_message(text, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_clear_messages(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_rate_limit(text, integer, integer, boolean) TO service_role;
