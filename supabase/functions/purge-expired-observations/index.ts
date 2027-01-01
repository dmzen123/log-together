import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const BUCKET = "observation-photos";
const BATCH_SIZE = 100;

function serviceHeaders(extra: Record<string, string> = {}) {
  return {
    apikey: SERVICE_ROLE_KEY,
    Authorization: "Bearer " + SERVICE_ROLE_KEY,
    "Content-Type": "application/json",
    ...extra,
  };
}

async function request(path: string, init: RequestInit = {}) {
  const response = await fetch(SUPABASE_URL + path, {
    ...init,
    headers: serviceHeaders((init.headers ?? {}) as Record<string, string>),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error("Supabase request failed (" + response.status + "): " + detail.slice(0, 500));
  }
  return response;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return Response.json({ error: "Function environment is incomplete" }, { status: 500 });

  try {
    const token = req.headers.get("x-purge-token") ?? "";
    if (!token) return Response.json({ error: "Unauthorized" }, { status: 401 });
    const verification = await request("/rest/v1/rpc/verify_observation_purge_token", {
      method: "POST",
      body: JSON.stringify({ p_token: token }),
    });
    if (await verification.json() !== true) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const expiredResponse = await request(
      "/rest/v1/observations?deleted_at=lte." + encodeURIComponent(cutoff) +
      "&select=id,project_id&order=deleted_at.asc&limit=" + BATCH_SIZE,
    );
    const expired = await expiredResponse.json() as Array<{ id: string; project_id: string }>;
    if (!expired.length) return Response.json({ purged: 0, photos: 0, cutoff });

    let purged = 0;
    let removedPhotos = 0;
    for (let offset = 0; offset < expired.length; offset += 50) {
      const batch = expired.slice(offset, offset + 50);
      const ids = batch.map(row => row.id);
      const filter = encodeURIComponent("(" + ids.join(",") + ")");
      const photoResponse = await request(
        "/rest/v1/observation_photos?observation_id=in." + filter + "&select=id,object_key",
      );
      const photos = await photoResponse.json() as Array<{ id: string; object_key: string }>;
      const objectKeys = photos.map(photo => photo.object_key).filter(Boolean);
      if (objectKeys.length) {
        await request("/storage/v1/object/" + BUCKET, {
          method: "DELETE",
          body: JSON.stringify({ prefixes: objectKeys }),
        });
        removedPhotos += objectKeys.length;
      }

      const tombstones = batch.map(row => ({
        observation_id: row.id,
        project_id: row.project_id,
      }));
      await request("/rest/v1/observation_purge_tombstones?on_conflict=observation_id", {
        method: "POST",
        headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
        body: JSON.stringify(tombstones),
      });
      await request("/rest/v1/observations?id=in." + filter, { method: "DELETE" });
      purged += batch.length;
    }
    return Response.json({ purged, photos: removedPhotos, cutoff });
  } catch (error) {
    console.error("purge-expired-observations failed", error);
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
});
