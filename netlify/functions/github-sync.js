// Netlify Function: GitHub Contents API sync for assets and data/clips.json
// Zero external dependencies (Node 18+ built-in fetch).

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8"
};

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: CORS_HEADERS,
    body: JSON.stringify(payload)
  };
}

function getConfig() {
  const token = process.env.GITHUB_TOKEN || "";
  const repo = process.env.GITHUB_REPO || "";
  const branch = process.env.GITHUB_BRANCH || "main";
  return { token, repo, branch, configured: Boolean(token && repo && repo.includes("/")) };
}

function isSafeAssetPath(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) return false;
  if (filePath.includes("..") || filePath.startsWith("/") || filePath.includes("\\")) return false;
  return (
    filePath.startsWith("assets/videos/") ||
    filePath.startsWith("assets/thumbs/") ||
    filePath.startsWith("assets/captions/")
  );
}

async function ghRequest(cfg, apiPath, options = {}) {
  const url = `https://api.github.com/repos/${cfg.repo}/${apiPath}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "clip-dashboard-netlify-fn",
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

async function getRepoFile(cfg, filePath) {
  const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
  const res = await ghRequest(cfg, `contents/${encodedPath}?ref=${encodeURIComponent(cfg.branch)}`, {
    method: "GET"
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`GitHub GET ${filePath} failed (${res.status}): ${res.data?.message || "Unknown error"}`);
  }
  return res.data;
}

async function putRepoFile(cfg, filePath, contentBase64, message, sha) {
  const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
  const body = {
    message,
    content: contentBase64,
    branch: cfg.branch
  };
  if (sha) body.sha = sha;
  const res = await ghRequest(cfg, `contents/${encodedPath}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    throw new Error(`GitHub PUT ${filePath} failed (${res.status}): ${res.data?.message || "Unknown error"}`);
  }
  return res.data;
}

async function deleteRepoFile(cfg, filePath, message, sha) {
  const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
  const res = await ghRequest(cfg, `contents/${encodedPath}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message,
      sha,
      branch: cfg.branch
    })
  });
  if (!res.ok) {
    throw new Error(`GitHub DELETE ${filePath} failed (${res.status}): ${res.data?.message || "Unknown error"}`);
  }
  return res.data;
}

async function readClipsJson(cfg) {
  const file = await getRepoFile(cfg, "data/clips.json");
  if (!file || !file.content) {
    throw new Error("data/clips.json not found in GitHub repository");
  }
  const decoded = Buffer.from(file.content.replace(/\n/g, ""), "base64").toString("utf8");
  return { sha: file.sha, db: JSON.parse(decoded) };
}

async function writeClipsJson(cfg, db, sha, message) {
  db.meta = db.meta || {};
  db.meta.updatedAt = new Date().toISOString();
  const contentBase64 = Buffer.from(JSON.stringify(db, null, 2) + "\n", "utf8").toString("base64");
  return putRepoFile(cfg, "data/clips.json", contentBase64, message, sha);
}

exports.handler = async function handler(event) {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: CORS_HEADERS, body: "" };
  }

  const cfg = getConfig();

  if (event.httpMethod === "GET") {
    return jsonResponse(200, {
      ok: true,
      configured: cfg.configured,
      repo: cfg.configured ? cfg.repo : null,
      branch: cfg.branch
    });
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

  if (body.action === "ping") {
    return jsonResponse(200, {
      ok: true,
      configured: cfg.configured,
      repo: cfg.configured ? cfg.repo : null,
      branch: cfg.branch
    });
  }

  if (!cfg.configured) {
    return jsonResponse(503, {
      ok: false,
      error: "GitHub sync is not configured. Set GITHUB_TOKEN and GITHUB_REPO in Netlify environment variables."
    });
  }

  try {
    if (body.action === "updateClipMetadata") {
      const { clipId, patch } = body;
      if (!clipId || !patch || typeof patch !== "object") {
        return jsonResponse(400, { ok: false, error: "Missing clipId or patch" });
      }
      const { sha, db } = await readClipsJson(cfg);
      const clip = (db.clips || []).find((c) => c.id === clipId);
      if (!clip) {
        return jsonResponse(404, { ok: false, error: `Clip ${clipId} not found` });
      }

      const allowed = [
        "hook",
        "quote",
        "postTitle",
        "postDesc",
        "postHashtags",
        "status",
        "qaScore",
        "qaNote",
        "driveFiles",
        "actualPerformance",
        "priority",
        "prioritizedAt"
      ];
      for (const key of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) {
          clip[key] = patch[key];
        }
      }

      // Keep scanned episode window status in sync if status changed
      if (patch.status && Array.isArray(db.scannedEpisodes)) {
        for (const ep of db.scannedEpisodes) {
          if (!Array.isArray(ep.windows)) continue;
          for (const w of ep.windows) {
            if (w.id === clipId) w.status = patch.status;
          }
        }
      }

      const commit = await writeClipsJson(
        cfg,
        db,
        sha,
        body.commitMessage || `Update metadata for ${clipId} via Clip Dashboard`
      );
      return jsonResponse(200, {
        ok: true,
        action: "updateClipMetadata",
        clipId,
        commitSha: commit.commit?.sha || null,
        clip
      });
    }

    if (body.action === "uploadAsset") {
      const { clipId, assetType, path: filePath, contentBase64, version, label, sizeBytes } = body;
      if (!clipId || !assetType || !isSafeAssetPath(filePath) || !contentBase64) {
        return jsonResponse(400, {
          ok: false,
          error: "Invalid uploadAsset payload. Path must be under assets/videos/, assets/thumbs/, or assets/captions/."
        });
      }

      const existing = await getRepoFile(cfg, filePath);
      const assetCommit = await putRepoFile(
        cfg,
        filePath,
        contentBase64,
        body.commitMessage || `Upload ${assetType} asset ${filePath} for ${clipId}`,
        existing?.sha
      );

      const { sha, db } = await readClipsJson(cfg);
      const clip = (db.clips || []).find((c) => c.id === clipId);
      if (!clip) {
        return jsonResponse(404, { ok: false, error: `Clip ${clipId} not found` });
      }

      const ver = (version || "v1").trim();
      if (assetType === "thumb") {
        clip.thumbnail = filePath;
        if (Array.isArray(clip.videos)) {
          for (const v of clip.videos) {
            if (!version || v.version === ver) v.thumb = filePath;
          }
        }
      } else if (assetType === "video") {
        clip.videos = Array.isArray(clip.videos) ? clip.videos : [];
        const existingVid = clip.videos.find((v) => v.path === filePath || v.version === ver);
        const vidObj = {
          version: ver,
          label: label || `${clipId}-${ver}`,
          path: filePath,
          thumb: clip.thumbnail || null,
          captionPath: (clip.captions || []).find((c) => c.version === ver)?.path || null,
          qaScore: clip.qaScore ?? null,
          status: clip.status,
          durationSec: clip.duration || null,
          sizeBytes: sizeBytes || null
        };
        if (existingVid) Object.assign(existingVid, vidObj);
        else clip.videos.unshift(vidObj);
      } else if (assetType === "caption") {
        clip.captions = Array.isArray(clip.captions) ? clip.captions : [];
        const ext = filePath.split(".").pop().toLowerCase();
        const existingCap = clip.captions.find((c) => c.path === filePath || c.version === ver);
        const capObj = { version: ver, path: filePath, format: ext };
        if (existingCap) Object.assign(existingCap, capObj);
        else clip.captions.unshift(capObj);
        if (Array.isArray(clip.videos)) {
          const matchVid = clip.videos.find((v) => v.version === ver);
          if (matchVid) matchVid.captionPath = filePath;
        }
      }

      const jsonCommit = await writeClipsJson(
        cfg,
        db,
        sha,
        `Link ${assetType} asset ${filePath} to ${clipId}`
      );

      return jsonResponse(200, {
        ok: true,
        action: "uploadAsset",
        clipId,
        path: filePath,
        assetCommitSha: assetCommit.commit?.sha || null,
        jsonCommitSha: jsonCommit.commit?.sha || null,
        clip
      });
    }

    if (body.action === "deleteAsset") {
      const { clipId, assetType, path: filePath } = body;
      if (!clipId || !assetType || !isSafeAssetPath(filePath)) {
        return jsonResponse(400, { ok: false, error: "Invalid deleteAsset payload" });
      }

      const existing = await getRepoFile(cfg, filePath);
      if (existing?.sha) {
        await deleteRepoFile(
          cfg,
          filePath,
          body.commitMessage || `Remove ${assetType} asset ${filePath} from ${clipId}`,
          existing.sha
        );
      }

      const { sha, db } = await readClipsJson(cfg);
      const clip = (db.clips || []).find((c) => c.id === clipId);
      if (!clip) {
        return jsonResponse(404, { ok: false, error: `Clip ${clipId} not found` });
      }

      if (assetType === "thumb") {
        if (clip.thumbnail === filePath) clip.thumbnail = null;
        if (Array.isArray(clip.videos)) {
          for (const v of clip.videos) {
            if (v.thumb === filePath) v.thumb = null;
          }
        }
      } else if (assetType === "video") {
        clip.videos = (clip.videos || []).filter((v) => v.path !== filePath);
      } else if (assetType === "caption") {
        clip.captions = (clip.captions || []).filter((c) => c.path !== filePath);
        if (Array.isArray(clip.videos)) {
          for (const v of clip.videos) {
            if (v.captionPath === filePath) v.captionPath = null;
          }
        }
      }

      const jsonCommit = await writeClipsJson(
        cfg,
        db,
        sha,
        `Unlink ${assetType} asset ${filePath} from ${clipId}`
      );

      return jsonResponse(200, {
        ok: true,
        action: "deleteAsset",
        clipId,
        path: filePath,
        jsonCommitSha: jsonCommit.commit?.sha || null,
        clip
      });
    }

    return jsonResponse(400, { ok: false, error: `Unknown action: ${body.action}` });
  } catch (err) {
    return jsonResponse(500, { ok: false, error: err.message || String(err) });
  }
};
