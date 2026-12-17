# Rollercoaster Podcast — Clip Pipeline Dashboard

Live static web dashboard for **Heston Moyers'** Rollercoaster Podcast clip pipeline (**Tyler Hall**, AZ Rocket Studios). Zero build step—deploys directly from `.` on Netlify, with Netlify Functions for GitHub asset/metadata sync and Editing Manager unapprove/reject notifications.

## Repository Structure

```
/
├── index.html                        # Single-page static dashboard (5-section sidebar nav)
├── styles.css                        # Dark/light studio editorial theme + responsive layout
├── app.js                            # Vanilla JS app (filters, player modal, asset manager, unapprove flow)
├── data/
│   └── clips.json                    # Single source of truth (clips, scanned & unscanned episodes)
├── assets/
│   ├── thumbs/                       # Frame-0 PNG thumbnails
│   ├── videos/                       # Full 1080x1920 H.264/AAC +faststart MP4 previews
│   └── captions/                     # .ass / .srt caption files
├── netlify/
│   └── functions/
│       ├── github-sync.js            # GitHub REST Contents API sync for assets & data/clips.json
│       └── unapprove.js              # Marks clip Rejected in GitHub + fires Editing Manager webhook
├── netlify.toml                      # Publish dir, functions dir, and cache headers
└── README.md
```

## Local Preview

Serve the root directory with any static HTTP server:

```bash
python3 -m http.server 8080
# Open http://localhost:8080
```

In local preview mode (without Netlify Functions running), edits to metadata, assets, and unapprove actions update the in-browser view and can be exported as `clips.json`. On Netlify, changes commit straight to GitHub and trigger an automatic redeploy.

## Netlify Deployment & Environment Variables

1. Push this repo to GitHub and connect it to a new Netlify site.
2. Netlify reads `netlify.toml` automatically (**Publish directory**: `.`, **Functions directory**: `netlify/functions`, **Build command**: none).
3. Configure these environment variables in **Netlify Site configuration → Environment variables**:

| Variable | Required | Description |
| --- | --- | --- |
| `GITHUB_TOKEN` | **Yes** | Fine-grained GitHub PAT with **Contents: Read and write** on this repo |
| `GITHUB_REPO` | **Yes** | Repository in `owner/repo` format (e.g. `azrocket/clip-dashboard`) |
| `EDITING_MANAGER_WEBHOOK_URL` | **Yes** | Editing Manager webhook endpoint (defaults to `https://api2.cursor.sh/automations/webhook/1e376a8d-1015-55af-b11b-ddf6d3258a5e`) |
| `EDITING_MANAGER_WEBHOOK_SECRET` | **Yes** | Bearer secret for authenticating `unapprove.js` webhook calls |
| `GITHUB_BRANCH` | Optional | Target branch for commits (defaults to `main`) |

Never commit tokens or secrets to this repository.

## Updating the Dashboard

- **Via Git**: Edit `data/clips.json` (and add any new thumbnails/videos/captions under `assets/`), commit, and push—Netlify redeploys automatically.
- **Via UI**: Use the **Assets** tab or any clip card's **Manage Assets / Metadata** and **Unapprove** buttons when hosted on Netlify with the environment variables configured.

## Pipeline Policy

- **0 clips posted** automatically.
- Clips only enter Kade's **Approved Trial Reels** Google Drive folder after Heston's explicit OK.
