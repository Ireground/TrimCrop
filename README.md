# TrimCrop

Cuts clips out of long MP4 and AVI videos without re-encoding, and crops or downscales them when you need it.

## Install
Go to **Releases**, download `TrimCrop_…_x64-setup.exe` and run it. Windows may say "Windows protected your PC" because the app isn't signed: click **More info → Run anyway**.

## Trimming
1. Drop a video on the window.
2. Press **i** where a clip starts and **o** where it ends. The next **i** starts the next region.
3. To change a region, click its bar or its card. While it's selected, **i** and **o** move its edges (or drag the round handles). **Esc** when done.
4. Name regions in the list. The names become the file names.
5. **Export** asks where to save. Green **Lossless** means picture and sound are copied untouched.

In and out points stay on exactly the frame you pick. A lossless cut can only begin on a keyframe (the small ticks), so a lossless clip starts at the last keyframe before your in point; that extra bit is shown striped on the timeline. It can also carry a few extra frames at its end. Re-encoded clips start exactly on the in point.

## Crop and downscale
Each has its own on/off button. When either one is on, the button says **Re-encode**: H.264, CRF 16, original frame rate. AAC sound is copied, other sound becomes AAC 320 kb/s. Videos are never stretched or enlarged. The crop applies to the whole video.

## AVI files
Motion JPEG AVIs (hunting cams, older cameras) open instantly: TrimCrop shows the original frames itself, without making a preview copy. Every frame is a keyframe, so lossless cuts start exactly on your in point. Other kinds of AVI still get a light preview copy first.

**Save as** (shown for AVI files): **AVI, lossless** copies the original picture; the sound is saved as plain uncompressed samples. **MP4** re-encodes. Crop and downscale always save an MP4. Your last choice is remembered.

## Keys
i / o in and out · Space play · J K L reverse, stop, forward (again = faster) · ← → one frame · Shift+← → keyframes · P play regions only · S save frame as PNG · M mute · Delete remove region · Ctrl+Z / Ctrl+Y · Ctrl+O open · Ctrl+E export · wheel zooms the timeline, Shift+wheel scrolls.

Regions are remembered per video. The original file is never overwritten.

## How it's built
Electron (`src/`). `src/mp4.js` reads frame times and keyframes from the MP4's own index and `src/avi.js` does the same for AVI; `src/renderer/player.js` plays Motion JPEG; `src/engine.js` runs the bundled ffmpeg (`ffmpeg-static`). `npm test` cuts test videos and compares every frame and the sound sync with the original. GitHub Actions tests and builds the installer on every push to `main`.
