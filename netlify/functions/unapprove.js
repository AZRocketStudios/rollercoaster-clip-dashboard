// Netlify Function: Unapprove / Reject clip handler
// 1) Marks clip Rejected in data/clips.json on GitHub (never removes it) and appends to versionHistory.
// 2) POSTs rejection payload to Editing Manager webhook.
// Zero external dependencies (Node 18+ built-in fetch + crypto).

const crypto = require("crypto");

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
      "User-Agent": "clip-dashboard-unapprove-fn",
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
  const version = typeof body.version === "string" && body.version.trim() ? body.version.trim() : "current";
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  let episode = typeof body.episode === "string" ? body.episode.trim() : "";

  if (!clipId || !reason) {
    return jsonResponse(400, { ok: false, error: "Both clipId and reason are required." });
  }

  const timestamp = new Date().toISOString();
  const token = process.env.GITHUB_TOKEN || "";
  const repo = process.env.GITHUB_REPO || "";
  const branch = process.env.GITHUB_BRANCH || "main";
  const githubConfigured = Boolean(token && repo && repo.includes("/"));

  let githubCommitted = false;
  let commitSha = null;
  let githubError = null;
  let updatedClip = null;

  // Step 1: Update data/clips.json in GitHub (keep clip in tracker, set status = Rejected, append versionHistory)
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

      if (!episode) episode = clip.episode || "";

      clip.status = "Rejected";
      clip.versionHistory = Array.isArray(clip.versionHistory) ? clip.versionHistory : [];
      clip.versionHistory.push({
        version,
        status: "rejected",
        reason,
        timestamp
      });

      const noteEntry = `[${version} REJECTED ${timestamp.slice(0, 10)}] ${reason}`;
      clip.qaNote = clip.qaNote ? `${noteEntry} | ${clip.qaNote}` : noteEntry;

      if (Array.isArray(clip.videos)) {
        for (const v of clip.videos) {
          if (version === "current" || v.version === version) {
            v.status = "Rejected";
          }
        }
      }

      if (Array.isArray(db.scannedEpisodes)) {
        for (const ep of db.scannedEpisodes) {
          if (!Array.isArray(ep.windows)) continue;
          for (const w of ep.windows) {
            if (w.id === clipId) w.status = "Rejected";
          }
        }
      }

      db.meta = db.meta || {};
      db.meta.updatedAt = timestamp;

      const encoded = Buffer.from(JSON.stringify(db, null, 2) + "\n", "utf8").toString("base64");
      const putRes = await ghRequest(token, repo, "contents/data/clips.json", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: `Unapprove ${clipId} (${version}): ${reason.slice(0, 72)}`,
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

  // Step 2: Notify Editing Manager webhook
  const webhookUrl = process.env.EDITING_MANAGER_WEBHOOK_URL || DEFAULT_WEBHOOK_URL;
  const webhookSecret = process.env.EDITING_MANAGER_WEBHOOK_SECRET || "";
  const webhookPayload = {
    clipId,
    version,
    reason,
    episode,
    timestamp
  };
  const rawPayload = JSON.stringify(webhookPayload);

  const webhookHeaders = {
    "Content-Type": "application/json"
  };
  if (webhookSecret) {
    webhookHeaders["Authorization"] = `Bearer ${webhookSecret}`;
    webhookHeaders["X-Webhook-Secret"] = webhookSecret;
    const sig = crypto.createHmac("sha256", webhookSecret).update(rawPayload).digest("hex");
    webhookHeaders["X-Hub-Signature-256"] = `sha256=${sig}`;
  }

  let webhookOk = false;
  let webhookStatus = null;
  let webhookError = null;

  try {
    const whRes = await fetch(webhookUrl, {
      method: "POST",
      headers: webhookHeaders,
      body: rawPayload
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

  const overallOk = githubCommitted || webhookOk;
  return jsonResponse(overallOk ? 200 : 502, {
    ok: overallOk,
    clipId,
    version,
    status: "Rejected",
    reason,
    episode,
    timestamp,
    githubCommitted,
    commitSha,
    githubError,
    webhookOk,
    webhookStatus,
    webhookError,
    clip: updatedClip
  });
};
