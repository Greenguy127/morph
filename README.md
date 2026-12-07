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
2. The browser sends the chosen region (`face`, `torso`, or `hips`) and the crop box for each photo. The server orients both photos, cuts out those boxes, trims them to one shared shape, scales them to Kling’s frame rules (short side at least 300px, long side at most 1920px), and uploads both to fal storage. Transforms run one at a time.
3. It submits `fal-ai/kling-video/v3/pro/image-to-video` on the fal queue and polls until the job finishes or 12 minutes pass.
4. It downloads the clip, burns in the AI mark, and serves that file from this app. The provider URL is not what the page plays or saves.

The baked-in prompt is short and leads with the motion: a slow, continuous physical morph in one unbroken shot, where the subject's body proportions swell and shrink, the torso and limbs stretch and reshape, and the silhouette changes fluidly until it becomes the second photo, staying fully visible and uncovered the whole time, with a gentle sway and jiggle. The words for the unwanted cover-and-reveal (curtain, cloth, clothing, reveal) are kept out of the prompt, because naming them can make a video model depict them; they go in `negative_prompt` instead. Kling 3.0 Pro accepts a negative prompt and `cfg_scale`, which Kling 4.0 did not.

Parameters, checked against fal’s schema for `fal-ai/kling-video/v3/pro/image-to-video`:

| Field | Value |
| --- | --- |
| `start_image_url` | photo 1, the first frame |
| `end_image_url` | photo 2, the last frame |
| `duration` | `"10"` (string seconds, allowed range 3–15) |
| `prompt` | the morph prompt above |
| `negative_prompt` | cuts, fades, dissolves, wipes, curtains, cloth or fabric dropping over the subject, clothing pulled open, jacket opening, occlusion, instant swaps |
| `cfg_scale` | `0.7` (default 0.5, range 0–1) |
| `generate_audio` | `false` (the default is true and costs more) |

This endpoint has an `enable_safety_checker` field that defaults to on. The app never sends it, and there is no control to turn safety filters off. If fal blocks a pair of photos, the page says the safety filter stopped it.

On 2026-12-07 fal’s price estimate for a 10-second clip was about $1.12 on Kling 3.0 Pro with audio off ($0.112 per second), versus about $2.35 on Kling 4.0 at 1080p ($0.235 per second). Check the live price in your fal dashboard. A generation often takes a few minutes.

## Region buttons

The single Transform button is replaced by **Face & Head**, **Torso & Arms**, and **Hips & Legs**. Tapping one selects it and draws a crop box on each photo, starting from a preset band (top, middle, or bottom of the photo). Drag a box to move it and drag a corner to resize it; both boxes keep the same shape. Tapping the selected (highlighted) button again starts a 10-second clip that begins already zoomed in on that area and morphs it from photo 1 into photo 2.

Cropping is done by the user with preset starting boxes, not by a detection model. fal’s catalog has no pose or body-keypoint endpoint, and the detection models it does list (Florence-2, Moondream, SAM 3) return object boxes rather than body joints, so they could not reliably split a person into head, torso, and hips, especially in back views. The adjustable boxes cost nothing extra and let the user fix the framing.

Each region has its own short prompt that leads with the motion (facial features and head shape for Face & Head; torso and arms, or hips and legs, growing and reshaping for the others). The negative prompt is shared.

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
