(() => {
  "use strict";

  const LIFELINE_TEXT =
    "If you or someone you know is struggling or in crisis, call or text 988 or chat at 988lifeline.org — free, confidential, 24/7.";

  const state = {
    db: null,
    section: "batches",
    sync: {
      checked: false,
      live: false,
      configured: false,
      repo: null,
      branch: "main",
      apiBase: localStorage.getItem("rc_api_base") || ""
    },
    filters: {
      batch: "all",
      status: "all",
      episode: "all",
      speaker: "all",
      pattern: "all",
      minIg: 0,
      only988: false,
      onlyVideo: false,
      onlyPriority: false,
      sort: "priority_ig",
      search: ""
    },
    episodesSearch: "",
    scoresSort: "ig_desc",
    coverageMode: "top_views",
    coverageSearch: "",
    assetsMode: "with_assets",
    assetsSearch: "",
    activeAssetClipId: null,
    activeAssetTab: "media",
    activeVideoClipId: null,
    activeVideoIdx: 0
  };

  const SECTION_META = {
    batches: { title: "Clip Batches & Catalog", desc: "All scouted & edited clips across every batch with instant 1080p playback" },
    episodes: { title: "Scanned Episodes", desc: "Episode-by-episode clip breakdown with direct YouTube links" },
    scores: { title: "Scores & Performance", desc: "Predicted IG/YT vs. QA review scores vs. actual trial-reel results" },
    coverage: { title: "Episode Timeline Coverage", desc: "Visual timestamp windows pulled per episode + unscanned catalog" },
    assets: { title: "Asset Manager", desc: "View, replace, or remove videos, thumbnails, captions (.ass/.srt), and metadata" }
  };

  // --- Utilities ---
  function esc(str) {
    if (str === null || str === undefined) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtBytes(bytes) {
    if (!bytes || isNaN(bytes)) return "—";
    if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + " MB";
    if (bytes >= 1024) return (bytes / 1024).toFixed(0) + " KB";
    return bytes + " B";
  }

  function fmtViews(v) {
    if (v === null || v === undefined || v === 0) return "—";
    if (v >= 1000000) return (v / 1000000).toFixed(1) + "M";
    if (v >= 1000) return (v / 1000).toFixed(1) + "K";
    return String(v);
  }

  function fmtDuration(sec) {
    if (!sec || isNaN(sec)) return "—";
    const s = Math.round(sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return h + ":" + String(m).padStart(2, "0") + ":" + String(rem).padStart(2, "0");
    return m + ":" + String(rem).padStart(2, "0");
  }

  function statusClass(status) {
    const s = (status || "").toLowerCase();
    if (s.includes("approved (in drive)")) return "pill-green";
    if (s.includes("approved")) return "pill-blue";
    if (s.includes("rejected")) return "pill-red";
    if (s.includes("in qa") || s.includes("re-render")) return "pill-amber";
    if (s.includes("80+")) return "pill-purple";
    if (s.includes("paused") || s.includes("held")) return "pill-neutral";
    return "pill-neutral";
  }

  function segClass(status) {
    const s = (status || "").toLowerCase();
    if (s.includes("approved")) return "seg-approved";
    if (s.includes("rejected")) return "seg-rejected";
    if (s.includes("80+")) return "seg-queued80";
    if (s.includes("queued") || s.includes("in qa")) return "seg-queued";
    return "seg-other";
  }

  function apiUrl(fnName) {
    const base = (state.sync.apiBase || "").replace(/\/+$/, "");
    return base + "/.netlify/functions/" + fnName;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 3600);
  }

  function getClip(id) {
    return (state.db?.clips || []).find((c) => c.id === id) || null;
  }

  function isApproved(c) {
    return (c.status || "").toLowerCase().startsWith("approved");
  }

  function isScoutedQueue(c) {
    const s = (c.status || "").toLowerCase();
    return s.includes("queued") || s.includes("paused") || s.includes("held");
  }

  function buildHandoffText(c) {
    const lines = [
      "TITLE:",
      c.postTitle || c.hook || "",
      "",
      "CAPTION / DESCRIPTION:",
      c.postDesc || ""
    ];
    if (c.flag988 && !(c.postDesc || "").includes("988lifeline.org")) {
      lines.push("", LIFELINE_TEXT);
    }
    lines.push(
      "",
      "HASHTAGS:",
      c.postHashtags || "",
      "",
      "ON-SCREEN HOOK:",
      c.hook || ""
    );
    if (c.driveFiles && c.driveFiles.length) {
      lines.push("", "DRIVE LINKS:");
      for (const df of c.driveFiles) {
        lines.push("- " + df.label + ": " + df.url);
      }
    }
    return lines.join("\n");
  }

  function getPerformanceFlag(c) {
    const p = c.actualPerformance || {};
    const hasViews = p.views !== null && p.views !== undefined && p.views !== "";
    const hasRet = p.retentionPct !== null && p.retentionPct !== undefined && p.retentionPct !== "";
    const hasShares = p.shares !== null && p.shares !== undefined && p.shares !== "";
    if (!hasViews && !hasRet && !hasShares) return null;

    const views = hasViews ? Number(p.views) : null;
    const ret = hasRet ? Number(p.retentionPct) : null;
    const shares = hasShares ? Number(p.shares) : 0;

    // Composite actual score (0-100 scale) vs predicted IG score
    const viewScore = views !== null ? Math.min(100, Math.round((views / 6000) * 85)) : 0;
    const retScore = ret !== null ? Math.min(100, Math.round((ret / 50) * 90)) : 0;
    const shareBonus = Math.min(15, Math.round(shares / 10));
    const composite = Math.min(100, Math.max(viewScore, retScore) + shareBonus);

    if ((views !== null && views >= 5000) || (ret !== null && ret >= 45) || composite >= (c.ig || 80)) {
      return {
        code: "promote",
        label: "Promote to Main Page",
        pillClass: "pill-green",
        composite
      };
    }
    if ((ret !== null && ret < 30) || (views !== null && views < 1500 && shares < 25)) {
      return {
        code: "rehook",
        label: "Re-hook & Retest",
        pillClass: "pill-red",
        composite
      };
    }
    return {
      code: "monitor",
      label: "Monitoring",
      pillClass: "pill-blue",
      composite
    };
  }

  // --- Theme ---
  function initTheme() {
    const saved = localStorage.getItem("rc_theme") || "dark";
    document.documentElement.setAttribute("data-theme", saved);
    updateThemeLabel(saved);
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("rc_theme", next);
    updateThemeLabel(next);
  }

  function updateThemeLabel(theme) {
    const lbl = document.getElementById("themeToggleLabel");
    if (lbl) lbl.textContent = theme === "dark" ? "Light Mode" : "Dark Mode";
  }

  // --- Sync / Connection check ---
  async function checkSyncStatus() {
    const badge = document.getElementById("connectionBadge");
    const dot = document.getElementById("sidebarSyncDot");
    try {
      const res = await fetch(apiUrl("github-sync"), { method: "GET" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      state.sync.checked = true;
      state.sync.live = true;
      state.sync.configured = Boolean(data.configured);
      state.sync.repo = data.repo || null;
      state.sync.branch = data.branch || "main";
      if (data.configured) {
        badge.textContent = "Live Sync: " + data.repo;
        badge.className = "status-pill pill-green";
        dot.className = "sync-dot online";
      } else {
        badge.textContent = "Netlify Fn Ready (Set Env Vars)";
        badge.className = "status-pill pill-amber";
        dot.className = "sync-dot";
      }
    } catch {
      state.sync.checked = true;
      state.sync.live = false;
      state.sync.configured = false;
      badge.textContent = "Local Preview Mode";
      badge.className = "status-pill pill-neutral";
      dot.className = "sync-dot offline";
    }
  }

  // --- Export JSON ---
  function exportClipsJson() {
    if (!state.db) return;
    const blob = new Blob([JSON.stringify(state.db, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "clips.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("Exported updated clips.json");
  }

  // --- Navigation ---
  function setSection(sec) {
    if (!SECTION_META[sec]) sec = "batches";
    state.section = sec;
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.section === sec);
    });
    document.querySelectorAll(".view-section").forEach((el) => {
      el.classList.toggle("active", el.id === "view-" + sec);
    });
    document.getElementById("sectionTitle").textContent = SECTION_META[sec].title;
    closeMobileSidebar();
    renderActiveSection();
  }

  function closeMobileSidebar() {
    document.getElementById("sidebar").classList.remove("open");
    document.getElementById("sidebarBackdrop").classList.add("hidden");
  }

  // --- LIVE PIPELINE STRIP + KPIs + NAV COUNTS ---
  function renderChrome() {
    const clips = state.db.clips || [];
    const scanned = state.db.scannedEpisodes || [];
    const unscanned = state.db.unscannedEpisodes || [];
    const batches = [...new Set(clips.map((c) => c.batch))].sort();
    const batchRange = batches.length ? batches[0].replace("Batch ", "B") + "–" + batches[batches.length - 1].replace("Batch ", "B") : "";

    const picks80 = clips.filter((c) => c.ig >= 80).length;
    const inDriveClips = clips.filter((c) => (c.status || "").toLowerCase().includes("in drive"));
    const inDriveEdits = inDriveClips.reduce((acc, c) => acc + Math.max(1, (c.videos || []).length), 0);
    const inEditReview = clips.filter((c) => {
      const s = (c.status || "").toLowerCase();
      return s.includes("in qa") || s.includes("re-render") || s.includes("rejected") || s.includes("editing");
    }).length;
    const scouted80Ready = clips.filter((c) => c.ig >= 80 && isScoutedQueue(c)).length;
    const bankedTotal = inDriveEdits + scouted80Ready;
    const wksMin = (bankedTotal / 14).toFixed(1);
    const wksMax = (bankedTotal / 7).toFixed(1);

    const renderedCount = clips.filter((c) => (c.videos || []).length > 0).length;
    const longFormUnscanned = unscanned.filter((e) => e.isLongForm).length;
    const prioritizedCount = clips.filter((c) => c.priority).length;

    // Live Pipeline Strip
    const strip = document.getElementById("pipelineStrip");
    if (strip) {
      strip.innerHTML = `
        <div class="pipe-stat">
          <div class="pipe-label"><span class="pipe-dot green"></span>In Drive (Approved)</div>
          <div class="pipe-val">${inDriveClips.length} clips · ${inDriveEdits} edits</div>
          <div class="pipe-sub">Ready for Kade's Trial Reels</div>
        </div>
        <div class="pipe-stat">
          <div class="pipe-label"><span class="pipe-dot amber"></span>In Editing / Review</div>
          <div class="pipe-val">${inEditReview}</div>
          <div class="pipe-sub">${prioritizedCount ? prioritizedCount + " flagged Render Next ★" : "QA queue clear"}</div>
        </div>
        <div class="pipe-stat">
          <div class="pipe-label"><span class="pipe-dot purple"></span>Scouted 80+ Ready to Edit</div>
          <div class="pipe-val">${scouted80Ready}</div>
          <div class="pipe-sub">High-conviction IG 80+ picks</div>
        </div>
        <div class="pipe-stat" title="${bankedTotal} total banked reels (${inDriveEdits} approved edits + ${scouted80Ready} scouted 80+ picks) at 1–2 reels/day">
          <div class="pipe-label"><span class="pipe-dot accent"></span>Weeks of Reels Banked</div>
          <div class="pipe-val">${wksMin}–${wksMax} wks</div>
          <div class="pipe-sub">${bankedTotal} reels @ 1–2/day</div>
        </div>
      `;
    }

    document.getElementById("navCountBatches").textContent = String(clips.length);
    document.getElementById("navCountEpisodes").textContent = String(scanned.length);
    document.getElementById("navCountScores").textContent = picks80 + " (80+)";
    document.getElementById("navCountCoverage").textContent = scanned.length + "/" + (scanned.length + unscanned.length);
    document.getElementById("navCountAssets").textContent = String(renderedCount);

    const updated = state.db.meta?.updatedAt ? new Date(state.db.meta.updatedAt).toLocaleString("en-US", {
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit"
    }) : "Dec 17, 2026";
    document.getElementById("pageSubtitle").textContent =
      (state.db.meta?.host || "Tyler Hall") + " · " + (state.db.meta?.podcast || "The Rollercoaster Podcast") + " · Updated " + updated;

    if (state.db.meta?.policyNote) {
      document.getElementById("sidebarPolicyText").textContent = state.db.meta.policyNote;
    }
    if (state.db.meta?.driveFolderUrl) {
      document.getElementById("sidebarDriveLink").href = state.db.meta.driveFolderUrl;
    }

    const kpiHtml = [
      { label: "Clips Scouted", val: clips.length, sub: batches.length + " batches (" + batchRange + ")" },
      { label: "80+ IG Picks", val: picks80, sub: Math.round((picks80 / Math.max(1, clips.length)) * 100) + "% of catalog" },
      { label: "Approved in Drive", val: inDriveClips.length + " clips", sub: inDriveEdits + " 1080p edits uploaded" },
      { label: "Episodes Mined", val: scanned.length, sub: unscanned.length + " unscanned (" + longFormUnscanned + " ≥20m)" },
      { label: "988 Flagged", val: clips.filter((c) => c.flag988).length, sub: "Auto-includes Lifeline note" },
      { label: "Posted", val: state.db.meta?.totalPosted ?? 0, sub: "Auto-uploads to Drive on QA pass" }
    ].map((k) => `
      <div class="kpi-card">
        <div class="kpi-label">${esc(k.label)}</div>
        <div class="kpi-value">${esc(k.val)}</div>
        <div class="kpi-sub">${esc(k.sub)}</div>
      </div>
    `).join("");
    document.getElementById("kpiGrid").innerHTML = kpiHtml;
  }

  function renderActiveSection() {
    if (!state.db) return;
    renderChrome();
    if (state.section === "batches") renderBatchesView();
    else if (state.section === "episodes") renderEpisodesView();
    else if (state.section === "scores") renderScoresView();
    else if (state.section === "coverage") renderCoverageView();
    else if (state.section === "assets") renderAssetsView();
  }

  // --- SECTION 1: BATCHES & CLIP CATALOG ---
  function getFilteredClips() {
    const f = state.filters;
    const q = f.search.trim().toLowerCase();
    const list = (state.db.clips || []).filter((c) => {
      if (f.batch !== "all" && c.batch !== f.batch) return false;
      if (f.status !== "all" && c.status !== f.status) return false;
      if (f.episode !== "all" && c.episodeId !== f.episode) return false;
      if (f.speaker !== "all" && c.speaker !== f.speaker) return false;
      if (f.pattern !== "all" && c.pattern !== f.pattern) return false;
      if (f.minIg > 0 && c.ig < f.minIg) return false;
      if (f.only988 && !c.flag988) return false;
      if (f.onlyVideo && !(c.videos && c.videos.length > 0)) return false;
      if (f.onlyPriority && !c.priority) return false;
      if (q) {
        const hay = [c.id, c.batch, c.episode, c.speaker, c.hook, c.quote, c.postTitle, c.postHashtags, c.patternFull, c.status]
          .join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (f.sort === "priority_ig") {
        const pa = a.priority ? 1 : 0;
        const pb = b.priority ? 1 : 0;
        if (pb !== pa) return pb - pa;
        return b.ig - a.ig || b.yt - a.yt;
      }
      if (f.sort === "ig_desc") return b.ig - a.ig || b.yt - a.yt;
      if (f.sort === "yt_desc") return b.yt - a.yt || b.ig - a.ig;
      if (f.sort === "qa_desc") return (b.qaScore ?? -1) - (a.qaScore ?? -1) || b.ig - a.ig;
      if (f.sort === "dur_asc") return a.duration - b.duration;
      if (f.sort === "dur_desc") return b.duration - a.duration;
      return a.id.localeCompare(b.id);
    });
    return list;
  }

  function renderClipCard(c) {
    const hasVideo = c.videos && c.videos.length > 0;
    const isRejected = (c.status || "").toLowerCase().includes("rejected");
    const approved = isApproved(c);
    const scouted = isScoutedQueue(c);
    const perf = c.actualPerformance || {};
    const perfFlag = getPerformanceFlag(c);
    const hasActuals = perfFlag !== null || Boolean(perf.postedDate);

    const thumbHtml = c.thumbnail ? `
      <div class="clip-mini-thumb" data-play-clip="${esc(c.id)}" data-play-idx="0" title="Play 1080p rendered reel">
        <img src="${esc(c.thumbnail)}" alt="${esc(c.id)} frame 0" loading="lazy" />
        ${hasVideo ? '<div class="play-overlay"><div class="play-circle"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg></div></div>' : ""}
      </div>
    ` : "";

    const playBtns = hasVideo ? c.videos.map((v, idx) => `
      <button class="btn btn-primary btn-xs" data-play-clip="${esc(c.id)}" data-play-idx="${idx}">
        ▶ Play ${esc(v.version)}
      </button>
    `).join("") : "";

    const handoffBoxHtml = approved ? `
      <div class="handoff-box">
        <div class="handoff-head">
          <span class="handoff-title">Kade Handoff Package</span>
          ${c.flag988 ? '<span class="status-pill pill-red">Includes 988 Lifeline Note</span>' : ""}
        </div>
        <div class="handoff-actions">
          ${(c.driveFiles || []).map((df) => `
            <a href="${esc(df.url)}" target="_blank" rel="noopener" class="btn btn-secondary btn-xs">Open in Drive (${esc(df.label)}) ↗</a>
          `).join("")}
          <button type="button" class="btn btn-primary btn-xs" data-copy-handoff="${esc(c.id)}">Copy Handoff Package</button>
        </div>
      </div>
    ` : "";

    const perfBoxHtml = (approved || hasActuals) ? `
      <details class="perf-box">
        <summary>
          <span>Trial Reel Performance ${hasActuals ? "(Logged)" : "(Log Actuals)"}</span>
          ${perfFlag ? `<span class="status-pill ${perfFlag.pillClass}">${esc(perfFlag.label)}</span>` : '<span class="text-muted" style="font-size:11.5px;">Predicted IG ' + c.ig + ' · Not logged</span>'}
        </summary>
        <form class="inline-perf-form" data-inline-perf="${esc(c.id)}">
          <div class="perf-inline-grid">
            <div>
              <label>Posted Date</label>
              <input type="date" name="postedDate" value="${esc(perf.postedDate || "")}" />
            </div>
            <div>
              <label>Views</label>
              <input type="number" min="0" name="views" value="${perf.views ?? ""}" placeholder="e.g. 6400" />
            </div>
            <div>
              <label>Retention %</label>
              <input type="number" min="0" max="200" step="0.1" name="retentionPct" value="${perf.retentionPct ?? ""}" placeholder="e.g. 48.5" />
            </div>
            <div>
              <label>Shares</label>
              <input type="number" min="0" name="shares" value="${perf.shares ?? ""}" placeholder="e.g. 120" />
            </div>
          </div>
          <div class="perf-summary-row">
            <button type="submit" class="btn btn-secondary btn-xs">Save Performance</button>
            <span class="text-muted">Pred IG <strong>${c.ig}</strong> vs. Actual: ${perfFlag ? `<strong>${esc(perfFlag.label)}</strong> (score ${perfFlag.composite})` : "enter views/retention to compute"}</span>
          </div>
        </form>
      </details>
    ` : "";

    const priorityBtnHtml = scouted ? `
      <button class="btn btn-priority btn-xs ${c.priority ? "is-active" : ""}" data-prioritize-clip="${esc(c.id)}">
        ${c.priority ? "★ Priority — Render Next" : "☆ Render Next"}
      </button>
    ` : "";

    return `
      <article class="clip-card ${isRejected ? "is-rejected" : ""} ${c.priority ? "is-priority" : ""}" data-clip-id="${esc(c.id)}">
        <div class="clip-card-top">
          ${thumbHtml}
          <div class="clip-head-info">
            <div class="clip-badges">
              <span class="clip-id">${esc(c.id)}</span>
              <span class="status-pill pill-neutral">${esc(c.batch)}</span>
              <span class="status-pill ${statusClass(c.status)}">${esc(c.status)}</span>
              ${c.priority ? '<span class="status-pill pill-amber">★ Render Next</span>' : ""}
              ${c.qaScore !== null && c.qaScore !== undefined ? `<span class="score-chip qa">QA ${esc(c.qaScore)}/100</span>` : ""}
              ${c.flag988 ? '<span class="status-pill pill-red">988 Lifeline</span>' : ""}
              ${perfFlag ? `<span class="status-pill ${perfFlag.pillClass}">${esc(perfFlag.label)}</span>` : ""}
            </div>
            <h3 class="clip-hook">${esc(c.hook)}</h3>
            <div class="clip-episode-line">
              <a href="${esc(c.episodeUrl)}" target="_blank" rel="noopener">${esc(c.episode)} ↗</a>
              <span>·</span>
              <a href="${esc(c.startLink)}" target="_blank" rel="noopener" class="mono">@${esc(c.start)}–${esc(c.end)} (${esc(c.duration)}s) ↗</a>
            </div>
          </div>
        </div>

        <div class="clip-meta-strip">
          <span><strong>${esc(c.speaker)}</strong></span>
          <span class="score-chip ${c.ig >= 85 ? "high" : c.ig >= 80 ? "mid" : ""}">IG ${esc(c.ig)}</span>
          <span class="score-chip">YT ${esc(c.yt)}</span>
          <span class="status-pill pill-neutral" title="${esc(c.patternFull)}">${esc(c.pattern)}</span>
          ${perf.views !== null && perf.views !== undefined ? `<span class="score-chip high">${fmtViews(perf.views)} views</span>` : ""}
          ${perf.retentionPct !== null && perf.retentionPct !== undefined ? `<span class="score-chip">${perf.retentionPct}% ret</span>` : ""}
        </div>

        <blockquote class="clip-quote" title="Click to expand" data-toggle-quote>${esc(c.quote)}</blockquote>

        ${c.qaNote ? `<div class="clip-qa-note"><strong>QA / Note:</strong> ${esc(c.qaNote)}</div>` : ""}

        ${handoffBoxHtml}
        ${perfBoxHtml}

        <details class="social-box">
          <summary>
            <span>Social Post Package (Title, Description &amp; Hashtags)</span>
            <button type="button" class="btn btn-ghost btn-xs" data-copy-post="${esc(c.id)}">Copy Post</button>
          </summary>
          <div class="social-content">
            <div>
              <div class="social-field-label">Title</div>
              <div>${esc(c.postTitle)}</div>
            </div>
            <div>
              <div class="social-field-label">Description</div>
              <p class="social-desc">${esc(c.postDesc)}</p>
            </div>
            <div>
              <div class="social-field-label">Hashtags</div>
              <div class="social-tags">${esc(c.postHashtags)}</div>
            </div>
          </div>
        </details>

        <div class="clip-card-footer">
          <div class="clip-footer-left">
            ${playBtns}
            ${priorityBtnHtml}
          </div>
          <div class="clip-footer-right">
            <button class="btn btn-ghost btn-xs" data-manage-clip="${esc(c.id)}">Assets &amp; Edit</button>
            <button class="btn btn-danger-outline btn-xs" data-unapprove-clip="${esc(c.id)}">Unapprove</button>
          </div>
        </div>
      </article>
    `;
  }

  function renderBatchesView() {
    const el = document.getElementById("view-batches");
    const clips = state.db.clips || [];
    const renderedClips = clips.filter((c) => c.videos && c.videos.length > 0);
    const batches = [...new Set(clips.map((c) => c.batch))].sort();
    const statuses = [...new Set(clips.map((c) => c.status))];
    const speakers = [...new Set(clips.map((c) => c.speaker))].sort();
    const patterns = [...new Set(clips.map((c) => c.pattern))].sort();
    const episodes = state.db.scannedEpisodes || [];

    const filtered = getFilteredClips();

    // Showcase strip
    const showcaseHtml = renderedClips.map((c) => {
      const primary = c.videos[0];
      const btns = c.videos.map((v, idx) => `
        <button class="btn btn-primary btn-xs" data-play-clip="${esc(c.id)}" data-play-idx="${idx}">▶ ${esc(v.version)}</button>
      `).join("");
      const firstDrive = (c.driveFiles || [])[0];
      return `
        <div class="showcase-card">
          <div class="thumb-wrap" data-play-clip="${esc(c.id)}" data-play-idx="0">
            <img src="${esc(c.thumbnail || primary.thumb || "")}" alt="${esc(c.id)} preview" loading="lazy" />
            <div class="play-overlay">
              <div class="play-circle">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
              </div>
            </div>
            <div class="thumb-top-badges">
              <span class="status-pill ${statusClass(c.status)}">${esc(c.status)}</span>
              ${c.qaScore ? `<span class="score-chip qa">QA ${c.qaScore}</span>` : ""}
            </div>
            <div class="thumb-bottom-bar">
              <span>${esc(c.id)}</span>
              <span>${esc(primary.resolution || "1080x1920")} · ${esc(primary.durationSec || c.duration)}s</span>
            </div>
          </div>
          <div class="showcase-body">
            <div class="showcase-hook">${esc(c.hook)}</div>
            <div class="showcase-meta">${esc(c.speaker)} · IG ${c.ig} / YT ${c.yt}${c.flag988 ? " · 988" : ""}</div>
            <div class="showcase-actions">
              ${btns}
              ${firstDrive ? `<a href="${esc(firstDrive.url)}" target="_blank" rel="noopener" class="btn btn-secondary btn-xs">Drive ↗</a>` : ""}
              <button class="btn btn-ghost btn-xs" data-copy-handoff="${esc(c.id)}">Copy Handoff</button>
            </div>
          </div>
        </div>
      `;
    }).join("");

    // Batch summary pills
    const batchPillsHtml = [
      `<button class="batch-pill ${state.filters.batch === "all" ? "active" : ""}" data-batch-pill="all">All Batches <span class="sub">${clips.length}</span></button>`,
      ...batches.map((b) => {
        const bClips = clips.filter((c) => c.batch === b);
        const topIg = Math.max(...bClips.map((c) => c.ig));
        return `<button class="batch-pill ${state.filters.batch === b ? "active" : ""}" data-batch-pill="${esc(b)}">${esc(b)} <span class="sub">${bClips.length} · top IG ${topIg}</span></button>`;
      })
    ].join("");

    el.innerHTML = `
      <div class="section-block">
        <div class="section-head">
          <div>
            <h2>Approved &amp; In Drive Reels (${renderedClips.length} clips · ${renderedClips.reduce((a, c) => a + c.videos.length, 0)} 1080p edits)</h2>
            <p>Click any thumbnail or Play button for full 1080x1920 playback + Version History, or copy Kade's handoff bundle in one click.</p>
          </div>
        </div>
        <div class="showcase-grid">${showcaseHtml}</div>
      </div>

      <div class="section-block">
        <div class="section-head">
          <div>
            <h2>Clip Catalog</h2>
            <p>Showing <strong>${filtered.length}</strong> of ${clips.length} scouted clips across ${batches.length} batches</p>
          </div>
          <button id="resetFiltersBtn" class="btn btn-ghost btn-sm">Reset Filters</button>
        </div>

        <div class="batch-strip">${batchPillsHtml}</div>

        <div class="filter-bar">
          <div class="filter-row">
            <div>
              <label class="field-label-sm" for="fSearch">Search</label>
              <input id="fSearch" type="search" value="${esc(state.filters.search)}" placeholder="ID, hook, quote, speaker, hashtag…" />
            </div>
            <div>
              <label class="field-label-sm" for="fStatus">Approval Status</label>
              <select id="fStatus">
                <option value="all">All Statuses</option>
                ${statuses.map((s) => `<option value="${esc(s)}" ${state.filters.status === s ? "selected" : ""}>${esc(s)}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label-sm" for="fEpisode">Episode</label>
              <select id="fEpisode">
                <option value="all">All ${episodes.length} Scanned Episodes</option>
                ${episodes.map((ep) => `<option value="${esc(ep.id)}" ${state.filters.episode === ep.id ? "selected" : ""}>${esc(ep.guest)} — ${esc(ep.title.slice(0, 38))}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label-sm" for="fSpeaker">Speaker</label>
              <select id="fSpeaker">
                <option value="all">All Speakers</option>
                ${speakers.map((s) => `<option value="${esc(s)}" ${state.filters.speaker === s ? "selected" : ""}>${esc(s)}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label-sm" for="fPattern">Pattern</label>
              <select id="fPattern">
                <option value="all">All Patterns</option>
                ${patterns.map((p) => `<option value="${esc(p)}" ${state.filters.pattern === p ? "selected" : ""}>${esc(p)}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label-sm" for="fMinIg">Min IG Score</label>
              <select id="fMinIg">
                ${[0, 75, 80, 85, 88, 90].map((v) => `<option value="${v}" ${state.filters.minIg === v ? "selected" : ""}>${v === 0 ? "Any IG Score" : v + "+ IG"}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label-sm" for="fSort">Sort By</label>
              <select id="fSort">
                <option value="priority_ig" ${state.filters.sort === "priority_ig" ? "selected" : ""}>Priority First, then IG</option>
                <option value="ig_desc" ${state.filters.sort === "ig_desc" ? "selected" : ""}>Predicted IG (High → Low)</option>
                <option value="yt_desc" ${state.filters.sort === "yt_desc" ? "selected" : ""}>Predicted YT (High → Low)</option>
                <option value="qa_desc" ${state.filters.sort === "qa_desc" ? "selected" : ""}>QA Score (High → Low)</option>
                <option value="id_asc" ${state.filters.sort === "id_asc" ? "selected" : ""}>Batch / Clip ID</option>
                <option value="dur_asc" ${state.filters.sort === "dur_asc" ? "selected" : ""}>Duration (Shortest)</option>
                <option value="dur_desc" ${state.filters.sort === "dur_desc" ? "selected" : ""}>Duration (Longest)</option>
              </select>
            </div>
          </div>
          <div class="filter-row-bottom">
            <div class="filter-toggles">
              <label class="toggle-label"><input type="checkbox" id="fOnlyVideo" ${state.filters.onlyVideo ? "checked" : ""} /> Has Video Preview</label>
              <label class="toggle-label"><input type="checkbox" id="fOnlyPriority" ${state.filters.onlyPriority ? "checked" : ""} /> ★ Priority (Render Next)</label>
              <label class="toggle-label"><input type="checkbox" id="fOnly988" ${state.filters.only988 ? "checked" : ""} /> 988 Lifeline Flagged</label>
            </div>
            <div class="text-muted" style="font-size:12px;">${filtered.length} matching clips</div>
          </div>
        </div>

        <div class="clips-list">
          ${filtered.length ? filtered.map(renderClipCard).join("") : '<div class="panel-card text-muted">No clips match your current filters.</div>'}
        </div>
      </div>
    `;

    // Bind filter controls
    el.querySelectorAll("[data-batch-pill]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.filters.batch = btn.dataset.batchPill;
        renderBatchesView();
      });
    });
    const bindVal = (id, key, isNum) => {
      const node = document.getElementById(id);
      if (!node) return;
      node.addEventListener(id === "fSearch" ? "input" : "change", () => {
        state.filters[key] = isNum ? Number(node.value) : node.value;
        renderBatchesView();
        if (id === "fSearch") {
          const next = document.getElementById("fSearch");
          if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
        }
      });
    };
    bindVal("fSearch", "search", false);
    bindVal("fStatus", "status", false);
    bindVal("fEpisode", "episode", false);
    bindVal("fSpeaker", "speaker", false);
    bindVal("fPattern", "pattern", false);
    bindVal("fMinIg", "minIg", true);
    bindVal("fSort", "sort", false);

    document.getElementById("fOnlyVideo")?.addEventListener("change", (e) => {
      state.filters.onlyVideo = e.target.checked;
      renderBatchesView();
    });
    document.getElementById("fOnlyPriority")?.addEventListener("change", (e) => {
      state.filters.onlyPriority = e.target.checked;
      renderBatchesView();
    });
    document.getElementById("fOnly988")?.addEventListener("change", (e) => {
      state.filters.only988 = e.target.checked;
      renderBatchesView();
    });
    document.getElementById("resetFiltersBtn")?.addEventListener("click", () => {
      state.filters = { batch: "all", status: "all", episode: "all", speaker: "all", pattern: "all", minIg: 0, only988: false, onlyVideo: false, onlyPriority: false, sort: "priority_ig", search: "" };
      renderBatchesView();
    });
  }

  // --- SECTION 2: EPISODES ---
  function renderEpisodesView() {
    const el = document.getElementById("view-episodes");
    const q = state.episodesSearch.trim().toLowerCase();
    const episodes = (state.db.scannedEpisodes || []).filter((ep) => {
      if (!q) return true;
      return (ep.title + " " + ep.guest + " " + ep.id + " " + (ep.batches || []).join(" ")).toLowerCase().includes(q);
    });

    const cards = episodes.map((ep) => {
      const epClips = (state.db.clips || []).filter((c) => c.episodeId === ep.id);
      const rows = epClips.map((c) => `
        <tr>
          <td class="mono"><strong>${esc(c.id)}</strong>${c.priority ? ' <span title="Render Next">★</span>' : ""}</td>
          <td><span class="status-pill ${statusClass(c.status)}">${esc(c.status)}</span></td>
          <td><a href="${esc(c.startLink)}" target="_blank" rel="noopener" class="mono">${esc(c.start)}–${esc(c.end)} (${c.duration}s) ↗</a></td>
          <td>${esc(c.hook)}</td>
          <td class="mono">IG ${c.ig} / YT ${c.yt}${c.qaScore ? " / QA " + c.qaScore : ""}</td>
          <td>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${c.videos?.length ? `<button class="btn btn-primary btn-xs" data-play-clip="${esc(c.id)}" data-play-idx="0">▶ Play</button>` : ""}
              ${isScoutedQueue(c) ? `<button class="btn btn-priority btn-xs ${c.priority ? "is-active" : ""}" data-prioritize-clip="${esc(c.id)}">${c.priority ? "★ Priority" : "☆ Next"}</button>` : ""}
              <button class="btn btn-ghost btn-xs" data-manage-clip="${esc(c.id)}">Manage</button>
              <button class="btn btn-danger-outline btn-xs" data-unapprove-clip="${esc(c.id)}">Unapprove</button>
            </div>
          </td>
        </tr>
      `).join("");

      return `
        <div class="episode-card">
          <div class="episode-card-head">
            <div>
              <h3 class="episode-title"><a href="${esc(ep.url)}" target="_blank" rel="noopener">${esc(ep.title)} ↗</a></h3>
              <div class="episode-meta">
                <span><strong>Guest:</strong> ${esc(ep.guest)}</span>
                <span><strong>Views:</strong> ${fmtViews(ep.views)}</span>
                <span><strong>Duration:</strong> ${fmtDuration(ep.durationSec)}</span>
                ${ep.date ? `<span><strong>Date:</strong> ${esc(ep.date)}</span>` : ""}
                <span><strong>Batches:</strong> ${esc((ep.batches || []).join(", "))}</span>
              </div>
            </div>
            <span class="status-pill pill-purple">${epClips.length} clip${epClips.length === 1 ? "" : "s"} pulled</span>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>ID</th><th>Status</th><th>Window</th><th>Hook</th><th>Scores</th><th>Actions</th></tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        </div>
      `;
    }).join("");

    el.innerHTML = `
      <div class="section-head">
        <div>
          <h2>Scanned Episodes (${episodes.length} of ${(state.db.scannedEpisodes || []).length})</h2>
          <p>Every podcast episode mined so far with its extracted clip list, timestamps, and playback actions.</p>
        </div>
        <div style="min-width:260px;">
          <input id="epSearchInput" type="search" value="${esc(state.episodesSearch)}" placeholder="Filter episodes by guest, title, batch…" />
        </div>
      </div>
      ${cards || '<div class="panel-card text-muted">No matching episodes.</div>'}
    `;

    const inp = document.getElementById("epSearchInput");
    inp?.addEventListener("input", () => {
      state.episodesSearch = inp.value;
      renderEpisodesView();
      const n = document.getElementById("epSearchInput");
      if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); }
    });
  }

  // --- SECTION 3: SCORES & PERFORMANCE ---
  function renderScoresView() {
    const el = document.getElementById("view-scores");
    const clips = state.db.clips || [];

    const buckets = [
      { label: "90+ IG", count: clips.filter((c) => c.ig >= 90).length },
      { label: "85–89 IG", count: clips.filter((c) => c.ig >= 85 && c.ig <= 89).length },
      { label: "80–84 IG", count: clips.filter((c) => c.ig >= 80 && c.ig <= 84).length },
      { label: "75–79 IG", count: clips.filter((c) => c.ig >= 75 && c.ig <= 79).length },
      { label: "<75 IG", count: clips.filter((c) => c.ig < 75).length }
    ];
    const maxBucket = Math.max(1, ...buckets.map((b) => b.count));

    const patMap = {};
    for (const c of clips) patMap[c.pattern] = (patMap[c.pattern] || 0) + 1;
    const patEntries = Object.entries(patMap).sort((a, b) => b[1] - a[1]);
    const maxPat = Math.max(1, ...patEntries.map((x) => x[1]));

    const qaReviewed = clips.filter((c) => c.qaScore !== null && c.qaScore !== undefined);
    const promoteCount = clips.filter((c) => getPerformanceFlag(c)?.code === "promote").length;
    const rehookCount = clips.filter((c) => getPerformanceFlag(c)?.code === "rehook").length;

    const sorted = [...clips].sort((a, b) => {
      if (state.scoresSort === "qa_desc") return (b.qaScore ?? -1) - (a.qaScore ?? -1) || b.ig - a.ig;
      if (state.scoresSort === "yt_desc") return b.yt - a.yt || b.ig - a.ig;
      if (state.scoresSort === "views_desc") return (b.actualPerformance?.views ?? -1) - (a.actualPerformance?.views ?? -1) || b.ig - a.ig;
      return b.ig - a.ig || b.yt - a.yt;
    });

    el.innerHTML = `
      <div class="scores-grid">
        <div class="panel-card">
          <h3>Predicted IG Score Distribution</h3>
          ${buckets.map((b) => `
            <div class="bar-row">
              <div class="bar-label">${b.label}</div>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.round((b.count / maxBucket) * 100)}%"></div></div>
              <div class="bar-val">${b.count}</div>
            </div>
          `).join("")}
        </div>
        <div class="panel-card">
          <h3>Clip Patterns (P2–P8)</h3>
          ${patEntries.map(([pat, cnt]) => `
            <div class="bar-row">
              <div class="bar-label">${esc(pat)}</div>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.round((cnt / maxPat) * 100)}%;background:var(--blue)"></div></div>
              <div class="bar-val">${cnt}</div>
            </div>
          `).join("")}
        </div>
        <div class="panel-card">
          <h3>QA Reviewed &amp; Trial-Reel Flags</h3>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            <span class="status-pill pill-green">Promote to Main Page: ${promoteCount}</span>
            <span class="status-pill pill-red">Re-hook &amp; Retest: ${rehookCount}</span>
          </div>
          ${qaReviewed.map((c) => `
            <div class="bar-row">
              <div class="bar-label mono">${esc(c.id)}</div>
              <div style="flex:1;font-size:12px;color:var(--text-muted);">Pred IG <strong>${c.ig}</strong> · YT <strong>${c.yt}</strong></div>
              <span class="score-chip qa">QA ${c.qaScore}/100</span>
            </div>
          `).join("")}
        </div>
      </div>

      <div class="section-head">
        <div>
          <h2>Predicted vs. Actual Scoreboard (${clips.length} clips)</h2>
          <p>Log Trial Reel views, retention %, and shares to trigger automatic <strong>Promote to Main Page</strong> or <strong>Re-hook &amp; Retest</strong> flags.</p>
        </div>
        <select id="scoresSortSel" style="width:auto;min-width:210px;">
          <option value="ig_desc" ${state.scoresSort === "ig_desc" ? "selected" : ""}>Sort: Predicted IG</option>
          <option value="yt_desc" ${state.scoresSort === "yt_desc" ? "selected" : ""}>Sort: Predicted YT</option>
          <option value="qa_desc" ${state.scoresSort === "qa_desc" ? "selected" : ""}>Sort: QA Score</option>
          <option value="views_desc" ${state.scoresSort === "views_desc" ? "selected" : ""}>Sort: Actual Views</option>
        </select>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th><th>Clip</th><th>Batch</th><th>Speaker</th>
              <th>Pred IG</th><th>Pred YT</th><th>QA</th><th>Status</th>
              <th>Views</th><th>Retention</th><th>Shares</th><th>Recommendation</th><th>Action</th>
            </tr>
          </thead>
          <tbody>
            ${sorted.map((c, idx) => {
              const p = c.actualPerformance || {};
              const flag = getPerformanceFlag(c);
              return `
                <tr>
                  <td class="mono text-muted">${idx + 1}</td>
                  <td class="mono"><strong>${esc(c.id)}</strong></td>
                  <td>${esc(c.batch)}</td>
                  <td>${esc(c.speaker)}</td>
                  <td><span class="score-chip ${c.ig >= 85 ? "high" : c.ig >= 80 ? "mid" : ""}">${c.ig}</span></td>
                  <td class="mono">${c.yt}</td>
                  <td>${c.qaScore !== null && c.qaScore !== undefined ? `<span class="score-chip qa">${c.qaScore}</span>` : '<span class="text-muted">—</span>'}</td>
                  <td><span class="status-pill ${statusClass(c.status)}">${esc(c.status)}</span></td>
                  <td class="mono">${p.views !== null && p.views !== undefined ? fmtViews(p.views) : "—"}</td>
                  <td class="mono">${p.retentionPct !== null && p.retentionPct !== undefined ? p.retentionPct + "%" : "—"}</td>
                  <td class="mono">${p.shares !== null && p.shares !== undefined ? p.shares : "—"}</td>
                  <td>${flag ? `<span class="status-pill ${flag.pillClass}">${esc(flag.label)}</span>` : '<span class="text-muted">—</span>'}</td>
                  <td>
                    <button class="btn btn-ghost btn-xs" data-manage-clip="${esc(c.id)}" data-manage-tab="performance">Log Actuals</button>
                  </td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      </div>
    `;

    document.getElementById("scoresSortSel")?.addEventListener("change", (e) => {
      state.scoresSort = e.target.value;
      renderScoresView();
    });
  }

  // --- SECTION 4: COVERAGE TIMELINE & UNSCANNED ---
  function renderCoverageView() {
    const el = document.getElementById("view-coverage");
    const scanned = state.db.scannedEpisodes || [];
    const unscanned = state.db.unscannedEpisodes || [];

    const timelineCards = scanned.map((ep) => {
      const dur = Math.max(1, ep.durationSec || 3600);
      const segs = (ep.windows || []).map((w) => {
        const left = Math.min(98, Math.max(0, (w.startSec / dur) * 100));
        const width = Math.max(1.2, ((w.endSec - w.startSec) / dur) * 100);
        const startUrl = ep.url + "&t=" + w.startSec + "s";
        return `<a class="timeline-seg ${segClass(w.status)}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%" href="${esc(startUrl)}" target="_blank" rel="noopener" title="${esc(w.id)} · ${esc(w.start)}–${esc(w.end)} · IG ${w.ig} · ${esc(w.status)}"></a>`;
      }).join("");

      const chips = (ep.windows || []).map((w) => {
        const startUrl = ep.url + "&t=" + w.startSec + "s";
        return `<a class="window-chip" href="${esc(startUrl)}" target="_blank" rel="noopener"><span class="mono"><strong>${esc(w.id)}</strong> ${esc(w.start)}–${esc(w.end)}</span> <span class="score-chip">IG ${w.ig}</span></a>`;
      }).join("");

      return `
        <div class="episode-card">
          <div class="episode-card-head">
            <div>
              <h3 class="episode-title"><a href="${esc(ep.url)}" target="_blank" rel="noopener">${esc(ep.title)} ↗</a></h3>
              <div class="episode-meta">
                <span>${esc(ep.guest)}</span>
                <span>Views: ${fmtViews(ep.views)}</span>
                <span>Length: ${fmtDuration(ep.durationSec)}</span>
                <span>${esc((ep.batches || []).join(", "))}</span>
              </div>
            </div>
            <span class="status-pill pill-blue">${(ep.windows || []).length} window${(ep.windows || []).length === 1 ? "" : "s"}</span>
          </div>
          <div class="timeline-track">${segs}</div>
          <div class="timeline-labels">
            <span>0:00</span>
            <span>${fmtDuration(dur * 0.25)}</span>
            <span>${fmtDuration(dur * 0.5)}</span>
            <span>${fmtDuration(dur * 0.75)}</span>
            <span>${fmtDuration(dur)}</span>
          </div>
          <div class="window-chips">${chips}</div>
        </div>
      `;
    }).join("");

    const q = state.coverageSearch.trim().toLowerCase();
    let uList = unscanned.filter((e) => !q || (e.title + " " + e.id).toLowerCase().includes(q));
    if (state.coverageMode === "top_views") {
      uList = uList.filter((e) => e.views !== null && e.views !== undefined).sort((a, b) => b.views - a.views);
    } else if (state.coverageMode === "recent") {
      uList = [...uList].sort((a, b) => (a.recentRank || 9999) - (b.recentRank || 9999)).slice(0, 50);
    } else if (state.coverageMode === "long_form") {
      uList = uList.filter((e) => e.isLongForm);
    }

    el.innerHTML = `
      <div class="section-block">
        <div class="section-head">
          <div>
            <h2>Scanned Episode Timestamp Timelines (${scanned.length} episodes)</h2>
            <p>Green = Approved · Orange = Queued 80+ · Blue = Queued/In QA · Red = Rejected. Click any bar to jump to that YouTube timestamp.</p>
          </div>
        </div>
        ${timelineCards}
      </div>

      <div class="section-block">
        <div class="section-head">
          <div>
            <h2>Unscanned Episodes from Catalog (${unscanned.length} total · ${unscanned.filter((e) => e.isLongForm).length} long-form ≥20m)</h2>
            <p>Showing <strong>${uList.length}</strong> episodes from <code>list-videos.txt</code> not yet mined.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <input id="covSearch" type="search" style="width:220px;" value="${esc(state.coverageSearch)}" placeholder="Search unscanned…" />
            <select id="covMode" style="width:auto;">
              <option value="top_views" ${state.coverageMode === "top_views" ? "selected" : ""}>Top by Known Views</option>
              <option value="recent" ${state.coverageMode === "recent" ? "selected" : ""}>Most Recent (Top 50)</option>
              <option value="long_form" ${state.coverageMode === "long_form" ? "selected" : ""}>Long-form ≥20m (${unscanned.filter((e) => e.isLongForm).length})</option>
              <option value="all" ${state.coverageMode === "all" ? "selected" : ""}>All Unscanned (${unscanned.length})</option>
            </select>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Rank</th><th>Episode Title</th><th>Length</th><th>Views</th><th>Date</th><th>YouTube</th></tr>
            </thead>
            <tbody>
              ${uList.map((e) => `
                <tr>
                  <td class="mono text-muted">#${esc(e.recentRank)}</td>
                  <td>${esc(e.title)}</td>
                  <td class="mono">${fmtDuration(e.durationSec)}</td>
                  <td class="mono">${fmtViews(e.views)}</td>
                  <td class="mono text-muted">${esc(e.date || "—")}</td>
                  <td><a href="${esc(e.url)}" target="_blank" rel="noopener">Watch ↗</a></td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById("covMode")?.addEventListener("change", (e) => {
      state.coverageMode = e.target.value;
      renderCoverageView();
    });
    const inp = document.getElementById("covSearch");
    inp?.addEventListener("input", () => {
      state.coverageSearch = inp.value;
      renderCoverageView();
      const n = document.getElementById("covSearch");
      if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); }
    });
  }

  // --- SECTION 5: ASSETS MANAGER ---
  function renderAssetsView() {
    const el = document.getElementById("view-assets");
    const q = state.assetsSearch.trim().toLowerCase();
    let list = (state.db.clips || []).filter((c) => {
      if (state.assetsMode === "with_assets") {
        if (!(c.videos?.length || c.thumbnail || c.captions?.length)) return false;
      }
      if (q) {
        return (c.id + " " + c.speaker + " " + c.episode + " " + c.hook).toLowerCase().includes(q);
      }
      return true;
    });

    const rows = list.map((c) => {
      const vids = (c.videos || []).map((v, idx) => `
        <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
          <button class="btn btn-primary btn-xs" data-play-clip="${esc(c.id)}" data-play-idx="${idx}">▶ ${esc(v.version)}</button>
          <span class="mono" style="font-size:11px;">${esc(v.resolution || "1080x1920")} · ${fmtBytes(v.sizeBytes)}</span>
        </div>
      `).join("") || '<span class="text-muted">None</span>';

      const thumb = c.thumbnail
        ? `<img src="${esc(c.thumbnail)}" alt="${esc(c.id)}" style="width:42px;height:64px;object-fit:cover;border-radius:6px;border:1px solid var(--border);cursor:pointer;" data-play-clip="${esc(c.id)}" data-play-idx="0" />`
        : '<span class="text-muted">—</span>';

      const caps = (c.captions || []).map((cap) => `
        <a href="${esc(cap.path)}" target="_blank" rel="noopener" class="status-pill pill-neutral mono">${esc(cap.version)}.${esc(cap.format)}</a>
      `).join(" ") || '<span class="text-muted">None</span>';

      return `
        <tr>
          <td class="mono"><strong>${esc(c.id)}</strong><div class="text-muted" style="font-size:11px;">${esc(c.batch)}</div></td>
          <td>${thumb}</td>
          <td>${vids}</td>
          <td>${caps}</td>
          <td><span class="status-pill ${statusClass(c.status)}">${esc(c.status)}</span></td>
          <td>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button class="btn btn-secondary btn-xs" data-manage-clip="${esc(c.id)}" data-manage-tab="media">Manage Assets</button>
              <button class="btn btn-ghost btn-xs" data-manage-clip="${esc(c.id)}" data-manage-tab="metadata">Metadata</button>
              <button class="btn btn-danger-outline btn-xs" data-unapprove-clip="${esc(c.id)}">Unapprove</button>
            </div>
          </td>
        </tr>
      `;
    }).join("");

    el.innerHTML = `
      <div class="section-head">
        <div>
          <h2>Centralized Clip Assets (${list.length} clips shown)</h2>
          <p>View, upload/replace, or remove videos, thumbnails, captions (<code>.ass</code>/<code>.srt</code>), and metadata. Commits directly to GitHub when live on Netlify.</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input id="assetsSearch" type="search" style="width:220px;" value="${esc(state.assetsSearch)}" placeholder="Search clip ID, speaker…" />
          <select id="assetsMode" style="width:auto;">
            <option value="with_assets" ${state.assetsMode === "with_assets" ? "selected" : ""}>Clips With Rendered Assets</option>
            <option value="all" ${state.assetsMode === "all" ? "selected" : ""}>All ${(state.db.clips || []).length} Clips</option>
          </select>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Clip</th><th>Thumb</th><th>Video(s)</th><th>Captions</th><th>Status</th><th>Actions</th></tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="6" class="text-muted">No matching clips.</td></tr>'}</tbody>
        </table>
      </div>
    `;

    document.getElementById("assetsMode")?.addEventListener("change", (e) => {
      state.assetsMode = e.target.value;
      renderAssetsView();
    });
    const inp = document.getElementById("assetsSearch");
    inp?.addEventListener("input", () => {
      state.assetsSearch = inp.value;
      renderAssetsView();
      const n = document.getElementById("assetsSearch");
      if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); }
    });
  }

  // --- VIDEO PLAYER MODAL (WITH VERSION HISTORY + KADE HANDOFF) ---
  function openVideoModal(clipId, vidIdx = 0) {
    const c = getClip(clipId);
    if (!c || !c.videos || !c.videos.length) {
      showToast("No rendered video preview attached to " + clipId + " yet.");
      return;
    }
    state.activeVideoClipId = clipId;
    state.activeVideoIdx = Math.min(vidIdx, c.videos.length - 1);
    renderVideoModalContent();
    document.getElementById("videoModal").classList.remove("hidden");
  }

  function renderVideoModalContent() {
    const c = getClip(state.activeVideoClipId);
    if (!c) return;
    const v = c.videos[state.activeVideoIdx] || c.videos[0];
    document.getElementById("videoModalEyebrow").textContent = c.id + " · " + c.batch + " · " + c.speaker;
    document.getElementById("videoModalTitle").textContent = c.hook;

    const vidEl = document.getElementById("modalVideoEl");
    vidEl.pause();
    vidEl.src = v.path;
    vidEl.poster = v.thumb || c.thumbnail || "";
    vidEl.load();

    document.getElementById("videoVersionTabs").innerHTML = c.videos.map((item, idx) => `
      <button class="version-tab ${idx === state.activeVideoIdx ? "active" : ""}" data-switch-vid="${idx}">
        ${esc(item.version)} ${item.qaScore ? "(QA " + item.qaScore + ")" : ""}
      </button>
    `).join("");

    document.getElementById("videoVersionTabs").querySelectorAll("[data-switch-vid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeVideoIdx = Number(btn.dataset.switchVid);
        renderVideoModalContent();
      });
    });

    document.getElementById("videoMetaDetails").innerHTML = `
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
        <span class="status-pill ${statusClass(v.status || c.status)}">${esc(v.status || c.status)}</span>
        ${v.qaScore ? `<span class="score-chip qa">QA ${v.qaScore}/100</span>` : ""}
        ${c.flag988 ? '<span class="status-pill pill-red">988 Lifeline</span>' : ""}
      </div>
      <div><strong>Episode:</strong> <a href="${esc(c.episodeUrl)}" target="_blank" rel="noopener">${esc(c.episode)} ↗</a></div>
      <div><strong>Window:</strong> <a href="${esc(c.startLink)}" target="_blank" rel="noopener" class="mono">${esc(c.start)}–${esc(c.end)} (${v.durationSec || c.duration}s) ↗</a></div>
      <div><strong>Specs:</strong> <span class="mono">${esc(v.resolution || "1080x1920")} · ${fmtBytes(v.sizeBytes)}</span></div>
      <div><strong>Scores:</strong> Pred IG ${c.ig} · Pred YT ${c.yt} · ${esc(c.patternFull)}</div>
    `;

    // Kade Handoff box inside Video Modal
    const handoffEl = document.getElementById("videoHandoffBox");
    if (isApproved(c)) {
      handoffEl.classList.remove("hidden");
      handoffEl.innerHTML = `
        <div class="handoff-head">
          <span class="handoff-title">Kade Handoff</span>
          ${c.flag988 ? '<span class="status-pill pill-red">988 Included</span>' : ""}
        </div>
        <div class="handoff-actions">
          ${(c.driveFiles || []).map((df) => `
            <a href="${esc(df.url)}" target="_blank" rel="noopener" class="btn btn-secondary btn-xs">Open Drive (${esc(df.label)}) ↗</a>
          `).join("")}
          <button type="button" class="btn btn-primary btn-xs" data-copy-handoff="${esc(c.id)}">Copy Handoff Package</button>
        </div>
      `;
    } else {
      handoffEl.classList.add("hidden");
      handoffEl.innerHTML = "";
    }

    // Version History Panel (v1 vs v2)
    const vhEl = document.getElementById("videoVersionHistory");
    const hist = c.versionHistory || [];
    vhEl.innerHTML = `
      <div class="vh-heading">Version History (${hist.length} ${hist.length === 1 ? "entry" : "entries"})</div>
      ${hist.length ? `
        <div class="vh-list">
          ${hist.map((h) => {
            const st = (h.status || "").toLowerCase();
            const vhCls = st.includes("approved") ? "vh-approved" : st.includes("rejected") ? "vh-rejected" : "vh-in_qa";
            const matchVidIdx = (c.videos || []).findIndex((vid) => vid.version === h.version);
            return `
              <div class="vh-item ${vhCls}">
                <div class="vh-top">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <strong class="mono">${esc(h.version)}</strong>
                    <span class="status-pill ${statusClass(h.status)}">${esc(h.status)}</span>
                    ${h.qaScore ? `<span class="score-chip qa">QA ${h.qaScore}/100</span>` : ""}
                  </div>
                  ${matchVidIdx >= 0 ? `<button class="btn btn-ghost btn-xs" data-vh-play="${matchVidIdx}">${matchVidIdx === state.activeVideoIdx ? "Playing" : "▶ Play"}</button>` : ""}
                </div>
                <div class="vh-reason">${esc(h.reason || h.note || "")}</div>
                ${h.timestamp ? `<div class="vh-time">${esc(h.timestamp)}</div>` : ""}
              </div>
            `;
          }).join("")}
        </div>
      ` : '<div class="text-muted" style="font-size:12px;">No prior versions recorded yet.</div>'}
    `;

    vhEl.querySelectorAll("[data-vh-play]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeVideoIdx = Number(btn.dataset.vhPlay);
        renderVideoModalContent();
      });
    });

    document.getElementById("videoModalActions").innerHTML = `
      ${v.captionPath ? `<a href="${esc(v.captionPath)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">Captions (${esc(v.version)})</a>` : ""}
      <button class="btn btn-ghost btn-sm" id="vidManageBtn">Manage Assets</button>
      <button class="btn btn-danger-outline btn-sm" id="vidUnapproveBtn">Unapprove ${esc(v.version)}</button>
    `;

    document.getElementById("vidManageBtn")?.addEventListener("click", () => {
      closeModal("videoModal");
      openAssetModal(c.id, "media");
    });
    document.getElementById("vidUnapproveBtn")?.addEventListener("click", () => {
      closeModal("videoModal");
      openUnapproveModal(c.id, v.version);
    });
  }

  // --- PRIORITIZE ("RENDER NEXT") ---
  async function handlePrioritize(clipId, btnEl) {
    const c = getClip(clipId);
    if (!c) return;
    const nextPriority = !c.priority;
    const timestamp = new Date().toISOString();

    if (btnEl) btnEl.disabled = true;
    c.priority = nextPriority;
    c.prioritizedAt = nextPriority ? timestamp : null;
    renderActiveSection();

    try {
      const res = await fetch(apiUrl("prioritize"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clipId: c.id,
          priority: nextPriority,
          title: c.postTitle || c.hook,
          batch: c.batch,
          episode: c.episode
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
      showToast(
        nextPriority
          ? "★ " + c.id + " flagged Render Next" + (data.webhookOk ? " · Editing Manager notified" : "")
          : "Cleared Render Next priority on " + c.id
      );
    } catch {
      showToast(
        nextPriority
          ? "★ " + c.id + " flagged Render Next (Local Preview Mode)"
          : "Cleared Render Next priority on " + c.id
      );
    }
  }

  // --- INLINE TRIAL REEL PERFORMANCE SAVE ---
  async function handleInlinePerfSubmit(form) {
    const clipId = form.dataset.inlinePerf;
    const c = getClip(clipId);
    if (!c) return;

    const getVal = (name) => form.querySelector(`[name="${name}"]`)?.value ?? "";
    const numOrNull = (val) => (val === "" ? null : Number(val));
    const postedDate = getVal("postedDate") || null;
    const views = numOrNull(getVal("views"));
    const retentionPct = numOrNull(getVal("retentionPct"));
    const shares = numOrNull(getVal("shares"));

    const actualPerformance = {
      ...(c.actualPerformance || {}),
      posted: Boolean(postedDate || views !== null),
      postedDate,
      views,
      retentionPct,
      shares
    };
    c.actualPerformance = actualPerformance;

    try {
      if (state.sync.configured) {
        await callGithubSync({ action: "updateClipMetadata", clipId: c.id, patch: { actualPerformance } });
        showToast("Saved performance for " + c.id + " & committed to GitHub");
      } else {
        showToast("Saved performance for " + c.id + " (Local Preview Mode)");
      }
      renderActiveSection();
    } catch (err) {
      showToast("Saved locally; GitHub sync error: " + err.message);
      renderActiveSection();
    }
  }

  // --- UNAPPROVE MODAL ---
  function openUnapproveModal(clipId, defaultVersion) {
    const c = getClip(clipId);
    if (!c) return;
    document.getElementById("unapproveClipId").value = c.id;
    document.getElementById("unapproveEpisode").value = c.episode;
    document.getElementById("unapproveModalTitle").textContent = "Unapprove " + c.id + " (" + c.speaker + ")";
    document.getElementById("unapproveReason").value = "";
    const fb = document.getElementById("unapproveFeedback");
    fb.className = "form-feedback hidden";
    fb.textContent = "";

    const verSel = document.getElementById("unapproveVersion");
    const versions = (c.videos || []).map((v) => v.version);
    if (!versions.length) versions.push("current");
    verSel.innerHTML = versions.map((v) => `<option value="${esc(v)}" ${v === defaultVersion ? "selected" : ""}>${esc(v)}</option>`).join("");

    document.getElementById("unapproveModal").classList.remove("hidden");
    document.getElementById("unapproveReason").focus();
  }

  async function handleUnapproveSubmit(e) {
    e.preventDefault();
    const clipId = document.getElementById("unapproveClipId").value;
    const episode = document.getElementById("unapproveEpisode").value;
    const version = document.getElementById("unapproveVersion").value || "current";
    const reason = document.getElementById("unapproveReason").value.trim();
    const fb = document.getElementById("unapproveFeedback");
    const btn = document.getElementById("unapproveSubmitBtn");

    if (!reason) return;
    btn.disabled = true;
    btn.textContent = "Submitting…";
    fb.className = "form-feedback hidden";

    const timestamp = new Date().toISOString();
    const applyLocal = () => {
      const c = getClip(clipId);
      if (!c) return;
      c.status = "Rejected";
      c.versionHistory = Array.isArray(c.versionHistory) ? c.versionHistory : [];
      c.versionHistory.push({ version, status: "rejected", reason, timestamp });
      const entry = "[" + version + " REJECTED " + timestamp.slice(0, 10) + "] " + reason;
      c.qaNote = c.qaNote ? entry + " | " + c.qaNote : entry;
      for (const v of c.videos || []) {
        if (version === "current" || v.version === version) v.status = "Rejected";
      }
      for (const ep of state.db.scannedEpisodes || []) {
        for (const w of ep.windows || []) {
          if (w.id === clipId) w.status = "Rejected";
        }
      }
      renderActiveSection();
    };

    try {
      const res = await fetch(apiUrl("unapprove"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clipId, version, reason, episode })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
      applyLocal();
      fb.className = "form-feedback ok";
      fb.textContent = "Marked Rejected" + (data.githubCommitted ? " · Committed to GitHub" : "") + (data.webhookOk ? " · Editing Manager notified" : " · Webhook status: " + (data.webhookError || data.webhookStatus));
      showToast(clipId + " (" + version + ") marked Rejected");
    } catch (err) {
      applyLocal();
      fb.className = "form-feedback warn";
      fb.textContent = state.sync.live
        ? "Updated locally, but server call failed: " + err.message
        : "Local Preview Mode: marked Rejected in-browser (deploy on Netlify to commit to GitHub & fire Editing Manager webhook).";
      showToast(clipId + " marked Rejected locally");
    } finally {
      btn.disabled = false;
      btn.textContent = "Confirm Unapprove";
    }
  }

  // --- ASSET & METADATA MANAGER MODAL ---
  function openAssetModal(clipId, tab = "media") {
    const c = getClip(clipId);
    if (!c) return;
    state.activeAssetClipId = clipId;
    state.activeAssetTab = tab;
    document.getElementById("assetModalTitle").textContent = c.id + " — " + c.speaker;
    document.querySelectorAll("[data-asset-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.assetTab === tab);
    });
    renderAssetModalBody();
    document.getElementById("assetModal").classList.remove("hidden");
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || "");
        const idx = res.indexOf(",");
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error("Could not read file"));
      reader.readAsDataURL(file);
    });
  }

  async function callGithubSync(payload) {
    const res = await fetch(apiUrl("github-sync"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
    return data;
  }

  function renderAssetModalBody() {
    const c = getClip(state.activeAssetClipId);
    if (!c) return;
    const body = document.getElementById("assetModalBody");
    const tab = state.activeAssetTab;

    if (tab === "media") {
      const videosHtml = (c.videos || []).map((v, idx) => `
        <div class="asset-row">
          <div>
            <strong class="mono">${esc(v.version)}</strong> · <code>${esc(v.path)}</code>
            <div class="text-muted" style="font-size:11.5px;">${esc(v.resolution || "1080x1920")} · ${fmtBytes(v.sizeBytes)} · ${esc(v.status || c.status)}</div>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-primary btn-xs" data-play-clip="${esc(c.id)}" data-play-idx="${idx}">▶ Play</button>
            <button class="btn btn-danger-outline btn-xs" data-del-asset="video" data-del-path="${esc(v.path)}">Remove</button>
          </div>
        </div>
      `).join("") || '<div class="text-muted" style="font-size:12.5px;margin-bottom:8px;">No video file linked yet.</div>';

      const thumbHtml = c.thumbnail ? `
        <div class="asset-row">
          <div style="display:flex;align-items:center;gap:10px;">
            <img src="${esc(c.thumbnail)}" alt="thumb" style="width:44px;height:66px;object-fit:cover;border-radius:6px;" />
            <code>${esc(c.thumbnail)}</code>
          </div>
          <button class="btn btn-danger-outline btn-xs" data-del-asset="thumb" data-del-path="${esc(c.thumbnail)}">Remove</button>
        </div>
      ` : '<div class="text-muted" style="font-size:12.5px;margin-bottom:8px;">No thumbnail linked yet.</div>';

      const capsHtml = (c.captions || []).map((cap) => `
        <div class="asset-row">
          <div><strong class="mono">${esc(cap.version)}</strong> · <code>${esc(cap.path)}</code></div>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-secondary btn-xs" data-preview-caption="${esc(cap.path)}">Preview</button>
            <button class="btn btn-danger-outline btn-xs" data-del-asset="caption" data-del-path="${esc(cap.path)}">Remove</button>
          </div>
        </div>
      `).join("") || '<div class="text-muted" style="font-size:12.5px;margin-bottom:8px;">No caption file (.ass/.srt) linked yet.</div>';

      body.innerHTML = `
        <div id="assetActionFeedback" class="form-feedback hidden"></div>
        <div class="asset-slot">
          <div class="asset-slot-head"><div class="asset-slot-title">Video Files (assets/videos/)</div></div>
          ${videosHtml}
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;">
            <input id="upVideoVer" type="text" value="B1" placeholder="Version (e.g. B2)" style="width:110px;" />
            <input id="upVideoFile" type="file" accept="video/mp4" style="flex:1;" />
            <button class="btn btn-secondary btn-sm" id="upVideoBtn">Upload / Replace MP4</button>
          </div>
        </div>
        <div class="asset-slot">
          <div class="asset-slot-head"><div class="asset-slot-title">Thumbnail Image (assets/thumbs/)</div></div>
          ${thumbHtml}
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;">
            <input id="upThumbFile" type="file" accept="image/png,image/jpeg,image/webp" style="flex:1;" />
            <button class="btn btn-secondary btn-sm" id="upThumbBtn">Upload / Replace Thumb</button>
          </div>
        </div>
        <div class="asset-slot">
          <div class="asset-slot-head"><div class="asset-slot-title">Captions File (.ass / .srt)</div></div>
          ${capsHtml}
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;">
            <input id="upCapVer" type="text" value="B1" placeholder="Version" style="width:110px;" />
            <input id="upCapFile" type="file" accept=".ass,.srt,.vtt,text/plain" style="flex:1;" />
            <button class="btn btn-secondary btn-sm" id="upCapBtn">Upload / Replace Captions</button>
          </div>
          <pre id="captionPreviewBox" class="caption-preview hidden"></pre>
        </div>
      `;

      const setFb = (cls, msg) => {
        const fb = document.getElementById("assetActionFeedback");
        fb.className = "form-feedback " + cls;
        fb.textContent = msg;
      };

      const doUpload = async (assetType, fileInputId, verInputId) => {
        const file = document.getElementById(fileInputId)?.files?.[0];
        if (!file) return setFb("err", "Choose a file first.");
        const ver = (document.getElementById(verInputId)?.value || "v1").trim();
        const ext = (file.name.split(".").pop() || "bin").toLowerCase();
        const slug = c.id.toLowerCase() + "-" + ver.toLowerCase().replace(/[^a-z0-9_-]/g, "");
        const dir = assetType === "video" ? "assets/videos" : assetType === "thumb" ? "assets/thumbs" : "assets/captions";
        const filePath = dir + "/" + slug + "." + ext;

        setFb("warn", "Reading and syncing " + filePath + "…");
        try {
          const contentBase64 = await fileToBase64(file);
          if (state.sync.configured) {
            const res = await callGithubSync({ action: "uploadAsset", clipId: c.id, assetType, path: filePath, contentBase64, version: ver, sizeBytes: file.size });
            if (res.clip) Object.assign(c, res.clip);
            setFb("ok", "Committed " + filePath + " to GitHub! Netlify will auto-deploy.");
          } else {
            const blobUrl = URL.createObjectURL(file);
            if (assetType === "thumb") c.thumbnail = blobUrl;
            else if (assetType === "video") {
              c.videos = c.videos || [];
              c.videos.unshift({ version: ver, label: c.id + "-" + ver, path: blobUrl, thumb: c.thumbnail, qaScore: c.qaScore, status: c.status, durationSec: c.duration, sizeBytes: file.size });
            } else if (assetType === "caption") {
              c.captions = c.captions || [];
              c.captions.unshift({ version: ver, path: blobUrl, format: ext });
            }
            setFb("warn", "Local Preview Mode: linked in-browser only.");
          }
          renderActiveSection();
          renderAssetModalBody();
        } catch (err) {
          setFb("err", "Upload failed: " + err.message);
        }
      };

      document.getElementById("upVideoBtn")?.addEventListener("click", () => doUpload("video", "upVideoFile", "upVideoVer"));
      document.getElementById("upThumbBtn")?.addEventListener("click", () => doUpload("thumb", "upThumbFile", "upVideoVer"));
      document.getElementById("upCapBtn")?.addEventListener("click", () => doUpload("caption", "upCapFile", "upCapVer"));

      body.querySelectorAll("[data-del-asset]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const assetType = btn.dataset.delAsset;
          const filePath = btn.dataset.delPath;
          if (!confirm("Remove " + filePath + " from " + c.id + "?")) return;
          try {
            if (state.sync.configured && !filePath.startsWith("blob:")) {
              const res = await callGithubSync({ action: "deleteAsset", clipId: c.id, assetType, path: filePath });
              if (res.clip) Object.assign(c, res.clip);
              setFb("ok", "Deleted " + filePath + " from GitHub.");
            } else {
              if (assetType === "thumb") c.thumbnail = null;
              else if (assetType === "video") c.videos = (c.videos || []).filter((v) => v.path !== filePath);
              else if (assetType === "caption") c.captions = (c.captions || []).filter((x) => x.path !== filePath);
              setFb("warn", "Removed locally (Local Preview Mode).");
            }
            renderActiveSection();
            renderAssetModalBody();
          } catch (err) {
            setFb("err", "Remove failed: " + err.message);
          }
        });
      });

      body.querySelectorAll("[data-preview-caption]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const box = document.getElementById("captionPreviewBox");
          box.classList.remove("hidden");
          box.textContent = "Loading captions…";
          try {
            const r = await fetch(btn.dataset.previewCaption);
            const txt = await r.text();
            box.textContent = txt.slice(0, 6000);
          } catch (err) {
            box.textContent = "Could not load caption file: " + err.message;
          }
        });
      });
    } else if (tab === "metadata") {
      const statuses = ["Approved (In Drive)", "Approved (On Box)", "In QA", "Rejected", "Queued (80+)", "Queued", "Paused", "Held"];
      body.innerHTML = `
        <form id="metaEditForm">
          <div id="metaFeedback" class="form-feedback hidden"></div>
          <div class="form-grid-2">
            <div class="form-field">
              <label for="mStatus">Status</label>
              <select id="mStatus">
                ${statuses.map((s) => `<option value="${esc(s)}" ${c.status === s ? "selected" : ""}>${esc(s)}</option>`).join("")}
              </select>
            </div>
            <div class="form-field">
              <label for="mQaScore">QA Score (0–100)</label>
              <input id="mQaScore" type="number" min="0" max="100" value="${c.qaScore ?? ""}" placeholder="Leave blank if unreviewed" />
            </div>
          </div>
          <div class="form-field">
            <label for="mHook">On-Screen Hook</label>
            <input id="mHook" type="text" value="${esc(c.hook)}" />
          </div>
          <div class="form-field">
            <label for="mQuote">Core Quote</label>
            <textarea id="mQuote" rows="3">${esc(c.quote)}</textarea>
          </div>
          <div class="form-field">
            <label for="mPostTitle">Social Post Title</label>
            <input id="mPostTitle" type="text" value="${esc(c.postTitle)}" />
          </div>
          <div class="form-field">
            <label for="mPostDesc">Social Post Description</label>
            <textarea id="mPostDesc" rows="4">${esc(c.postDesc)}</textarea>
          </div>
          <div class="form-field">
            <label for="mPostTags">Hashtags</label>
            <input id="mPostTags" type="text" value="${esc(c.postHashtags)}" />
          </div>
          <div class="form-field">
            <label for="mQaNote">QA / Pipeline Note</label>
            <textarea id="mQaNote" rows="2">${esc(c.qaNote)}</textarea>
          </div>
          <div class="modal-footer">
            <button type="submit" class="btn btn-primary">Save Metadata</button>
          </div>
        </form>
      `;

      document.getElementById("metaEditForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fb = document.getElementById("metaFeedback");
        const qaVal = document.getElementById("mQaScore").value;
        const patch = {
          status: document.getElementById("mStatus").value,
          qaScore: qaVal === "" ? null : Number(qaVal),
          hook: document.getElementById("mHook").value.trim(),
          quote: document.getElementById("mQuote").value.trim(),
          postTitle: document.getElementById("mPostTitle").value.trim(),
          postDesc: document.getElementById("mPostDesc").value.trim(),
          postHashtags: document.getElementById("mPostTags").value.trim(),
          qaNote: document.getElementById("mQaNote").value.trim()
        };
        Object.assign(c, patch);
        for (const ep of state.db.scannedEpisodes || []) {
          for (const w of ep.windows || []) {
            if (w.id === c.id) w.status = patch.status;
          }
        }
        try {
          if (state.sync.configured) {
            await callGithubSync({ action: "updateClipMetadata", clipId: c.id, patch });
            fb.className = "form-feedback ok";
            fb.textContent = "Saved & committed to GitHub!";
          } else {
            fb.className = "form-feedback warn";
            fb.textContent = "Saved in-browser (Local Preview Mode).";
          }
          renderActiveSection();
        } catch (err) {
          fb.className = "form-feedback err";
          fb.textContent = "GitHub sync error: " + err.message;
        }
      });
    } else if (tab === "performance") {
      const p = c.actualPerformance || {};
      const flag = getPerformanceFlag(c);
      body.innerHTML = `
        <form id="perfEditForm">
          <div id="perfFeedback" class="form-feedback hidden"></div>
          <p class="modal-help">
            Predicted IG: <strong>${c.ig}</strong> · Predicted YT: <strong>${c.yt}</strong>
            ${flag ? ` · Current Flag: <span class="status-pill ${flag.pillClass}">${esc(flag.label)}</span>` : ""}
          </p>
          <div class="form-grid-2">
            <div class="form-field">
              <label for="pPostedDate">Posted Date</label>
              <input id="pPostedDate" type="date" value="${esc(p.postedDate || "")}" />
            </div>
            <div class="form-field">
              <label for="pPlatform">Platform</label>
              <select id="pPlatform">
                <option value="" ${!p.platform ? "selected" : ""}>Not posted yet</option>
                <option value="Instagram Trial Reel" ${p.platform === "Instagram Trial Reel" ? "selected" : ""}>Instagram Trial Reel</option>
                <option value="Instagram Reel" ${p.platform === "Instagram Reel" ? "selected" : ""}>Instagram Reel</option>
                <option value="YouTube Shorts" ${p.platform === "YouTube Shorts" ? "selected" : ""}>YouTube Shorts</option>
              </select>
            </div>
            <div class="form-field">
              <label for="pViews">Views</label>
              <input id="pViews" type="number" min="0" value="${p.views ?? ""}" placeholder="e.g. 6400" />
            </div>
            <div class="form-field">
              <label for="pRetention">Retention %</label>
              <input id="pRetention" type="number" min="0" max="200" step="0.1" value="${p.retentionPct ?? ""}" placeholder="e.g. 48.5" />
            </div>
            <div class="form-field">
              <label for="pShares">Shares</label>
              <input id="pShares" type="number" min="0" value="${p.shares ?? ""}" />
            </div>
            <div class="form-field">
              <label for="pLikes">Likes</label>
              <input id="pLikes" type="number" min="0" value="${p.likes ?? ""}" />
            </div>
          </div>
          <div class="form-field">
            <label for="pNotes">Performance Notes</label>
            <textarea id="pNotes" rows="3">${esc(p.notes || "")}</textarea>
          </div>
          <div class="modal-footer">
            <button type="submit" class="btn btn-primary">Save Performance</button>
          </div>
        </form>
      `;

      document.getElementById("perfEditForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fb = document.getElementById("perfFeedback");
        const num = (id) => {
          const v = document.getElementById(id).value;
          return v === "" ? null : Number(v);
        };
        const postedDate = document.getElementById("pPostedDate").value || null;
        const plat = document.getElementById("pPlatform").value || null;
        const actualPerformance = {
          posted: Boolean(postedDate || plat || num("pViews") !== null),
          postedDate,
          platform: plat,
          views: num("pViews"),
          retentionPct: num("pRetention"),
          shares: num("pShares"),
          likes: num("pLikes"),
          saves: p.saves ?? null,
          notes: document.getElementById("pNotes").value.trim()
        };
        c.actualPerformance = actualPerformance;
        try {
          if (state.sync.configured) {
            await callGithubSync({ action: "updateClipMetadata", clipId: c.id, patch: { actualPerformance } });
            fb.className = "form-feedback ok";
            fb.textContent = "Performance saved & committed to GitHub!";
          } else {
            fb.className = "form-feedback warn";
            fb.textContent = "Saved in-browser (Local Preview Mode).";
          }
          renderActiveSection();
          renderAssetModalBody();
        } catch (err) {
          fb.className = "form-feedback err";
          fb.textContent = "Sync error: " + err.message;
        }
      });
    } else if (tab === "history") {
      const hist = c.versionHistory || [];
      body.innerHTML = hist.length ? hist.map((h) => `
        <div class="asset-row">
          <div>
            <strong class="mono">${esc(h.version)}</strong>
            <span class="status-pill ${statusClass(h.status)}" style="margin-left:6px;">${esc(h.status)}</span>
            ${h.qaScore ? `<span class="score-chip qa" style="margin-left:6px;">QA ${h.qaScore}/100</span>` : ""}
            <div style="margin-top:4px;">${esc(h.reason || h.note || "")}</div>
          </div>
          <div class="mono text-muted" style="font-size:11px;">${esc(h.timestamp || "")}</div>
        </div>
      `).join("") : '<div class="text-muted">No edit/QA version history recorded yet for this clip.</div>';
    }
  }

  // --- SETTINGS DRAWER ---
  function openSettingsDrawer() {
    const body = document.getElementById("settingsBody");
    body.innerHTML = `
      <div class="asset-slot">
        <div class="asset-slot-head">
          <div class="asset-slot-title">Netlify Functions Connection</div>
          <span class="status-pill ${state.sync.configured ? "pill-green" : state.sync.live ? "pill-amber" : "pill-neutral"}">
            ${state.sync.configured ? "Live GitHub Sync" : state.sync.live ? "Env Vars Needed" : "Local Preview"}
          </span>
        </div>
        <p class="modal-help" style="margin-bottom:8px;">
          ${state.sync.configured
            ? "Connected to GitHub repo <code>" + esc(state.sync.repo) + "</code> (branch <code>" + esc(state.sync.branch) + "</code>). Asset uploads, metadata/performance edits, Render Next, and Unapprove commit directly and trigger Netlify auto-deploy."
            : "Running in local static preview mode (or Netlify env vars are not set yet). No secrets are ever stored in browser or repo files."}
        </p>
        <button class="btn btn-secondary btn-sm" id="recheckSyncBtn">Re-check Connection</button>
      </div>

      <div class="asset-slot">
        <div class="asset-slot-title" style="margin-bottom:8px;">Optional API Base URL</div>
        <div class="form-field">
          <label for="apiBaseInput">Leave blank on Netlify (same-origin <code>/.netlify/functions/*</code>)</label>
          <input id="apiBaseInput" type="text" value="${esc(state.sync.apiBase)}" placeholder="https://your-site.netlify.app" />
        </div>
        <button class="btn btn-primary btn-sm" id="saveApiBaseBtn">Save Endpoint</button>
      </div>

      <div class="asset-slot">
        <div class="asset-slot-title" style="margin-bottom:8px;">Required Netlify Environment Variables</div>
        <ul style="margin:0;padding-left:18px;font-size:12.5px;color:var(--text-muted);line-height:1.7;">
          <li><code>GITHUB_TOKEN</code> — GitHub PAT (Contents: Read &amp; Write)</li>
          <li><code>GITHUB_REPO</code> — <code>owner/repo</code></li>
          <li><code>EDITING_MANAGER_WEBHOOK_URL</code> — Editing Manager webhook</li>
          <li><code>EDITING_MANAGER_WEBHOOK_SECRET</code> — Bearer secret</li>
          <li><code>GITHUB_BRANCH</code> — Optional (default <code>main</code>)</li>
        </ul>
      </div>

      <div class="asset-slot">
        <div class="asset-slot-title" style="margin-bottom:8px;">Local Snapshot</div>
        <p class="modal-help" style="margin-bottom:8px;">Download the current in-memory <code>data/clips.json</code> with any local edits.</p>
        <button class="btn btn-secondary btn-sm" id="drawerExportBtn">Export data/clips.json</button>
      </div>
    `;

    document.getElementById("recheckSyncBtn")?.addEventListener("click", async () => {
      await checkSyncStatus();
      openSettingsDrawer();
      showToast("Connection status refreshed");
    });
    document.getElementById("saveApiBaseBtn")?.addEventListener("click", async () => {
      const val = document.getElementById("apiBaseInput").value.trim();
      state.sync.apiBase = val;
      if (val) localStorage.setItem("rc_api_base", val);
      else localStorage.removeItem("rc_api_base");
      await checkSyncStatus();
      openSettingsDrawer();
      showToast("Saved API endpoint");
    });
    document.getElementById("drawerExportBtn")?.addEventListener("click", exportClipsJson);
    document.getElementById("settingsDrawer").classList.remove("hidden");
  }

  // --- MODAL CLOSING ---
  function closeModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add("hidden");
    if (id === "videoModal") {
      const vid = document.getElementById("modalVideoEl");
      if (vid) { vid.pause(); vid.removeAttribute("src"); vid.load(); }
    }
  }

  // --- GLOBAL DELEGATED EVENTS ---
  function bindGlobalEvents() {
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => setSection(btn.dataset.section));
    });

    document.getElementById("mobileMenuBtn")?.addEventListener("click", () => {
      document.getElementById("sidebar").classList.add("open");
      document.getElementById("sidebarBackdrop").classList.remove("hidden");
    });
    document.getElementById("closeSidebarBtn")?.addEventListener("click", closeMobileSidebar);
    document.getElementById("sidebarBackdrop")?.addEventListener("click", closeMobileSidebar);
    document.getElementById("themeToggleBtn")?.addEventListener("click", toggleTheme);
    document.getElementById("openSettingsBtn")?.addEventListener("click", openSettingsDrawer);
    document.getElementById("mobileSettingsBtn")?.addEventListener("click", openSettingsDrawer);
    document.getElementById("exportJsonBtn")?.addEventListener("click", exportClipsJson);
    document.getElementById("unapproveForm")?.addEventListener("submit", handleUnapproveSubmit);

    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll(".modal-overlay, .drawer-overlay").forEach((ov) => {
      ov.addEventListener("click", (e) => {
        if (e.target === ov) closeModal(ov.id);
      });
    });

    document.querySelectorAll("[data-asset-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeAssetTab = btn.dataset.assetTab;
        document.querySelectorAll("[data-asset-tab]").forEach((b) => b.classList.toggle("active", b === btn));
        renderAssetModalBody();
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        ["videoModal", "unapproveModal", "assetModal", "settingsDrawer"].forEach(closeModal);
      }
    });

    document.addEventListener("submit", (e) => {
      const perfForm = e.target.closest("[data-inline-perf]");
      if (perfForm) {
        e.preventDefault();
        handleInlinePerfSubmit(perfForm);
      }
    });

    document.addEventListener("click", (e) => {
      const playEl = e.target.closest("[data-play-clip]");
      if (playEl) {
        e.preventDefault();
        openVideoModal(playEl.dataset.playClip, Number(playEl.dataset.playIdx || 0));
        return;
      }
      const priEl = e.target.closest("[data-prioritize-clip]");
      if (priEl) {
        e.preventDefault();
        handlePrioritize(priEl.dataset.prioritizeClip, priEl);
        return;
      }
      const handoffEl = e.target.closest("[data-copy-handoff]");
      if (handoffEl) {
        e.preventDefault();
        const c = getClip(handoffEl.dataset.copyHandoff);
        if (!c) return;
        const txt = buildHandoffText(c);
        const origLabel = handoffEl.textContent;
        navigator.clipboard?.writeText(txt).then(() => {
          handoffEl.textContent = "✓ Copied!";
          setTimeout(() => { handoffEl.textContent = origLabel; }, 1800);
          showToast("Copied Kade Handoff Package for " + c.id);
        }).catch(() => showToast("Copy failed"));
        return;
      }
      const unappEl = e.target.closest("[data-unapprove-clip]");
      if (unappEl) {
        e.preventDefault();
        openUnapproveModal(unappEl.dataset.unapproveClip);
        return;
      }
      const manageEl = e.target.closest("[data-manage-clip]");
      if (manageEl) {
        e.preventDefault();
        openAssetModal(manageEl.dataset.manageClip, manageEl.dataset.manageTab || "media");
        return;
      }
      const copyEl = e.target.closest("[data-copy-post]");
      if (copyEl) {
        e.preventDefault();
        e.stopPropagation();
        const c = getClip(copyEl.dataset.copyPost);
        if (!c) return;
        const full = c.postTitle + "\n\n" + c.postDesc + "\n\n" + c.postHashtags;
        navigator.clipboard?.writeText(full).then(() => showToast("Copied social post for " + c.id)).catch(() => showToast("Copy failed"));
        return;
      }
      const quoteEl = e.target.closest("[data-toggle-quote]");
      if (quoteEl) {
        quoteEl.classList.toggle("expanded");
      }
    });
  }

  // --- INIT ---
  async function init() {
    initTheme();
    bindGlobalEvents();
    try {
      const res = await fetch("data/clips.json", { cache: "no-cache" });
      if (!res.ok) throw new Error("Failed to load data/clips.json (HTTP " + res.status + ")");
      state.db = await res.json();
      renderActiveSection();
    } catch (err) {
      document.getElementById("view-batches").innerHTML =
        '<div class="panel-card text-danger">Error loading dashboard data: ' + esc(err.message) + "</div>";
    }
    checkSyncStatus();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
