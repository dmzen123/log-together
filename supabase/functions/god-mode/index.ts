import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-god-mode-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
});
const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const randomToken = (bytes = 32) => { const data = new Uint8Array(bytes); crypto.getRandomValues(data); return b64url(data); };
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value))));
const pbkdf2 = async (secret: string, salt: string, iterations: number) => {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations }, key, 256);
  return hex(new Uint8Array(bits));
};
const equal = (a: string, b: string) => {
  const aa = enc.encode(a), bb = enc.encode(b);
  if (aa.length !== bb.length) return false;
  let diff = 0; for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i];
  return diff === 0;
};
const newCredential = () => "LT-GOD-" + randomToken(32);
const iterations = 600000;

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  const url = Deno.env.get("SUPABASE_URL"), anon = Deno.env.get("SUPABASE_ANON_KEY"), service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return reply({ error: "Server configuration incomplete" }, 500);
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  let input: Record<string, unknown>;
  try { input = await request.json(); } catch { return reply({ error: "Invalid JSON" }, 400); }
  const action = String(input.action ?? "");
  const stateResult = await admin.from("god_mode_state").select("*").eq("singleton", true).maybeSingle();
  if (stateResult.error || !stateResult.data) return reply({ error: "God Mode configuration unavailable" }, 500);
  const state = stateResult.data;

  if (action === "status") return reply({ initialized: Boolean(state.initialized) });

  if (action === "initialize") {
    const authorization = request.headers.get("Authorization");
    if (!authorization) return reply({ error: "請先以指定的系統管理員帳號登入" }, 401);
    const caller = createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: authData, error: authError } = await caller.auth.getUser();
    if (authError || !authData.user || authData.user.id !== "7b27da40-1083-4a9e-aa91-3f8f5c85466f") return reply({ error: "只有指定的初始管理員可以啟用上帝模式" }, 403);
    const { data: profile } = await admin.from("user_profiles").select("role,approval_status").eq("user_id", authData.user.id).maybeSingle();
    if (profile?.role !== "system_admin" || profile?.approval_status !== "approved") return reply({ error: "初始管理員帳號目前無有效系統管理員權限" }, 403);
    if (state.initialized) return reply({ error: "上帝模式已初始化，不能再次初始化" }, 409);
    const credential = newCredential(), salt = randomToken(24), rotationId = crypto.randomUUID();
    const verifier = await pbkdf2(credential, salt, iterations);
    const { error } = await admin.from("god_mode_state").update({
      pending_verifier: verifier, pending_salt: salt, pending_rotation_id: rotationId,
      pending_created_at: new Date().toISOString(), owner_user_id: authData.user.id,
      updated_at: new Date().toISOString(),
    }).eq("singleton", true).eq("initialized", false);
    if (error) return reply({ error: "初始化憑證產生失敗，請稍後重試" }, 500);
    await admin.from("god_mode_audit").insert({ action: "initialize_started", actor_user_id: authData.user.id, details: { method: "one_time_bootstrap" } });
    return reply({ success: true, credential, rotationId, message: "請先保存憑證，再確認啟用；未確認前尚未啟用上帝模式。" });
  }

  if (action === "initialize-confirm") {
    const authorization = request.headers.get("Authorization");
    if (!authorization) return reply({ error: "請先登入指定的系統管理員帳號" }, 401);
    const caller = createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: authData, error: authError } = await caller.auth.getUser();
    if (authError || !authData.user || authData.user.id !== "7b27da40-1083-4a9e-aa91-3f8f5c85466f") return reply({ error: "只有指定的初始管理員可以確認啟用" }, 403);
    const { data: profile } = await admin.from("user_profiles").select("role,approval_status").eq("user_id", authData.user.id).maybeSingle();
    if (profile?.role !== "system_admin" || profile?.approval_status !== "approved") return reply({ error: "初始管理員權限已失效" }, 403);
    if (state.initialized || !state.pending_rotation_id || input.rotationId !== state.pending_rotation_id || !state.pending_verifier || !state.pending_salt) return reply({ error: "首次憑證確認資料已失效，請重新初始化" }, 409);
    if (!state.pending_created_at || Date.now() - new Date(state.pending_created_at).getTime() > 30 * 60 * 1000) return reply({ error: "首次憑證已逾時，請重新初始化" }, 409);
    const { error } = await admin.from("god_mode_state").update({
      initialized: true, verifier: state.pending_verifier, salt: state.pending_salt, iterations,
      pending_verifier: null, pending_salt: null, pending_rotation_id: null, pending_created_at: null,
      owner_user_id: authData.user.id, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq("singleton", true).eq("initialized", false).eq("pending_rotation_id", input.rotationId);
    if (error) return reply({ error: "首次啟用失敗；請保留憑證並稍後重試" }, 500);
    await admin.from("god_mode_audit").insert({ action: "initialize", actor_user_id: authData.user.id, details: { method: "credential_backup_confirmed" } });
    return reply({ success: true, message: "上帝模式已啟用。" });
  }

  if (action === "verify") {
    if (!state.initialized || !state.verifier || !state.salt) return reply({ error: "上帝模式尚未初始化" }, 409);
    const clientSource = request.headers.get("cf-connecting-ip")?.trim()
      || request.headers.get("x-real-ip")?.trim() || "unknown-client";
    const clientKey = await sha256(clientSource + "|" + (request.headers.get("user-agent") || ""));
    const { data: attempt } = await admin.from("god_mode_attempts").select("failed_count,window_started_at,locked_until").eq("client_key", clientKey).maybeSingle();
    if (attempt?.locked_until && new Date(attempt.locked_until).getTime() > Date.now()) return reply({ error: "嘗試次數過多，請稍後再試", lockedUntil: attempt.locked_until }, 429);
    const secret = typeof input.credential === "string" ? input.credential : "";
    const candidate = await pbkdf2(secret, state.salt, state.iterations || iterations);
    if (!equal(candidate, state.verifier)) {
      const { data: updatedAttempt, error: counterError } = await admin.rpc("record_god_mode_failure", { p_client_key: clientKey });
      if (counterError) return reply({ error: "無法安全記錄驗證失敗，請稍後再試" }, 500);
      const failure = Array.isArray(updatedAttempt) ? updatedAttempt[0] : updatedAttempt;
      const count = Number(failure?.failed_count ?? 1);
      const lockedUntil = failure?.locked_until ?? null;
      await admin.from("god_mode_audit").insert({ action: "credential_failed", actor_user_id: state.owner_user_id, details: { failed_count: count, locked: Boolean(lockedUntil) } });
      return reply({ error: lockedUntil ? "憑證錯誤次數過多，已暫時鎖定 15 分鐘" : "上帝模式憑證不正確" }, lockedUntil ? 429 : 401);
    }
    await admin.from("god_mode_attempts").delete().eq("client_key", clientKey);
    const token = randomToken(32), tokenHash = await sha256(token), now = new Date();
    await admin.from("god_mode_sessions").insert({ token_hash: tokenHash, created_at: now.toISOString(), last_activity_at: now.toISOString(), expires_at: new Date(now.getTime() + 5 * 60 * 1000).toISOString(), revoked_at: null });
    await admin.from("god_mode_audit").insert({ action: "credential_verified", actor_user_id: state.owner_user_id, details: { session_started: true } });
    return reply({ success: true, token, expiresInSeconds: 300 });
  }

  if (action === "logout") {
    const token = request.headers.get("x-god-mode-token") || "";
    if (token) await admin.from("god_mode_sessions").update({ revoked_at: new Date().toISOString() }).eq("token_hash", await sha256(token)).is("revoked_at", null);
    return reply({ success: true });
  }

  const token = request.headers.get("x-god-mode-token") || "";
  if (!token) return reply({ error: "God Mode session required" }, 401);
  const tokenHash = await sha256(token);
  const { data: session } = await admin.from("god_mode_sessions").select("*").eq("token_hash", tokenHash).is("revoked_at", null).maybeSingle();
  const now = Date.now();
  if (!session || new Date(session.expires_at).getTime() <= now || now - new Date(session.last_activity_at).getTime() > 5 * 60 * 1000) {
    if (session) await admin.from("god_mode_sessions").update({ revoked_at: new Date().toISOString() }).eq("token_hash", tokenHash);
    return reply({ error: "上帝模式已逾時，請重新驗證憑證" }, 401);
  }
  await admin.from("god_mode_sessions").update({ last_activity_at: new Date(now).toISOString(), expires_at: new Date(now + 5 * 60 * 1000).toISOString() }).eq("token_hash", tokenHash);
  const actorId = state.owner_user_id as string | null;
  const audit = async (name: string, target: string | null, details: Record<string, unknown> = {}) => {
    await admin.from("god_mode_audit").insert({ action: name, actor_user_id: actorId, target_user_id: target, details });
  };
  if (action === "session-check") return reply({ success: true, expiresInSeconds: 300 });
  if (action === "list") {
    const { data, error } = await admin.from("user_profiles").select("user_id,account_name,nickname,role,approval_status,created_at,updated_at").order("created_at", { ascending: false });
    if (error) return reply({ error: "無法讀取帳號清單" }, 500);
    return reply({ accounts: data ?? [] });
  }
  if (action === "create") {
    const accountName = typeof input.accountName === "string" ? input.accountName.trim() : "";
    const normalized = accountName.toLocaleLowerCase("en-US");
    const nickname = typeof input.nickname === "string" && input.nickname.trim() ? input.nickname.trim() : accountName;
    const password = typeof input.password === "string" ? input.password : "";
    const role = String(input.role ?? "member");
    if (!accountName || accountName.length > 64 || /\s/.test(accountName)) return reply({ error: "帳號不可空白、不可含空格，最多 64 個字元" }, 400);
    if (password.length < 8) return reply({ error: "密碼至少需要 8 個字元" }, 400);
    if (!["member", "administrative_admin", "system_admin"].includes(role)) return reply({ error: "帳號權限不正確" }, 400);
    const { data: duplicate } = await admin.from("user_profiles").select("user_id").eq("account_name_normalized", normalized).maybeSingle();
    if (duplicate) return reply({ error: "這個帳號已經存在" }, 409);
    const digest = await crypto.subtle.digest("SHA-256", enc.encode(normalized));
    const { data: created, error: createError } = await admin.auth.admin.createUser({ email: hex(new Uint8Array(digest)) + "@accounts.logtogether.invalid", password, email_confirm: true, user_metadata: { account_name: accountName } });
    if (createError || !created.user) return reply({ error: createError?.message || "帳號建立失敗" }, 400);
    const { error: insertError } = await admin.from("user_profiles").insert({ user_id: created.user.id, account_name: accountName, nickname, role, approval_status: "approved" });
    if (insertError) { await admin.auth.admin.deleteUser(created.user.id); return reply({ error: insertError.message }, 400); }
    await audit("account_created", created.user.id, { account_name: accountName, role });
    return reply({ success: true });
  }
  if (action === "update") {
    const userId = typeof input.userId === "string" ? input.userId : "";
    const patch: Record<string, string> = {};
    if (typeof input.nickname === "string" && input.nickname.trim()) patch.nickname = input.nickname.trim();
    if (["member", "administrative_admin", "system_admin"].includes(String(input.role))) patch.role = String(input.role);
    if (["approved", "disabled"].includes(String(input.approvalStatus))) patch.approval_status = String(input.approvalStatus);
    if (!userId || !Object.keys(patch).length) return reply({ error: "沒有可套用的帳號變更" }, 400);
    const { data: target } = await admin.from("user_profiles").select("role,approval_status,account_name").eq("user_id", userId).maybeSingle();
    if (!target) return reply({ error: "找不到這個帳號" }, 404);
    const removesAdmin = target.role === "system_admin" && ((patch.role && patch.role !== "system_admin") || patch.approval_status === "disabled");
    if (removesAdmin) {
      const { count } = await admin.from("user_profiles").select("user_id", { count: "exact", head: true }).eq("role", "system_admin").eq("approval_status", "approved");
      if ((count ?? 0) <= 1) return reply({ error: "至少必須保留一個啟用中的系統管理員" }, 400);
    }
    patch.updated_at = new Date().toISOString();
    const { error } = await admin.from("user_profiles").update(patch).eq("user_id", userId);
    if (error) return reply({ error: error.message }, 400);
    if (patch.approval_status === "disabled") {
      await admin.from("user_mobile_sessions").delete().eq("user_id", userId);
      const { error: revokeError } = await admin.rpc("revoke_user_auth_sessions", { p_user_id: userId });
      if (revokeError) return reply({ error: revokeError.message }, 500);
    }
    await audit("account_updated", userId, { account_name: target.account_name, changes: patch });
    return reply({ success: true });
  }
  if (action === "reset-password") {
    const userId = typeof input.userId === "string" ? input.userId : "";
    const password = typeof input.password === "string" ? input.password : "";
    if (!userId || password.length < 8) return reply({ error: "請提供帳號及至少 8 個字元的新密碼" }, 400);
    const { data: target } = await admin.from("user_profiles").select("account_name").eq("user_id", userId).maybeSingle();
    if (!target) return reply({ error: "找不到這個帳號" }, 404);
    const { error } = await admin.auth.admin.updateUserById(userId, { password });
    if (error) return reply({ error: error.message }, 400);
    const { error: revokeError } = await admin.rpc("revoke_user_auth_sessions", { p_user_id: userId });
    if (revokeError) return reply({ error: revokeError.message }, 500);
    await audit("password_reset", userId, { account_name: target.account_name });
    return reply({ success: true });
  }
  if (action === "delete") {
    const userId = typeof input.userId === "string" ? input.userId : "";
    if (!userId || userId === actorId) return reply({ error: "不能刪除上帝模式初始管理員帳號" }, 400);
    const { data: target } = await admin.from("user_profiles").select("role,account_name").eq("user_id", userId).maybeSingle();
    if (!target) return reply({ error: "找不到這個帳號" }, 404);
    if (target.role === "system_admin") {
      const { count } = await admin.from("user_profiles").select("user_id", { count: "exact", head: true }).eq("role", "system_admin").eq("approval_status", "approved");
      if ((count ?? 0) <= 1) return reply({ error: "至少必須保留一個啟用中的系統管理員" }, 400);
    }
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) return reply({ error: error.message }, 400);
    await audit("account_deleted", userId, { account_name: target.account_name, role: target.role });
    return reply({ success: true });
  }
  if (action === "rotate-start") {
    const credential = newCredential(), salt = randomToken(24), rotationId = crypto.randomUUID();
    const verifier = await pbkdf2(credential, salt, iterations);
    const { error } = await admin.from("god_mode_state").update({ pending_verifier: verifier, pending_salt: salt, pending_rotation_id: rotationId, pending_created_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("singleton", true);
    if (error) return reply({ error: "無法準備新憑證" }, 500);
    await audit("credential_rotation_started", null, {});
    return reply({ success: true, credential, rotationId, message: "請先保存新憑證，再按「已安全保存並確認」完成更換。" });
  }
  if (action === "rotate-confirm") {
    const rotationId = typeof input.rotationId === "string" ? input.rotationId : "";
    if (!rotationId || rotationId !== state.pending_rotation_id || !state.pending_verifier || !state.pending_salt) return reply({ error: "新憑證確認資料已失效，請重新產生" }, 409);
    if (!state.pending_created_at || Date.now() - new Date(state.pending_created_at).getTime() > 30 * 60 * 1000) return reply({ error: "新憑證已逾時，請重新產生" }, 409);
    const { error } = await admin.from("god_mode_state").update({ verifier: state.pending_verifier, salt: state.pending_salt, iterations, pending_verifier: null, pending_salt: null, pending_rotation_id: null, pending_created_at: null, updated_at: new Date().toISOString() }).eq("singleton", true).eq("pending_rotation_id", rotationId);
    if (error) return reply({ error: "憑證更換失敗，舊憑證仍保留" }, 500);
    await admin.from("god_mode_sessions").update({ revoked_at: new Date().toISOString() }).is("revoked_at", null);
    await audit("credential_rotated", null, {});
    return reply({ success: true, message: "新憑證已啟用，舊憑證已失效。請重新登入上帝模式。" });
  }
  return reply({ error: "Unknown action" }, 400);
});