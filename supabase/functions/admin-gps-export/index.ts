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



async function allRows(path: string) {
  const output: Array<Record<string, unknown>> = [];
  for (let offset = 0; offset < 1000000; offset += PAGE_SIZE) {
    const separator = path.includes("?") ? "&" : "?";
    const response = await serviceRequest(path + separator + "limit=" + PAGE_SIZE + "&offset=" + offset);
    const batch = await response.json() as Array<Record<string, unknown>>;
    output.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return output;
}

async function listAllProjects() {
  const [projects, memberships, zones] = await Promise.all([
    allRows("/rest/v1/projects?select=*&order=created_at.desc,id.asc"),
    allRows("/rest/v1/project_members?removed_at=is.null&select=project_id,user_id,membership_role&order=project_id.asc,user_id.asc"),
    allRows("/rest/v1/zones?select=*&order=project_id.asc,sort_order.asc,id.asc"),
  ]);
  const userIds = [...new Set(memberships.map(row => String(row.user_id)))];
  const profiles: Array<{ user_id: string; nickname: string }> = [];
  for (let offset = 0; offset < userIds.length; offset += 100) {
    const ids = userIds.slice(offset, offset + 100);
    if (!ids.length) continue;
    const response = await serviceRequest("/rest/v1/user_profiles?select=user_id,nickname&user_id=in." + encodeURIComponent("(" + ids.join(",") + ")"));
    profiles.push(...await response.json() as Array<{ user_id: string; nickname: string }>);
  }
  const nicknameById = new Map(profiles.map(profile => [profile.user_id, profile.nickname]));
  return projects.map(project => {
    const members = memberships.filter(member => String(member.project_id) === String(project.id));
    return {
      id: String(project.id), name: String(project.name), startDate: String(project.start_date),
      endDate: String(project.end_date), description: String(project.description ?? ""),
      status: String(project.status), createdAt: String(project.created_at),
      archivedAt: project.archived_at ? String(project.archived_at) : null,
      creatorUserId: String(project.creator_user_id),
      zones: zones.filter(zone => String(zone.project_id) === String(project.id)).map(zone => ({
        id: String(zone.id), name: String(zone.name), sortOrder: Number(zone.sort_order ?? 0),
      })),
      members: members.map(member => nicknameById.get(String(member.user_id)) ?? "未命名成員"),
      memberAccounts: members.map(member => ({
        userId: String(member.user_id), nickname: nicknameById.get(String(member.user_id)) ?? "未命名成員",
        role: String(member.membership_role),
      })),
    };
  });
}

async function loadProjectExport(projectId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) throw new Error("Invalid project_id");
  const encodedId = encodeURIComponent(projectId);
  const [projectRows, zoneRows, memberRows, observationRows] = await Promise.all([
    serviceRequest("/rest/v1/projects?id=eq." + encodedId + "&select=*&limit=1").then(response => response.json()),
    allRows("/rest/v1/zones?project_id=eq." + encodedId + "&select=*&order=sort_order.asc,id.asc"),
    allRows("/rest/v1/project_members?project_id=eq." + encodedId + "&removed_at=is.null&select=project_id,user_id,membership_role"),
    allRows("/rest/v1/observations?project_id=eq." + encodedId + "&deleted_at=is.null&select=*&order=observed_at.asc,id.asc"),
  ]) as [Array<Record<string, unknown>>, Array<Record<string, unknown>>, Array<Record<string, unknown>>, Array<Record<string, unknown>>];
  if (!projectRows.length) throw new Error("Project not found");
  const userIds = [...new Set(memberRows.map(row => String(row.user_id)))];
  const profiles: Array<{ user_id: string; nickname: string }> = [];
  for (let offset = 0; offset < userIds.length; offset += 100) {
    const ids = userIds.slice(offset, offset + 100);
    if (!ids.length) continue;
    const response = await serviceRequest("/rest/v1/user_profiles?select=user_id,nickname&user_id=in." + encodeURIComponent("(" + ids.join(",") + ")"));
    profiles.push(...await response.json() as Array<{ user_id: string; nickname: string }>);
  }
  const nicknameById = new Map(profiles.map(profile => [profile.user_id, profile.nickname]));
  const row = projectRows[0];
  const project = {
    id: String(row.id), name: String(row.name), startDate: String(row.start_date), endDate: String(row.end_date),
    description: String(row.description ?? ""), status: String(row.status), createdAt: String(row.created_at),
    archivedAt: row.archived_at ? String(row.archived_at) : undefined, creatorUserId: String(row.creator_user_id),
    zones: zoneRows.map(zone => ({ id: String(zone.id), name: String(zone.name), sortOrder: Number(zone.sort_order ?? 0) })),
    members: memberRows.map(member => nicknameById.get(String(member.user_id)) ?? "未命名成員"),
    memberAccounts: memberRows.map(member => ({
      userId: String(member.user_id), nickname: nicknameById.get(String(member.user_id)) ?? "未命名成員",
      role: String(member.membership_role),
    })),
  };
  const records = observationRows.map(observation => ({
    id: String(observation.id), projectId: String(observation.project_id), zoneId: String(observation.zone_id),
    authorUserId: String(observation.creator_user_id), authorNicknameSnapshot: String(observation.creator_nickname_snapshot ?? ""),
    species: String(observation.species_name_snapshot ?? ""), count: Number(observation.count_value ?? 1),
    latitude: observation.latitude === null ? null : Number(observation.latitude),
    longitude: observation.longitude === null ? null : Number(observation.longitude),
    gpsAccuracyM: observation.gps_accuracy_m === null ? null : Number(observation.gps_accuracy_m),
    altitudeM: observation.altitude_m === null ? null : Number(observation.altitude_m),
    altitudeRange: String(observation.altitude_range ?? ""), direction: String(observation.direction ?? ""),
    observedAt: String(observation.observed_at), habitat: String(observation.habitat_value ?? ""),
    behavior: String(observation.behavior_value ?? ""), notes: String(observation.notes ?? ""),
    createdAt: String(observation.created_at), updatedAt: String(observation.updated_at),
  }));
  const observationIds = records.map(record => record.id);
  const photoRows: Array<Record<string, unknown>> = [];
  for (let offset = 0; offset < observationIds.length; offset += 100) {
    const ids = observationIds.slice(offset, offset + 100);
    const response = await serviceRequest("/rest/v1/observation_photos?select=id,observation_id,object_key,mime_type,file_size_bytes,created_at&observation_id=in." + encodeURIComponent("(" + ids.join(",") + ")"));
    photoRows.push(...await response.json() as Array<Record<string, unknown>>);
  }
  const photos = [];
  for (const photo of photoRows) {
    const objectKey = String(photo.object_key ?? "");
    if (!objectKey) throw new Error("Photo object key missing");
    const signedResponse = await serviceRequest(
      "/storage/v1/object/sign/observation-photos/" + objectKey.split("/").map(encodeURIComponent).join("/"),
      { method: "POST", body: JSON.stringify({ expiresIn: 300 }) },
    );
    const signed = await signedResponse.json() as { signedURL?: string };
    if (!signed.signedURL) throw new Error("Could not create photo download URL");
    const signedUrl = signed.signedURL.startsWith("http") ? signed.signedURL : SUPABASE_URL + "/storage/v1" + signed.signedURL;
    photos.push({
      id: String(photo.id), observationId: String(photo.observation_id), signedUrl,
      mimeType: String(photo.mime_type ?? "image/jpeg"), fileSizeBytes: Number(photo.file_size_bytes ?? 0),
      createdAt: String(photo.created_at),
    });
  }
  return { project, records, photos };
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
    const body = await req.json() as { action?: string; track_id?: string; offset?: number; project_id?: string };
    if (body.action === "list") return json({ tracks: await listAllTracks() });
    if (body.action === "projects") return json({ projects: await listAllProjects() });
    if (body.action === "project_export") {
      const projectId = typeof body.project_id === "string" ? body.project_id : "";
      if (!projectId) return json({ error: "project_id is required" }, 400);
      return json(await loadProjectExport(projectId));
    }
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
