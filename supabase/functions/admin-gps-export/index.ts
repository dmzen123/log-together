import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const PAGE_SIZE = 1000;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function serviceHeaders(extra: Record<string, string> = {}) {
  return {
    apikey: SERVICE_ROLE_KEY,
    Authorization: "Bearer " + SERVICE_ROLE_KEY,
    "Content-Type": "application/json",
    ...extra,
  };
}

async function serviceRequest(path: string, init: RequestInit = {}) {
  const response = await fetch(SUPABASE_URL + path, {
    ...init,
    headers: serviceHeaders((init.headers ?? {}) as Record<string, string>),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error("資料讀取失敗 (" + response.status + "): " + detail.slice(0, 300));
  }
  return response;
}

async function requireAdmin(req: Request): Promise<{ userId: string }> {
  const authorization = req.headers.get("Authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) throw new Error("Unauthorized");
  const userResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: ANON_KEY, Authorization: authorization },
  });
  if (!userResponse.ok) throw new Error("Unauthorized");
  const user = await userResponse.json() as { id?: string };
  if (!user.id) throw new Error("Unauthorized");

  const profileResponse = await serviceRequest(
    "/rest/v1/user_profiles?user_id=eq." + encodeURIComponent(user.id) +
    "&select=role,approval_status&limit=1",
  );
  const profiles = await profileResponse.json() as Array<{ role: string; approval_status: string }>;
  const profile = profiles[0];
  if (!profile || profile.approval_status !== "approved" ||
      !["administrative_admin", "system_admin"].includes(profile.role)) {
    throw new Error("Forbidden");
  }
  return { userId: user.id };
}

async function listAllTracks() {
  const tracks: Array<Record<string, unknown>> = [];
  for (let offset = 0; offset < 1000000; offset += PAGE_SIZE) {
    const response = await serviceRequest(
      "/rest/v1/gps_tracks?select=id,creator_user_id,name,started_at,ended_at,status,created_at" +
      "&deleted_at=is.null&status=neq.deleted&order=started_at.asc,id.asc" +
      "&limit=" + PAGE_SIZE + "&offset=" + offset,
    );
    const batch = await response.json() as Array<Record<string, unknown>>;
    tracks.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  const ownerIds = [...new Set(tracks.map(track => String(track.creator_user_id)).filter(Boolean))];
  const profiles: Array<{ user_id: string; nickname: string }> = [];
  for (let offset = 0; offset < ownerIds.length; offset += 100) {
    const ids = ownerIds.slice(offset, offset + 100);
    if (!ids.length) continue;
    const response = await serviceRequest(
      "/rest/v1/user_profiles?select=user_id,nickname&user_id=in." +
      encodeURIComponent("(" + ids.join(",") + ")"),
    );
    profiles.push(...await response.json() as Array<{ user_id: string; nickname: string }>);
  }
  const nicknameById = new Map(profiles.map(profile => [profile.user_id, profile.nickname]));
  return tracks.map(track => ({
    id: String(track.id),
    creatorUserId: String(track.creator_user_id),
    ownerNickname: nicknameById.get(String(track.creator_user_id)) ?? "未命名使用者",
    name: String(track.name ?? "未命名軌跡"),
    startedAt: String(track.started_at),
    endedAt: track.ended_at ? String(track.ended_at) : null,
    status: String(track.status),
  }));
}

async function listTrackPoints(trackId: string, offset: number) {
  const response = await serviceRequest(
    "/rest/v1/gps_track_points?track_id=eq." + encodeURIComponent(trackId) +
    "&select=id,track_id,sequence_no,recorded_at,latitude,longitude,altitude_m,accuracy_m,speed_mps,heading_degrees" +
    "&order=sequence_no.asc,id.asc&limit=" + PAGE_SIZE + "&offset=" + offset,
  );
  const rows = await response.json() as Array<Record<string, unknown>>;
  return rows.map(row => ({
    id: String(row.id),
    trackId: String(row.track_id),
    sequenceNo: Number(row.sequence_no),
    recordedAt: String(row.recorded_at),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    altitudeM: row.altitude_m === null ? null : Number(row.altitude_m),
    accuracyM: row.accuracy_m === null ? null : Number(row.accuracy_m),
    speedMps: row.speed_mps === null ? null : Number(row.speed_mps),
    headingDegrees: row.heading_degrees === null ? null : Number(row.heading_degrees),
  }));
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!SUPABASE_URL || !ANON_KEY || !SERVICE_ROLE_KEY) return json({ error: "Function environment is incomplete" }, 500);

  try {
    await requireAdmin(req);
    const body = await req.json() as { action?: string; track_id?: string; offset?: number };
    if (body.action === "list") return json({ tracks: await listAllTracks() });
    if (body.action === "points") {
      const trackId = typeof body.track_id === "string" ? body.track_id : "";
      const offset = Number.isSafeInteger(body.offset) && Number(body.offset) >= 0 ? Number(body.offset) : 0;
      if (!trackId) return json({ error: "track_id is required" }, 400);
      return json({ points: await listTrackPoints(trackId, offset), pageSize: PAGE_SIZE });
    }
    return json({ error: "Unsupported action" }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message === "Unauthorized" ? 401 : message === "Forbidden" ? 403 : 500;
    return json({ error: message }, status);
  }
});
