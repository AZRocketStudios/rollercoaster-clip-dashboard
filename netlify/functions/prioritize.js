// Netlify Function: "Render Next" Priority handler
// 1) Sets priority (and prioritizedAt) on a clip in data/clips.json on GitHub.
// 2) When prioritizing (priority: true), POSTs { action: "render-next", clipId, title, batch, episode, timestamp }
//    to Editing Manager webhook.
// Zero external dependencies (Node 18+ built-in fetch).

const DEFAULT_WEBHOOK_URL =
  "https://api2.cursor.sh/automations/webhook/1e376a8d-1015-55af-b11b-ddf6d3258a5e";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8"
};

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: CORS_HEADERS,
    body: JSON.stringify(payload)
  };
}

async function ghRequest(token, repo, apiPath, options = {}) {
  const url = `https://api.github.com/repos/${repo}/${apiPath}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "clip-dashboard-prioritize-fn",
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { ok: res.ok, status: res.status, data };
}

exports.handler = async function handler(event) {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: CORS_HEADERS, body: "" };
  }
  if (event.httpMethod !== "POST") {
    return jsonResponse(405, { ok: false, error: "Method not allowed" });
  }

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return jsonResponse(400, { ok: false, error: "Invalid JSON body" });
  }

  const clipId = typeof body.clipId === "string" ? body.clipId.trim() : "";
  if (!clipId) {
    return jsonResponse(400, { ok: false, error: "clipId is required." });
  }

  const desiredPriority = typeof body.priority === "boolean" ? body.priority : true;
  const timestamp = new Date().toISOString();

  const token = process.env.GITHUB_TOKEN || "";
  const repo = process.env.GITHUB_REPO || "";
  const branch = process.env.GITHUB_BRANCH || "main";
  const githubConfigured = Boolean(token && repo && repo.includes("/"));

  let title = typeof body.title === "string" ? body.title.trim() : "";
  let batch = typeof body.batch === "string" ? body.batch.trim() : "";
  let episode = typeof body.episode === "string" ? body.episode.trim() : "";

  let githubCommitted = false;
  let commitSha = null;
  let githubError = null;
  let updatedClip = null;

  if (githubConfigured) {
    try {
      const getRes = await ghRequest(
        token,
        repo,
        `contents/data/clips.json?ref=${encodeURIComponent(branch)}`,
        { method: "GET" }
      );
      if (!getRes.ok || !getRes.data?.content) {
        throw new Error(`Could not read data/clips.json (${getRes.status}): ${getRes.data?.message || "Not found"}`);
      }

      const decoded = Buffer.from(getRes.data.content.replace(/\n/g, ""), "base64").toString("utf8");
      const db = JSON.parse(decoded);
      const clip = (db.clips || []).find((c) => c.id === clipId);
      if (!clip) {
        return jsonResponse(404, { ok: false, error: `Clip ${clipId} not found in data/clips.json` });
      }

      clip.priority = desiredPriority;
      clip.prioritizedAt = desiredPriority ? timestamp : null;
      if (!title) title = clip.postTitle || clip.hook || clip.id;
      if (!batch) batch = clip.batch || "";
      if (!episode) episode = clip.episode || "";

      db.meta = db.meta || {};
      db.meta.updatedAt = timestamp;

      const encoded = Buffer.from(JSON.stringify(db, null, 2) + "\n", "utf8").toString("base64");
      const putRes = await ghRequest(token, repo, "contents/data/clips.json", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: `${desiredPriority ? "Prioritize (Render Next)" : "Clear priority"} ${clipId} via Clip Dashboard`,
          content: encoded,
          sha: getRes.data.sha,
          branch
        })
      });

      if (!putRes.ok) {
        throw new Error(`GitHub commit failed (${putRes.status}): ${putRes.data?.message || "Unknown error"}`);
      }

      githubCommitted = true;
      commitSha = putRes.data?.commit?.sha || null;
      updatedClip = clip;
    } catch (err) {
      githubError = err.message || String(err);
    }
  } else {
    githubError = "GITHUB_TOKEN or GITHUB_REPO not configured in Netlify environment variables.";
  }

  let webhookOk = false;
  let webhookStatus = null;
  let webhookError = null;

  if (desiredPriority) {
    const webhookUrl = process.env.EDITING_MANAGER_WEBHOOK_URL || DEFAULT_WEBHOOK_URL;
    const webhookSecret = process.env.EDITING_MANAGER_WEBHOOK_SECRET || "";
    const webhookHeaders = { "Content-Type": "application/json" };
    if (webhookSecret) {
      webhookHeaders["Authorization"] = `Bearer ${webhookSecret}`;
    }
    try {
      const whRes = await fetch(webhookUrl, {
        method: "POST",
        headers: webhookHeaders,
        body: JSON.stringify({
          action: "render-next",
          clipId,
          title,
          batch,
          episode,
          timestamp
        })
      });
      webhookStatus = whRes.status;
      webhookOk = whRes.ok;
      if (!whRes.ok) {
        const errText = await whRes.text();
        webhookError = `Webhook returned HTTP ${whRes.status}: ${errText.slice(0, 200)}`;
      }
    } catch (err) {
      webhookError = err.message || String(err);
    }
  }

  const overallOk = githubCommitted || (desiredPriority ? webhookOk : true);
  return jsonResponse(overallOk ? 200 : 502, {
    ok: overallOk,
    action: "render-next",
    clipId,
    priority: desiredPriority,
    prioritizedAt: desiredPriority ? timestamp : null,
    githubCommitted,
    commitSha,
    githubError,
    webhookOk,
    webhookStatus,
    webhookError,
    clip: updatedClip
  });
};
