# Rollercoaster Podcast — Clip Pipeline Dashboard

Live static web dashboard for **Heston Moyers'** Rollercoaster Podcast clip pipeline (**Tyler Hall**, AZ Rocket Studios). Zero build step—deploys directly from `.` on Netlify, with Netlify Functions for GitHub asset/metadata sync, "Render Next" prioritization, and Editing Manager unapprove/reject notifications.

## Repository Structure

```
/
├── index.html                        # Single-page static dashboard (5-section sidebar nav + live pipeline strip)
├── styles.css                        # Dark/light studio editorial theme + responsive layout
├── app.js                            # Vanilla JS app (filters, 1080p player + version history, handoff box, perf flags)
├── data/
│   └── clips.json                    # Single source of truth (91 clips across B01–B09, 34 scanned + 211 unscanned eps)
├── assets/
│   ├── thumbs/                       # Frame-0 PNG thumbnails
│   ├── videos/                       # Full 1080x1920 H.264/AAC +faststart MP4 previews
│   └── captions/                     # .ass / .srt caption files
├── netlify/
│   └── functions/
│       ├── github-sync.js            # GitHub REST Contents API sync for assets, metadata & actual performance
│       ├── unapprove.js              # Marks clip Rejected in GitHub + fires Editing Manager webhook
│       └── prioritize.js             # Marks clip priority ("Render Next") in GitHub + pings Editing Manager webhook
├── netlify.toml                      # Publish dir, functions dir, and cache headers
└── README.md
```

## Key Features

- **Live Pipeline Strip**: At-a-glance counts for Approved in Drive, In Editing / Review, Scouted 80+ Ready to Edit, and estimated **Weeks of Reels Banked** (at 1–2 reels/day).
- **One-Click Kade Handoff Box**: Direct Google Drive link(s) + one-click Copy Handoff Package (Title + Description + Hashtags + On-Screen Hook + automatic 988 Suicide & Crisis Lifeline note on flagged clips).
- **Predicted vs. Actual Trial-Reel Performance**: Inline logger for `postedDate`, `views`, `retentionPct`, and `shares` with automatic **Promote to Main Page** and **Re-hook & Retest** badges.
- **"Render Next" Priority Queue**: Star/bump any scouted pick via `/.netlify/functions/prioritize` to commit `priority: true` to GitHub and notify Editing Manager.
- **1080p Video Modal + Version History**: Full 1080x1920 in-dashboard playback with side-by-side Version History timeline (`B1` rejected → `B2` approved, etc.) and version switcher.

## Local Preview

```bash
python3 -m http.server 8080
# Open http://localhost:8080
```

## Netlify Deployment & Environment Variables

1. Push this repo to GitHub and connect it to a new Netlify site.
2. Netlify reads `netlify.toml` automatically (**Publish directory**: `.`, **Functions directory**: `netlify/functions`, **Build command**: none).
3. Configure these environment variables in **Netlify Site configuration → Environment variables**:

| Variable | Required | Description |
| --- | --- | --- |
| `GITHUB_TOKEN` | **Yes** | Fine-grained GitHub PAT with **Contents: Read and write** on this repo |
| `GITHUB_REPO` | **Yes** | Repository in `owner/repo` format |
| `EDITING_MANAGER_WEBHOOK_URL` | **Yes** | Editing Manager webhook endpoint (defaults to `https://api2.cursor.sh/automations/webhook/1e376a8d-1015-55af-b11b-ddf6d3258a5e`) |
| `EDITING_MANAGER_WEBHOOK_SECRET` | **Yes** | Bearer secret for authenticating `unapprove.js` and `prioritize.js` webhook calls |
| `GITHUB_BRANCH` | Optional | Target branch for commits (defaults to `main`) |

## Pipeline Policy

- **0 clips posted** automatically.
- Approved clips upload immediately to Kade's **Approved Trial Reels** Google Drive folder (`1bPeTgL6X0_dQWF20U7JRsL8PlodEwECO`) upon passing QA review.
