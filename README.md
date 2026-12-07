# Morph

A phone-first app that turns the subject in photo 1 into the subject in photo 2 as a 10-second video. It is an installable PWA: black screen, two photo boxes joined by a line, then the finished clip.

The video is generated with fal’s Kling 4.0 first-frame / last-frame model. Photo 1 is the opening frame and photo 2 is the closing frame. After fal returns the clip, the server burns a small **AI** label into the top-right corner of every frame with ffmpeg. Playback and Save video both use that marked file.

## Requirements

- Node.js 22
- ffmpeg and ffprobe on `PATH`, plus a bold TrueType font (DejaVu Sans Bold is the first choice)
- A [fal.ai](https://fal.ai) API key

## Run locally

```bash
npm install
cp .env.example .env.local
```

Put your key in `.env.local`:

```bash
FAL_KEY=your_fal_key
```

`FAL_KEY` is read only by the server. Do not prefix it with `NEXT_PUBLIC_`.

```bash
npm run dev
```

Open [http://127.0.0.1:47231](http://127.0.0.1:47231). On a phone, use the same machine’s address over HTTPS, or install the PWA from a deployed HTTPS origin. Localhost is enough to install it from desktop Chrome.

On Debian or Ubuntu, if ffmpeg is missing:

```bash
sudo apt-get update
sudo apt-get install -y ffmpeg fonts-dejavu-core
```

If `FAL_KEY` is unset, Transform explains that and does not call fal.

## What a transform does

1. You pick two photos. The file input is `accept="image/*"` with no `capture` attribute, so the phone can offer the photo library.
2. The server fits each photo to Kling’s frame rules (at least 300px, aspect ratio between 0.40 and 2.50) and uploads both to fal storage.
3. It submits `kling/v4/image-to-video` on the fal queue and polls until the job finishes or 12 minutes pass.
4. It downloads the clip, burns in the AI mark, and serves that file from this app. The provider URL is not what the page plays or saves.

The baked-in prompt asks for one continuous, unbroken shot in which the subject grows, shrinks, stretches, and reshapes—proportions, size, and silhouette changing fluidly—until it becomes the second photo, with a gentle sway and jiggle the whole way. It explicitly rules out cuts, fades, dissolves, wipes, curtains, clothing or fabric dropping over the subject, and other instant reveals. It covers person to person, person to creature, and creature to creature. This endpoint does not accept a negative_prompt or cfg_scale, so those avoidance rules are written into the prompt itself.

Parameters, checked against fal’s schema for `kling/v4/image-to-video`:

| Field | Value |
| --- | --- |
| `start_image_url` | photo 1, the first frame |
| `end_image_url` | photo 2, the last frame |
| `duration` | `10` (integer seconds, allowed range 3–30) |
| `resolution` | `1080p` |
| `prompt` | the morph prompt above |

This endpoint does not take a safety-checker switch. The app never sends one, and there is no control to turn safety filters off. If fal blocks a pair of photos, the page says the safety filter stopped it.

fal listed this endpoint at about $0.157 per second when the app was built, so a 10-second clip is on the order of $1.60 before any resolution adjustment. Check the live price in your fal dashboard. A generation often takes a few minutes.

## Scripts

```bash
npm run dev    # http://127.0.0.1:47231
npm test
npm run lint
npm run build
npm start
```

## Deploy

The process needs Node, ffmpeg, a bold font, and `FAL_KEY`. Generation plus the watermark can take several minutes, so the host must allow a request of at least 12 minutes. The route sets `maxDuration` to 800 seconds for platforms that read it.

The default Vercel image does not include ffmpeg, and many serverless plans cut the request off before a 10-second Kling job finishes. Run it as a long-lived Node server, or use the Dockerfile, which installs ffmpeg and DejaVu:

```bash
docker build -t morph .
docker run --rm -p 47231:47231 -e FAL_KEY=your_fal_key morph
```

On a VM:

```bash
npm ci
npm run build
FAL_KEY=your_fal_key npm start
```

Serve it behind HTTPS so a phone can install the PWA. Finished videos are kept in the server’s temp directory for about six hours.
