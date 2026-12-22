# TrimCrop

Cuts clips out of long MP4 videos without re-encoding, and crops or downscales them when you need it.

## Install
Go to **Releases**, download `TrimCrop_…_x64-setup.exe` and run it. Windows may say "Windows protected your PC" because the app isn't signed: click **More info → Run anyway**.

## Trimming
1. Drop a video on the window.
2. Press **i** where a clip starts and **o** where it ends. The next **i** starts the next region.
3. To change a region, click its bar or its card. While it's selected, **i** and **o** move its edges (or drag the round handles). **Esc** when done.
4. Name regions in the list. The names become the file names.
5. **Export** asks where to save. Green **Lossless** means picture and sound are copied untouched.

In points snap to keyframes (the small ticks), because a lossless cut can only start there. Out points can be on any frame. A lossless clip can carry up to a few extra frames at its end.

## Crop and downscale
Each has its own on/off button. When either one is on, the button says **Re-encode**: H.264, CRF 16, original frame rate. AAC sound is copied, other sound becomes AAC 320 kb/s. Videos are never stretched or enlarged. The crop applies to the whole video.

## Keys
i / o in and out · Space play · J K L reverse, stop, forward (again = faster) · ← → one frame · Shift+← → keyframes · P play regions only · S save frame as PNG · M mute · Delete remove region · Ctrl+Z / Ctrl+Y · Ctrl+O open · Ctrl+E export · wheel zooms the timeline, Shift+wheel scrolls.

Regions are remembered per video. The original file is never overwritten.

## How it's built
Electron (`src/`). `src/mp4.js` reads frame times and keyframes from the MP4's own index; `src/engine.js` runs the bundled ffmpeg (`ffmpeg-static`). `npm test` cuts test videos and compares every frame and the sound sync with the original. GitHub Actions tests and builds the installer on every push to `main`.
