# Morph

A phone-first app that turns the subject in photo 1 into the subject in photo 2 as a 10-second video. It is an installable PWA: black screen, two photo boxes joined by a line, then the finished clip.

The video is generated with fal’s Kling 3.0 Pro first-frame / last-frame model. Photo 1 is the opening frame and photo 2 is the closing frame. Smooth mode (on by default) first makes sixteen in-between stills, then seventeen short clips, and joins them. After the final clip is ready, the server burns a small **AI** label into the top-right corner of every frame with ffmpeg. Playback and Save video both use that marked file.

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

On 2026-12-14 fal’s price estimate for Kling 3.0 Pro was $0.112 per second with audio off and $0.168 per second with audio: about $0.56 or $0.84 for 5 seconds, and about $1.12 or $1.68 for 10 seconds. A single clip often takes a few minutes.

## Smooth keyframes

Transform can make one clip, or **Smooth: 18 keyframes** (the default). That count is photo 1, sixteen generated stills, and photo 2. Smooth mode crops first, then asks `google/nano-banana-2.1/edit` for a still at each even step from photo 1 to photo 2 (about 6 percent, then 12, and so on through about 94 percent). Each still is its own call: the model returns at most 4 images per request, and each still is guided by both photos and, after the first, by the previous still, so the change in shape and size stays even. Those calls send 2 or 3 reference images, under the model’s roughly 14-image guidance.

Kling image-to-video accepts only a start frame and an end frame, so the eighteen frames become seventeen Kling 3.0 Pro clips. Kling’s shortest clip is 3 seconds, so the joined video is 51 seconds whether 5 or 10 was selected. The page shows that cost before you start. A voice line is not used in this mode, so it is not spoken once per clip; turn Smooth off to use a voice line. Keep the page open: the stills and clips are made one at a time, and the phone’s polls are what keep a free Render instance awake.

On those 2026-12-14 rates the 51-second silent video is about $6.56: $5.712 for the seventeen Kling clips, plus about $0.85 for the sixteen stills at fal’s 1K token rates (the stills can move by a few cents with photo size). The browser polls a job id instead of holding one long request, and the job keeps running if that page is closed, backgrounded, or the phone is locked. While a job is in progress, and for two hours after it finishes, the server pings its public URL (`RENDER_EXTERNAL_URL`, which Render sets) every four minutes so a free instance does not spin down for lack of visitors. Each paid provider request id is written to disk before the server waits on it. If the process restarts and that disk is still there, the job polls the saved id instead of submitting a second time. A spin-down or a new deploy still wipes the local disk, which is why the keep-awake ping matters. Progress reads like “Making keyframes 2/16”, “Clip 9/17”, and “Joining”, and the stills can be previewed as they arrive in a sideways strip. Open the same page again and it shows the current job, or the finished video while the server still has it.

Tap **Notify me when it's done** to ask for a notification. On an iPhone that only works after you add Morph to the Home Screen (Share, then Add to Home Screen) and open it from that icon. A normal Safari tab cannot receive the push. ffmpeg replaces each shared boundary with the exact still, drops the duplicate frame at the join, and the AI mark is burned onto the joined file once. Provider safety filters stay on: the image calls send `safety_tolerance: "4"` (the model’s default, and there is no control to relax it) and the Kling calls leave `enable_safety_checker` at its default of on.

## Region buttons

The single Transform button is replaced by **Face & Head**, **Torso & Arms**, and **Hips & Legs**. Tapping one selects it and draws a crop box on each photo, starting from a preset band (top, middle, or bottom of the photo). Drag a box to move it and drag a corner to resize it; both boxes keep the same shape. Tapping the selected (highlighted) button again starts a 10-second clip that begins already zoomed in on that area and morphs it from photo 1 into photo 2.

Cropping is done by the user with preset starting boxes, not by a detection model. fal’s catalog has no pose or body-keypoint endpoint, and the detection models it does list (Florence-2, Moondream, SAM 3) return object boxes rather than body joints, so they could not reliably split a person into head, torso, and hips, especially in back views. The adjustable boxes cost nothing extra and let the user fix the framing.

Each region has its own short prompt that leads with the motion (facial features and head shape for Face & Head; torso and arms, or hips and legs, growing and reshaping for the others). The negative prompt is shared.

## Prompt video

**Prompt video** makes a new clip from a typed prompt. You can attach up to two videos. Each video is treated as one person. The server trims each clip to at most 8 seconds with ffmpeg, sends it to `kling/v4/reference-to-video` as a video element, and, when the prepared clip is at least 5 seconds and has audio, clones that voice with `fal-ai/kling-video/create-voice` and binds it to the person. If a clip is shorter, silent, or the clone fails, the video still uses the person's appearance and the voice is approximate.

On 2026-12-21 fal priced 720p Kling 4.0 reference-to-video at $0.157 per second with no reference video ($0.79 for 5 seconds, $1.57 for 10 seconds). With reference videos the rate is $0.094 per output second plus $0.094 per input second. The page prices each attached clip at 8 seconds and adds $0.007 per cloned voice, so two videos are up to about $1.99 for 5 seconds and $2.46 for 10 seconds. The prompt is checked with the same free moderation as voice lines before any paid call. The finished file gets the same AI mark, and Save, Share, and Download last frame work as they do for other clips.

The Docker image already includes ffmpeg. No new environment variable is required beyond `FAL_KEY`.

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
