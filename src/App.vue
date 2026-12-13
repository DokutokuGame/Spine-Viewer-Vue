<template>
    <HeaderBar/>
    <main id="main">
        <div id="mask" v-show="isShowMask">
            {{ $t('app.dragTip') }}
            <br>
            .skel/.json
        </div>
        <ControlBar ref="controlBar" @load="loadFiles"/>
        <MainStage ref="mainStage"/>
        <GlobalSide ref="globalSide"/>
        <ExportModal ref="exportModal" v-show="exportStore.display" @exportAnimation="exportAnimation"/>
    </main>
</template>

<script setup>
import HeaderBar from "@/components/Header.vue";
import MainStage from "@/components/Scene.vue";
import ExportModal from "@/components/Export.vue";
import ControlBar from "@/components/Control.vue";
import GlobalSide from "@/components/GlobalSide.vue";
import * as PIXI from 'pixi.js'
import {Spine, TextureAtlasPage} from "pixi-spine";
import {isSkeletonFile, readSpineVersion} from "@/utils/spineVersion";
import {loadModernSpine} from "@/utils/modernSpine";
import {getById, getUrlsByPaths, makeSwitcher} from "@/utils/util";
import {onMounted, provide, ref, toRefs, watch} from "vue";
import {useExportStore} from "@/stores/export";
import {useSceneStore} from "@/stores/scene";
import {useAppStore} from "@/stores/app";
import useApp from "@/hooks/useApp";
import i18n from "@/utils/lang";

(() => {
    const setFilters = TextureAtlasPage.prototype.setFilters
    TextureAtlasPage.prototype.setFilters = function () {
        if (this.baseTexture.width !== this.width || this.baseTexture.height !== this.height) {
            this.baseTexture.setSize(this.width, this.height)
        }
        setFilters.apply(this, arguments)
    }
})()

ipcRenderer.on('logging', (_ev, logs) => {
    console.log('[INFO] ', logs)
})

const {global: {t}} = i18n

// 子组件
const controlBar = ref()
const mainStage = ref()
const globalSide = ref()
const exportModal = ref()

// Store
const appStore = useAppStore()
const exportStore = useExportStore()
const sceneStore = useSceneStore()

// Switcher
const switchSide = makeSwitcher(true, () => {
    globalSide.value.displayClass = 'hidden'
}, () => {
    globalSide.value.displayClass = 'show'
})

// 响应式变量
let isShowMask = ref(false)

const pixiApp = new PIXI.Application({
    antialias: true,
    autoDensity: true,
    backgroundAlpha: 0,
    preserveDrawingBuffer: true,
    resolution: window.devicePixelRatio
});
function configureAssetLoader(loader) {
    loader.pre((resource, next) => {
        loader.defaultQueryString = `t=${Date.now()}`
        next()
    })
    loader.use((resource, next) => {
        for (const key of [resource.name, resource.url]) {
            PIXI.Texture.removeFromCache(key)
            PIXI.BaseTexture.removeFromCache(key)
        }
        next()
    })
    return loader
}

configureAssetLoader(pixiApp.loader)

provide('pixiApp', pixiApp)

const {addContainer, cancelAllHidden} = useApp(appStore, pixiApp)

addContainer()

const exportAnimation = () => {
    const standard = {
        index: 0,
        duration: 0
    }
    appStore.containers.forEach((c, i) => {
        const info = c.getQueueInfo()
        if (info.totalDuration > standard.duration) {
            standard.index = i
            standard.duration = info.totalDuration
        }
    })

    let {format, framerate, filename, path, limitSize} = exportStore.options

    if (!Number.isFinite(standard.duration) || standard.duration <= 0 || !path) return

    appStore.containers.forEach(c => c.setAutoUpdate(false))
    if (Number.isNaN(framerate) || framerate < 1 || framerate > 60) {
        framerate = format === 'MP4' ? 30 : 20
    }
    filename = filename.trim() === '' ? 'out' : filename
    const delta = 1 / framerate
    const totalFrames = Math.max(1, Math.floor(standard.duration / delta))

    exportStore.running = true
    exportStore.setProgress(0, totalFrames)
    exportStore.setStatus(t('export.rendering'))

    ipcRenderer.invoke('prepare-export').then(() => {
        appStore.containers.forEach((c, i) => {
            const callback = i === standard.index ? onComplete : console.log
            c.playAnimationQueue(callback)
            c.update(0)
        })
        setTimeout(animate, 100)
    }).catch(error => handleExportError(error.message))

    function animate() {
        if (exportStore.renderComplete()) {
            ipcRenderer.invoke('compose', {
                format,
                framerate,
                filename,
                path,
                limitSize: Boolean(limitSize),
                maxSizeMB: 20,
                frameCount: totalFrames
            })
                .catch(error => handleExportError(error.message))
            exportStore.setStatus(t('export.composing'))
            appStore.containers.forEach(c => {
                c.update(standard.duration)
            })
            return
        }
        const index = exportStore.progress.current
        pixiApp.render()
        const imageData = pixiApp.view.toDataURL('image/png')
        ipcRenderer.invoke('save-image-cache', {
            index: String(index).padStart(5, '0'),
            data: imageData
        }).then(() => {
            exportStore.setProgress(index + 1)
            appStore.containers.forEach(c => {
                c.update(delta)
            })
            animate()
        }).catch(error => handleExportError(error.message))

    }

    function onComplete() {
        cancelAllHidden()
        appStore.containers.forEach(c => {
            c.setAutoUpdate(true)
        })
    }

}

function resetExport() {
    exportStore.setStatus(t('export.export'))
    exportStore.setProgress(0, 1)
    exportStore.running = false
}

function handleExportError(message) {
    cancelAllHidden()
    appStore.containers.forEach(c => c.setAutoUpdate(true))
    resetExport()
    alert(message)
}

ipcRenderer.on('export-complete', resetExport)
ipcRenderer.on('export-error', (_event, message) => {
    handleExportError(message)
})

window.onerror = function (message) {
    if (message.includes('Texture Error')) {
        alert(t('error.textureSizeError'))
        location.reload()
    } else if (message.includes('Region not found')) {
        alert(t('error.spineFileError'))
        location.reload()
    } else if (message.includes("TypeError: Cannot set properties of null (setting 'scale')")) {
        alert(t('error.unsupportedVersionError'))
        location.reload()
    } else if (message.includes('ResizeObserver loop completed')) {
    } else {
        alert(message)
    }
}

const pendingLoads = new WeakMap()

function loadLegacySpine(filePath) {
    return new Promise((resolve, reject) => {
        const loader = configureAssetLoader(new PIXI.Loader())
        loader.add(filePath).load((_, resources) => {
            try {
                const resource = resources[filePath]
                if (resource.error) throw resource.error
                const textures = resource.spineAtlas.pages.map(page => page.baseTexture)
                resolve({model: new Spine(resource.spineData), textures})
            } catch (error) {
                reject(error)
            }
        })
    })
}

function modelSlots(model) {
    if (!model.setSlotOpacity) return model.skeleton.slots
    return model.skeleton.slots.map(slot => {
        const opacity = ref()
        function setOpacity(value) {
            opacity.value = value
            model.setSlotOpacity(slot, value)
        }
        return {
            data: slot.data,
            get attachment() { return slot.getAttachment?.() ?? slot.attachment },
            color: {
                get a() { return opacity.value ?? model.getSlotOpacity(slot) },
                set a(value) { setOpacity(value) }
            },
            resetOpacity() { setOpacity(undefined) }
        }
    })
}

async function loadFiles(filePaths) {
    const activeContainer = appStore.getActive()
    const append = appStore.superposition
    const request = Symbol()
    pendingLoads.set(activeContainer, request)

    const results = await Promise.allSettled(filePaths.map(async filePath => {
        const version = await readSpineVersion(filePath)
        const [major, minor] = version.split('.').map(Number)
        if (major === 4 && (minor === 2 || minor === 3)) {
            const model = await loadModernSpine(filePath, version, activeContainer.data.alphaMode)
            return {model, textures: []}
        }
        if (major > 4 || (major === 4 && minor > 3)) {
            throw new Error(`${t('error.unsupportedVersionError')} ${version}`)
        }
        return loadLegacySpine(filePath)
    }))

    if (pendingLoads.get(activeContainer) !== request || !appStore.containers.includes(activeContainer)) {
        results.forEach(result => {
            if (result.status === 'fulfilled') result.value.model.destroy({children: true})
        })
        return
    }
    pendingLoads.delete(activeContainer)

    const {alphaMode, zoom, timeScale, defaultMix, position} = activeContainer.data
    const {skins, animations, slots} = toRefs(activeContainer.data)
    const newSkins = append ? [...skins.value] : []
    let newAnimations = append && activeContainer.spineVersion.value ? [...animations.value] : null
    const newSlots = append ? [...slots.value] : []
    const newTextures = append ? [...activeContainer.textures] : []
    const loadedModels = []
    const failures = []

    results.forEach((result, index) => {
        const name = filePaths[index].split(/[\\/]/).pop()
        if (result.status === 'rejected') {
            console.error('Spine load failed', filePaths[index], result.reason)
            failures.push(`${name}: ${result.reason.message ?? result.reason}`)
            return
        }
        const {model, textures} = result.value
        activeContainer.name = name.replace(/\.(skel|json)$/i, '')
        model.position.set(position.x, position.y)
        model.scale.set(zoom)
        model.state.timeScale = timeScale
        model.state.data.defaultMix = defaultMix
        model.autoUpdate = true
        model.setAlphaMode?.(alphaMode)
        textures.forEach(texture => { texture.alphaMode = alphaMode })
        newTextures.push(...textures)

        newSkins.push(...model.spineData.skins.map(s => s.name).filter(s => !newSkins.includes(s)))
        const currentAnimations = model.spineData.animations.map(({name, duration}) => ({name, duration}))
        newAnimations = newAnimations === null ? currentAnimations : newAnimations.filter(animation =>
            currentAnimations.some(current => current.name === animation.name))
        newSlots.push(...modelSlots(model))
        loadedModels.push(model)
    })

    if (loadedModels.length > 0) {
        if (!append) activeContainer.clearModels()
        loadedModels.forEach(model => activeContainer.stage.addChild(model))
        activeContainer.spineVersion.value = [...new Set(activeContainer.stage.children
            .filter(model => model.spineData)
            .map(model => model.spineData.version))].join(' / ')
        skins.value = newSkins
        animations.value = newAnimations
        slots.value = newSlots.sort((a, b) => a.data.name.localeCompare(b.data.name))
        activeContainer.textures = newTextures
        activeContainer.data.tracks.length = 0
        activeContainer.data.queue.forEach(q => q.length = 0)
        appStore.items[appStore.containers.indexOf(activeContainer)] = activeContainer.name
        mainStage.value?.updateSpineModels()
        pixiApp.render()
    }
    if (failures.length) alert(`${t('error.spineFileError')}\n${failures.join('\n')}`)
}


onMounted(() => {
    getById('main').addEventListener('mousedown', (ev) => {
        if (ev.button === 1) {
            ev.preventDefault()
            switchSide()
        }
    })
    getById('main').addEventListener('dragover', (ev) => {
        ev.preventDefault()
        isShowMask.value = true
    })
    getById('mask').addEventListener('dragleave', (ev) => {
        ev.preventDefault()
        isShowMask.value = false
    })
    getById('main').addEventListener('drop', (ev) => {
        ev.preventDefault()
        isShowMask.value = false
        const filePaths = Array.from(ev.dataTransfer.files).map(f => f.path).filter(isSkeletonFile)
        if (filePaths.length > 0) {
            const fileUrls = getUrlsByPaths(filePaths)
            loadFiles(fileUrls)
        }
    })
})

watch(() => sceneStore.transparent, (transparent) => {
    if (transparent) {
        pixiApp.renderer.backgroundColor = 0
        pixiApp.renderer.backgroundAlpha = 0
    } else {
        const savedColor = sceneStore.getSavedColor()
        pixiApp.renderer.backgroundColor = +savedColor.replace('#', '0x')
        pixiApp.renderer.backgroundAlpha = 1
    }
})

watch(() => sceneStore.backgroundColor, (color) => {
    pixiApp.renderer.backgroundColor = +color.replace('#', '0x')
    sceneStore.saveColor(color)
})

</script>

<style scoped>
main {
    flex-grow: 1;
    display: flex;
    overflow: hidden;
    position: relative;
    align-items: self-start;
    justify-content: space-between;
}

#mask {
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 9;
    color: white;
    display: flex;
    font-size: 48px;
    position: absolute;
    align-items: center;
    justify-content: center;
    background-color: rgba(111, 111, 111, .5);
}
</style>
