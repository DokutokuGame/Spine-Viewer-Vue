import * as PIXI from 'pixi.js'
import {markRaw} from 'vue'

const runtimeLoaders = {
    '4.2': () => import('spine-webgl-42'),
    '4.3': () => import('spine-webgl-43')
}

const FRAME_PADDING = 2
const BUFFER_ALLOCATION_STEP = 64
const MAX_BUFFER_SIZE = 4096

function electronModules() {
    return {
        fs: window.require('node:fs/promises'),
        path: window.require('node:path'),
        pathToFileURL: window.require('node:url').pathToFileURL
    }
}

async function readAtlas(filePath, fs, path) {
    const base = filePath.replace(/(?:\.skel(?:\.bytes)?|\.json)$/i, '')
    const atlasPath = base + '.atlas'
    try {
        return {text: await fs.readFile(atlasPath, 'utf8'), directory: path.dirname(atlasPath)}
    } catch (error) {
        if (error.code !== 'ENOENT') throw error
    }
    try {
        return {text: await fs.readFile(atlasPath + '.txt', 'utf8'), directory: path.dirname(atlasPath)}
    } catch (error) {
        if (error.code !== 'ENOENT') throw error
        throw new Error(`Texture atlas missing: ${atlasPath} or ${atlasPath}.txt`, {cause: error})
    }
}

function loadImage(filePath, pathToFileURL, reloadToken) {
    return new Promise((resolve, reject) => {
        const image = new Image()
        const url = pathToFileURL(filePath)
        if (reloadToken) url.searchParams.set('reload', reloadToken)
        image.onload = () => resolve(image)
        image.onerror = () => reject(new Error(`Could not read atlas texture: ${filePath}`))
        image.src = url.href
    })
}

// The renderer composites inside a transparent WebGL canvas. Pixi uses it as
// one child of the normal scene, including during queue exports and overlays.
class ModernSpine extends PIXI.Container {
    constructor(runtime, modernVersion, atlas, loadImages) {
        super()
        this.runtime = runtime
        this.modernVersion = modernVersion
        this.atlas = atlas
        this.loadImages = loadImages
        this.autoUpdate = true
        this.lastUpdateTime = null
        this.slotOpacities = new Map()
        this.images = []
        this.pageTextures = []
        this.textureRequest = 0

        this.canvas = document.createElement('canvas')
        this.canvas.width = this.canvas.height = 1
        this.context = new runtime.ManagedWebGLRenderingContext(this.canvas, {
            alpha: true,
            premultipliedAlpha: true,
            preserveDrawingBuffer: true
        })
        if (!this.context.gl) {
            this.context.dispose()
            throw new Error(`WebGL is unavailable, which is required to draw Spine ${modernVersion} models.`)
        }
        try {
            this.maxBufferSize = Math.min(MAX_BUFFER_SIZE, this.context.gl.getParameter(this.context.gl.MAX_TEXTURE_SIZE))
            this.renderer = new runtime.SceneRenderer(this.canvas, this.context, true)
            const texture = PIXI.Texture.from(this.canvas, {alphaMode: PIXI.ALPHA_MODES.UNPACK})
            this.sprite = this.addChild(new PIXI.Sprite(texture))
            this.boundsOffset = new runtime.Vector2()
            this.boundsSize = new runtime.Vector2()
            this.boundsVertices = []
            this.renderMatrix = new PIXI.Matrix()
        } catch (error) {
            this.destroy()
            throw error
        }
    }

    initialize(data, images, alphaMode) {
        this.setTextures(images, alphaMode)
        const attachments = new this.runtime.AtlasAttachmentLoader(this.atlas)
        const reader = typeof data === 'string'
            ? new this.runtime.SkeletonJson(attachments)
            : new this.runtime.SkeletonBinary(attachments)
        this.spineData = reader.readSkeletonData(data)
        this.skeleton = new this.runtime.Skeleton(this.spineData)
        this.state = new this.runtime.AnimationState(new this.runtime.AnimationStateData(this.spineData))
        if (this.modernVersion === '4.3') {
            this.skeleton.setSlotsToSetupPose = this.skeleton.setupPoseSlots.bind(this.skeleton)
        }
        this.update(0)
    }

    createPageTexture(image, page, alphaMode) {
        const premultiplied = alphaMode === PIXI.ALPHA_MODES.PMA
            || (alphaMode === PIXI.ALPHA_MODES.UNPACK && page.pma)
        if (this.modernVersion === '4.3') {
            return new this.runtime.GLTexture(this.context, image, premultiplied)
        }
        const {gl} = this.context
        const unpack = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,
            alphaMode === PIXI.ALPHA_MODES.UNPACK && !premultiplied)
        try {
            return new this.runtime.GLTexture(this.context, image)
        } finally {
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, unpack)
        }
    }

    setTextures(images, alphaMode) {
        const replacements = []
        try {
            this.atlas.pages.forEach((page, index) => {
                replacements.push(this.createPageTexture(images[index], page, alphaMode))
            })
        } catch (error) {
            replacements.forEach(texture => texture.dispose())
            throw error
        }
        this.atlas.pages.forEach((page, index) => page.setTexture(replacements[index]))
        this.pageTextures.forEach(texture => texture.dispose())
        this.pageTextures = replacements
        this.images = images
        this.alphaMode = alphaMode
    }

    setAlphaMode(value) {
        if (this.alphaMode !== value) this.setTextures(this.images, value)
    }

    async reloadTextures() {
        const request = ++this.textureRequest
        const images = await this.loadImages(`${Date.now()}-${request}`)
        if (this.destroyed || request !== this.textureRequest) return
        for (const [index, image] of images.entries()) {
            const original = this.images[index]
            if (image.naturalWidth !== original.naturalWidth || image.naturalHeight !== original.naturalHeight) {
                throw new Error(`Atlas texture dimensions changed: ${this.atlas.pages[index].name}`)
            }
        }
        this.setTextures(images, this.alphaMode)
    }

    getSlotOpacity(slot) {
        return this.slotOpacities.get(slot.data.name) ?? (slot.appliedPose ?? slot).color.a
    }

    setSlotOpacity(slot, opacity) {
        if (opacity === undefined) this.slotOpacities.delete(slot.data.name)
        else this.slotOpacities.set(slot.data.name, opacity)
    }

    updateTransform() {
        if (this.autoUpdate) {
            const now = performance.now()
            const delta = this.lastUpdateTime === null ? 0 : Math.min((now - this.lastUpdateTime) / 1000, 0.1)
            this.lastUpdateTime = now
            this.update(delta)
        } else {
            this.lastUpdateTime = null
        }
        super.updateTransform()
    }

    update(delta) {
        if (!this.skeleton) return
        this.skeleton.update(delta * this.state.timeScale)
        this.state.update(delta)
        this.state.apply(this.skeleton)
        this.skeleton.updateWorldTransform(this.runtime.Physics.update)
    }

    render(renderer) {
        if (!this.skeleton || !this.visible || !this.renderable || this.worldAlpha <= 0) return
        if (!this.slotOpacities.size) {
            this.draw(renderer)
            super.render(renderer)
            return
        }

        const overrides = []
        for (const slot of this.skeleton.slots) {
            const opacity = this.slotOpacities.get(slot.data.name)
            if (opacity === undefined) continue
            const pose = slot.appliedPose ?? slot
            overrides.push({pose, alpha: pose.color.a})
            pose.color.a = opacity
        }
        try {
            this.draw(renderer)
        } finally {
            for (const {pose, alpha} of overrides) pose.color.a = alpha
        }
        super.render(renderer)
    }

    draw(pixiRenderer) {
        const {canvas, context: {gl}, renderer, sprite, boundsOffset, boundsSize} = this
        sprite.renderable = false
        if (gl.isContextLost()) return
        this.skeleton.getBounds(boundsOffset, boundsSize, this.boundsVertices)
        if (![boundsOffset.x, boundsOffset.y, boundsSize.x, boundsSize.y].every(Number.isFinite)
            || boundsSize.x <= 0 || boundsSize.y <= 0) return

        // Use the active Pixi target so zoom, display scaling, and render textures
        // all have the same sampling rules. Inverse clip space gives the visible
        // rectangle in local coordinates, including for rotated models.
        const viewport = pixiRenderer.renderTexture.viewportFrame
        if (!viewport.width || !viewport.height) return
        const projected = this.renderMatrix.copyFrom(pixiRenderer.projection.projectionMatrix)
            .append(this.worldTransform)
        if (!(projected.a * projected.d - projected.b * projected.c)) return
        const pixelsPerUnit = Math.max(
            Math.hypot(projected.a * viewport.width, projected.b * viewport.height),
            Math.hypot(projected.c * viewport.width, projected.d * viewport.height)
        ) / 2
        if (!Number.isFinite(pixelsPerUnit) || pixelsPerUnit <= 0) return
        const inverse = projected.invert()
        const radiusX = Math.abs(inverse.a) + Math.abs(inverse.c)
        const radiusY = Math.abs(inverse.b) + Math.abs(inverse.d)
        const viewLeft = inverse.tx - radiusX
        const viewTop = inverse.ty - radiusY
        const clipLeft = Math.max(boundsOffset.x, viewLeft)
        const clipTop = Math.max(-boundsOffset.y - boundsSize.y, viewTop)
        const clipRight = Math.min(boundsOffset.x + boundsSize.x, inverse.tx + radiusX)
        const clipBottom = Math.min(-boundsOffset.y, inverse.ty + radiusY)
        const width = clipRight - clipLeft
        const height = clipBottom - clipTop
        if (width <= 0 || height <= 0) return

        // Align the intermediate pixels to the target's pixel grid. Leave room
        // for edge sampling and for rounding to integer pixel coordinates.
        const available = this.maxBufferSize - 2 * FRAME_PADDING - 2
        const scale = Math.min(pixelsPerUnit, available / Math.max(width, height))
        const pixelLeft = Math.floor((clipLeft - viewLeft) * scale) - FRAME_PADDING
        const pixelTop = Math.floor((clipTop - viewTop) * scale) - FRAME_PADDING
        const pixelRight = Math.ceil((clipRight - viewLeft) * scale) + FRAME_PADDING
        const pixelBottom = Math.ceil((clipBottom - viewTop) * scale) + FRAME_PADDING
        const left = viewLeft + pixelLeft / scale
        const top = -(viewTop + pixelTop / scale)
        const allocate = (value, previous) => {
            const rounded = Math.min(this.maxBufferSize, Math.ceil(value / BUFFER_ALLOCATION_STEP) * BUFFER_ALLOCATION_STEP)
            return value <= previous && rounded * 2 >= previous ? previous : rounded
        }
        const bufferWidth = allocate(pixelRight - pixelLeft, canvas.width)
        const bufferHeight = allocate(pixelBottom - pixelTop, canvas.height)
        if (canvas.width !== bufferWidth) canvas.width = bufferWidth
        if (canvas.height !== bufferHeight) canvas.height = bufferHeight

        const worldWidth = bufferWidth / scale
        const worldHeight = bufferHeight / scale
        renderer.camera.setViewport(worldWidth, worldHeight)
        renderer.camera.position.set(left + worldWidth / 2, top - worldHeight / 2, 0)
        gl.viewport(0, 0, bufferWidth, bufferHeight)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        renderer.begin()
        if (this.modernVersion === '4.3') renderer.drawSkeleton(this.skeleton)
        else renderer.drawSkeleton(this.skeleton, this.alphaMode !== PIXI.ALPHA_MODES.NPM)
        renderer.end()

        sprite.texture.baseTexture.resource.update()
        sprite.position.set(left, -top)
        sprite.scale.set(1 / scale)
        sprite.renderable = true
        // The main scene ran updateTransform before this render call.
        sprite.updateTransform()
    }

    destroy() {
        if (this.destroyed) return
        this.pageTextures.forEach(texture => texture.dispose())
        this.renderer?.dispose()
        this.context.dispose()
        this.context.gl?.getExtension('WEBGL_lose_context')?.loseContext()
        super.destroy({children: true, texture: true, baseTexture: true})
    }
}

export async function loadModernSpine(filePath, version, alphaMode = PIXI.ALPHA_MODES.UNPACK) {
    const modernVersion = version.split('.').slice(0, 2).join('.')
    const loadRuntime = runtimeLoaders[modernVersion]
    if (!loadRuntime) throw new Error(`Unsupported Spine version: ${version}`)

    const {fs, path, pathToFileURL} = electronModules()
    const [runtime, source, atlasFile] = await Promise.all([
        loadRuntime(),
        fs.readFile(filePath),
        readAtlas(filePath, fs, path)
    ])
    const atlas = new runtime.TextureAtlas(atlasFile.text)
    const loadImages = reloadToken => Promise.all(atlas.pages.map(page =>
        loadImage(path.resolve(atlasFile.directory, page.name), pathToFileURL, reloadToken)))
    const images = await loadImages()
    const data = /\.json$/i.test(filePath) ? source.toString('utf8').replace(/^\uFEFF/, '') : new Uint8Array(source)
    const model = markRaw(new ModernSpine(runtime, modernVersion, atlas, loadImages))
    try {
        model.initialize(data, images, alphaMode)
        return model
    } catch (error) {
        model.destroy()
        throw error
    }
}
