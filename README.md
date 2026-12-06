# Spine-Viewer-Vue

Version rewritten with Vue.js of [Spine Viewer](https://github.com/anosu/Spine-Viewer)

**Supported Spine versions include 3.7, 3.8, 4.0, 4.1, 4.2, and 4.3.**

For spine < 3.7 support is limited

**支持 Spine 3.7、3.8、4.0、4.1、4.2 和 4.3。**

对于spine 3.7以下的版本支持有限

Use [Electron](https://www.electronjs.org) + [Vue.js](https://vuejs.org/)
and [Pixi.js](https://github.com/pixijs/pixijs) + [Pixi-Spine](https://github.com/pixijs/spine)

Support multi spine files.

Spine 4.2 and 4.3 use their corresponding official WebGL runtimes. Keep the atlas and its textures beside the `.skel` or `.json` export.

GIF and MP4 export use the bundled FFmpeg executable or `ffmpeg` on `PATH`. You can also set `FFMPEG_PATH` to the executable path.

## Usage

- Drag your skel/json file into the window or select in explorer.
- Add animations to (Animation) Queue if you want to export them. The queue will be played when exporting.
- What you see is what you get in most cases.

## Download

[Release](https://github.com/anosu/Spine-Viewer-Vue/releases)

## Build

```
npm i
npm run build
```
