import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return json({ error: "Server configuration is incomplete" }, 500);

  const authorization = request.headers.get("Authorization");
  if (!authorization) return json({ error: "Authentication required" }, 401);

  const caller = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await caller.auth.getUser();
  if (authError || !authData.user) return json({ error: "Invalid session" }, 401);

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: callerProfile, error: profileError } = await admin
    .from("user_profiles")
    .select("role, approval_status")
    .eq("user_id", authData.user.id)
    .maybeSingle();

  if (profileError || callerProfile?.role !== "system_admin" || callerProfile?.approval_status !== "approved") {
    return json({ error: "System administrator permission required" }, 403);
  }

  let input: Record<string, unknown>;
  try {
    input = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const action = input.action;
  if (action === "list") {
    const { data, error } = await admin
      .from("user_profiles")
      .select("user_id, account_name, nickname, role, approval_status, created_at, updated_at")
      .order("created_at", { ascending: false });
    if (error) return json({ error: error.message }, 400);
    return json({ accounts: data ?? [] });
  }

  if (action === "create") {
    const accountName = typeof input.accountName === "string" ? input.accountName.trim() : "";
    const normalized = accountName.toLocaleLowerCase("en-US");
    const nickname = typeof input.nickname === "string" && input.nickname.trim()
      ? input.nickname.trim()
      : accountName;
    const password = typeof input.password === "string" ? input.password : "";
    const role = input.role;
    if (!accountName || accountName.length > 64 || /\s/.test(accountName)) {
      return json({ error: "帳號不可空白、不可含空格，最多 64 個字元" }, 400);
    }
    if (password.length < 6) return json({ error: "密碼至少需要 6 個字元" }, 400);
    if (!["member", "administrative_admin", "system_admin"].includes(String(role))) {
      return json({ error: "Invalid account role" }, 400);
    }

    const { data: duplicate } = await admin
      .from("user_profiles").select("user_id")
      .eq("account_name_normalized", normalized).maybeSingle();
    if (duplicate) return json({ error: "這個帳號已經存在" }, 409);

    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
    const alias = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
    const syntheticEmail = `${alias}@accounts.logtogether.invalid`;
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email: syntheticEmail,
      password,
      email_confirm: true,
      user_metadata: { account_name: accountName },
    });
    if (createError || !created.user) return json({ error: createError?.message ?? "Account creation failed" }, 400);

    const { error: insertError } = await admin.from("user_profiles").insert({
      user_id: created.user.id,
      account_name: accountName,
      nickname,
      role,
      approval_status: "approved",
    });
    if (insertError) {
      await admin.auth.admin.deleteUser(created.user.id);
      return json({ error: insertError.message }, 400);
    }
    return json({ success: true, userId: created.user.id });
  }

  if (action === "update") {
    const userId = typeof input.userId === "string" ? input.userId : "";
    const patch: Record<string, string> = {};
    if (typeof input.nickname === "string" && input.nickname.trim()) patch.nickname = input.nickname.trim();
    if (["member", "administrative_admin", "system_admin"].includes(String(input.role))) patch.role = String(input.role);
    if (["approved", "disabled"].includes(String(input.approvalStatus))) patch.approval_status = String(input.approvalStatus);
    if (!userId || !Object.keys(patch).length) return json({ error: "No valid account changes supplied" }, 400);
    const { data: targetProfile } = await admin.from("user_profiles")
      .select("role, approval_status").eq("user_id", userId).maybeSingle();
    if (!targetProfile) return json({ error: "找不到這個帳號" }, 404);
    // A system administrator account is protected: another system administrator may only reset its password.
    if (targetProfile.role === "system_admin") {
      return json({ error: "系統管理員帳號受保護；僅可重設其密碼，不可調整角色、停用或修改其他帳號設定" }, 403);
    }
    if (userId === authData.user.id && (
      patch.approval_status === "disabled" || (patch.role && patch.role !== "system_admin")
    )) {
      return json({ error: "不可停用或降級目前登入中的系統管理員帳號" }, 400);
    }
    const removesAdmin = targetProfile.role === "system_admin" &&
      (patch.role && patch.role !== "system_admin" || patch.approval_status === "disabled");
    if (removesAdmin) {
      const { count } = await admin.from("user_profiles")
        .select("user_id", { count: "exact", head: true })
        .eq("role", "system_admin").eq("approval_status", "approved");
      if ((count ?? 0) <= 1) return json({ error: "至少必須保留一個啟用中的系統管理員" }, 400);
    }
    patch.updated_at = new Date().toISOString();
    const { error } = await admin.from("user_profiles").update(patch).eq("user_id", userId);
    if (error) return json({ error: error.message }, 400);
    if (patch.approval_status === "disabled") {
      await admin.from("user_mobile_sessions").delete().eq("user_id", userId);
      const { error: revokeError } = await admin.rpc("revoke_user_auth_sessions", { p_user_id: userId });
      if (revokeError) return json({ error: revokeError.message }, 500);
    }
    return json({ success: true });
  }

  if (action === "reset-mobile-session") {
    const userId = typeof input.userId === "string" ? input.userId : "";
    if (!userId) return json({ error: "Account ID is required" }, 400);
    const { data: targetProfile } = await admin.from("user_profiles").select("role").eq("user_id", userId).maybeSingle();
    if (!targetProfile) return json({ error: "找不到這個帳號" }, 404);
    if (targetProfile.role === "system_admin") return json({ error: "系統管理員帳號僅可重設密碼，不可解除其手機登入設定" }, 403);
    const { error } = await admin.from("user_mobile_sessions").delete().eq("user_id", userId);
    if (error) return json({ error: error.message }, 400);
    return json({ success: true });
  }

  if (action === "reset-password") {
    const userId = typeof input.userId === "string" ? input.userId : "";
    const password = typeof input.password === "string" ? input.password : "";
    if (!userId || password.length < 6) return json({ error: "請提供帳號及至少 6 個字元的新密碼" }, 400);
    const { error } = await admin.auth.admin.updateUserById(userId, { password });
    if (error) return json({ error: error.message }, 400);
    const { error: revokeError } = await admin.rpc("revoke_user_auth_sessions", { p_user_id: userId });
    if (revokeError) return json({ error: revokeError.message }, 500);
    return json({ success: true });
  }

  return json({ error: "Unknown action" }, 400);
});
