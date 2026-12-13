const {app, BrowserWindow, ipcMain, Menu, MenuItem, dialog, session} = require('electron/main')
const {exec, spawn} = require('child_process')
const path = require('path')
// const http = require("http");
const fs = require('fs-extra')

app.commandLine.appendSwitch('charset', 'utf-8');
process.env.CACHE_PATH = path.join(__dirname, 'cache')
const bundledFfmpeg = path.join(__dirname, 'ffmpeg', 'ffmpeg.exe')
const ffmpegPath = process.env.FFMPEG_PATH || (fs.existsSync(bundledFfmpeg) ? bundledFfmpeg : 'ffmpeg')

let win;

const createWindow = (log) => {
    win = new BrowserWindow({
        width: 1200,
        height: 800,
        frame: false,
        minWidth: 400,
        minHeight: 140,
        fullscreenable: false,
        autoHideMenuBar: true,
        webPreferences: {
            webSecurity: false,
            nodeIntegration: true,
            contextIsolation: false,
            preload: path.join(__dirname, 'preload.js')
        }
    })

    win.on('maximize', () => {
        win.webContents.send('set-maximized-icon')
    })

    win.on('unmaximize', () => {
        win.webContents.send('set-unmaximized-icon')
    })

    if (process.env.IS_DEV) {
        win.loadURL('http://localhost:8192').then(() => {
            win.webContents.send('logging', log)
        })
        win.openDevTools()
    } else {
        win.loadFile('./dist/index.html').then(() => {
            win.webContents.send('logging', log)
        })
    }
}

// const server = http.createServer((req, res) => {
//     let filePath = decodeURIComponent(req.url.slice(1))
//     let fileExists;
//     if (filePath.endsWith('.atlas')) {
//         let txtPath = filePath + '.txt'
//         filePath = (fs.existsSync(filePath) && filePath) || (fs.existsSync(txtPath) && txtPath)
//         fileExists = !!filePath
//     } else {
//         fileExists = fs.existsSync(filePath)
//     }
//     if (!fileExists) {
//         res.writeHead(404);
//         res.end('File not found');
//         return;
//     }
//
//     fs.readFile(filePath, (err, data) => {
//         if (err) {
//             res.writeHead(500);
//             res.end('Error loading file');
//             return;
//         }
//         res.writeHead(200);
//         res.end(data);
//     });
// });
//
// server.listen(0, 'localhost', () => {
// });


app.whenReady().then(() => {
    let log = {
        name: 'app',
        error: ''
    }
    if (!fs.existsSync(process.env.CACHE_PATH)) {
        fs.mkdirSync(process.env.CACHE_PATH, {recursive: true});
    } else {
        fs.emptydir(process.env.CACHE_PATH).then(() => console.log('Clear cache'))
    }
    createWindow(log)

    session.defaultSession.webRequest.onBeforeRequest({urls: ['file://*']}, (details, callback) => {
        const [reqUrl, queryString] = details.url.split('?')
        if (reqUrl.endsWith('.atlas')) {
            const filePath = decodeURIComponent(reqUrl.slice(8))
            if (!fs.existsSync(filePath)) {
                callback({redirectURL: `${reqUrl}.txt?${queryString}`})
                return
            }
        }
        callback({cancel: false})
    })

    ipcMain.handle('port', () => server.address().port)
    ipcMain.on('minimize', () => win.minimize())
    ipcMain.on('toggle-maximize', () => win.isMaximized() ? win.unmaximize() : win.maximize())
    ipcMain.on('close', () => win.close())
    ipcMain.on('show-context-menu', (ev) => {
        const contextMenu = new Menu();
        contextMenu.append(new MenuItem({
            label: 'Copy image',
            click: () => {
                win.webContents.send('copy-image')
            }
        }));
        contextMenu.popup(win, ev.x, ev.y);
    })

    ipcMain.handle('save-image', (ev, ab, name) => {
        const imagePath = dialog.showSaveDialogSync(win, {
            title: 'Save image',
            defaultPath: name,
            properties: ['createDirectory'],
            filters: [{name: 'PNG', extensions: ['png']}]
        })
        if (imagePath) {
            try {
                fs.writeFileSync(imagePath, Buffer.from(ab))
            } catch (e) {
                return e
            }
            return true
        }
        return false
    })

    // 导出gif相关
    ipcMain.handle('select-export-path', () => {
        const exportPath = dialog.showOpenDialogSync(win, {
            title: 'Output directory',
            properties: ['openDirectory']
        })
        return exportPath ? exportPath[0] : ''
    })
    ipcMain.handle('prepare-export', (ev) => {
        const pngPath = path.join(process.env.CACHE_PATH, 'png')
        return fs.emptyDir(pngPath)
    })
    ipcMain.handle('save-image-cache', (ev, image) => saveBase64Image(image))
    ipcMain.handle('compose', async (ev, options) => {
        const imagePath = path.join(process.env.CACHE_PATH, 'png')
        const inputPath = path.join(imagePath, '%05d.png')
        const outputPath = path.join(options.path, options.filename)
        const fps = options.framerate.toString()
        const evenCrop = 'crop=if(mod(iw\\,2)\\,iw-1\\,iw):if(mod(ih\\,2)\\,ih-1\\,ih)'

        if (options.format === 'PNG-SEQ') {
            if (fs.existsSync(outputPath)) {
                fs.removeSync(outputPath)
            }
            fs.move(imagePath, outputPath).then(() => {
                win.webContents.send('export-complete')
            }).catch(error => {
                win.webContents.send('export-error', error.message)
            })
            return
        }

        const runFfmpeg = (args) => new Promise((resolve) => {
            const ffmpegProcess = spawn(ffmpegPath, args, {windowsHide: true})
            let spawnError
            let stderr = ''
            ffmpegProcess.on('error', error => {
                spawnError = error
            })
            ffmpegProcess.stdout.on('data', (data) => {
                win.webContents.send('logging', {name: 'ffmpeg', stdout: data.toString()})
            })
            ffmpegProcess.stderr.on('data', (data) => {
                stderr = (stderr + data).slice(-1500)
                win.webContents.send('logging', {name: 'ffmpeg', stderr: data.toString()})
            })
            ffmpegProcess.on('close', (code) => {
                resolve({code, spawnError, stderr})
            })
        })

        let outputFile = ''
        const ffmpegArgs = ['-y', '-r', fps, '-i', inputPath]
        switch (options.format) {
            case 'MP4':
                outputFile = `${outputPath}.mp4`
                ffmpegArgs.push('-vf', evenCrop, '-crf', '17', '-pix_fmt', 'yuv420p', outputFile)
                break
            case 'GIF-HQ':
                outputFile = `${outputPath}.gif`
                ffmpegArgs.push('-vf', 'split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse', outputFile)
                break
            case 'GIF':
                outputFile = `${outputPath}.gif`
                ffmpegArgs.push(outputFile)
                break
            default:
                break
        }

        try {
            let result = await runFfmpeg(ffmpegArgs)

            if (!result.spawnError && result.code === 0 && options.limitSize && outputFile && fs.existsSync(outputFile)) {
                // Use 19.8MB (decimal) so the output stays under 20MB in both decimal and binary units
                const maxBytes = Math.floor((options.maxSizeMB || 20) * 0.99 * 1000 * 1000)
                let currentSize = fs.statSync(outputFile).size

                if (currentSize > maxBytes && options.format === 'MP4') {
                    const duration = Math.max((options.frameCount || 1) / options.framerate, 0.1)
                    let targetKbps = Math.max(100, Math.floor((maxBytes * 8 * 0.9) / duration / 1000))
                    let scale = 1
                    for (let attempt = 0; attempt < 5 && currentSize > maxBytes; attempt++) {
                        const vf = scale < 1
                            ? `scale=max(2\\,trunc(iw*${scale.toFixed(3)}/2)*2):max(2\\,trunc(ih*${scale.toFixed(3)}/2)*2):flags=lanczos`
                            : evenCrop
                        const retryArgs = [
                            '-y', '-r', fps, '-i', inputPath,
                            '-vf', vf,
                            '-b:v', `${targetKbps}k`,
                            '-maxrate', `${Math.floor(targetKbps * 1.1)}k`,
                            '-bufsize', `${Math.floor(targetKbps * 2)}k`,
                            '-pix_fmt', 'yuv420p',
                            '-movflags', '+faststart',
                            outputFile
                        ]
                        result = await runFfmpeg(retryArgs)
                        if (result.spawnError || result.code !== 0) break
                        currentSize = fs.statSync(outputFile).size
                        if (currentSize <= maxBytes) break
                        targetKbps = Math.max(80, Math.floor(targetKbps * (maxBytes / currentSize) * 0.85))
                        if (attempt >= 1) scale = Math.max(0.25, scale * 0.8)
                    }
                } else if (currentSize > maxBytes && (options.format === 'GIF' || options.format === 'GIF-HQ')) {
                    let scale = 1
                    let colors = 256
                    let outFps = options.framerate
                    for (let attempt = 0; attempt < 6 && currentSize > maxBytes; attempt++) {
                        const ratio = maxBytes / currentSize
                        if (attempt === 0) {
                            colors = ratio > 0.6 ? 128 : 96
                            scale = Math.min(0.92, Math.max(0.3, Math.sqrt(ratio) * 0.92))
                        } else {
                            scale = Math.max(0.15, scale * Math.min(0.85, Math.max(0.4, Math.sqrt(ratio) * 0.9)))
                            colors = Math.max(32, Math.round(colors * 0.75))
                            if (scale < 0.5 && outFps > 12) {
                                outFps = Math.max(10, Math.round(outFps * 0.8))
                            }
                        }
                        const vf = `fps=${outFps},scale=max(2\\,trunc(iw*${scale.toFixed(3)}/2)*2):-2:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=${colors}:stats_mode=diff:reserve_transparent=1[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`
                        const retryArgs = ['-y', '-r', fps, '-i', inputPath, '-vf', vf, outputFile]
                        result = await runFfmpeg(retryArgs)
                        if (result.spawnError || result.code !== 0) break
                        currentSize = fs.statSync(outputFile).size
                    }
                }
            }

            if (result.spawnError || result.code !== 0) {
                const message = result.spawnError?.code === 'ENOENT'
                    ? '找不到 FFmpeg。请将 ffmpeg 加到 PATH，或设置 FFMPEG_PATH。'
                    : result.spawnError?.message || result.stderr || `FFmpeg exited with code ${result.code}`
                win.webContents.send('export-error', message)
            } else {
                win.webContents.send('export-complete')
            }
        } catch (error) {
            win.webContents.send('export-error', error.message)
        } finally {
            fs.remove(imagePath).catch(error => console.error(error))
        }
    })

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow()
        }
    })
})

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit()
    }
})


// 将 base64 格式的图片保存为本地文件
function saveBase64Image(image) {
    const base64Image = image.data.split(';base64,').pop();
    const imageBuffer = Buffer.from(base64Image, 'base64');
    fs.writeFileSync(path.join(process.env.CACHE_PATH, 'png', `${image.index}.png`), imageBuffer)
    return true
}
