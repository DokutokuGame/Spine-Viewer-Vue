import * as PIXI from "pixi.js";
import {computed, reactive, ref} from "vue";

function isSpineModel(child) {
    return Boolean(child.spineData && child.skeleton && child.state)
}

export class Container {
    constructor(x, y, name) {
        this.name = name
        this.stage = new PIXI.Container()
        this.textures = []
        this.background = null
        this.spineVersion = ref('')
        this.data = reactive({
            position: {
                _x: 0,
                x: computed({
                    get: () => {
                        return this.data.position._x
                    },
                    set: (x) => {
                        this.models.forEach(model => model.x = x)
                        this.data.position._x = x
                    }
                }),
                _y: 0,
                y: computed({
                    get: () => {
                        return this.data.position._y
                    },
                    set: (y) => {
                        this.models.forEach(model => model.y = y)
                        this.data.position._y = y
                    }
                })
            },
            _zoom: 1,
            zoom: computed({
                get: () => {
                    return this.data._zoom
                },
                set: (value) => {
                    this.models.forEach(model => model.scale.set(value))
                    this.data._zoom = value
                }
            }),
            _timeScale: 1,
            timeScale: computed({
                get: () => {
                    return this.data._timeScale
                },
                set: (value) => {
                    this.models.forEach(model => model.state.timeScale = value)
                    this.data._timeScale = value
                }
            }),
            _defaultMix: 0,
            defaultMix: computed({
                get: () => {
                    return this.data._defaultMix
                },
                set: (value) => {
                    this.models.forEach(model => model.state.data.defaultMix = value)
                    this.data._defaultMix = value
                }
            }),
            _alphaMode: 1,
            alphaMode: computed({
                get: () => {
                    return this.data._alphaMode
                },
                set: (value) => {
                    this.textures.forEach(t => {
                        t.alphaMode = value
                        t.update()
                    })
                    this.models.forEach(model => model.setAlphaMode?.(value))
                    this.data._alphaMode = value
                }
            }),
            skins: [],
            animations: [],
            tracks: [],
            queue: [
                [], [], [], [], [], [], []
            ],
            slots: [],
            slotKey: ''
        })
        this.data.position.x = x
        this.data.position.y = y
        this.data.skins.checked = ''
        this.data.tracks.checked = 0
        this.data.queue.checked = 0
    }

    get models() {
        return this.stage.children.filter(isSpineModel)
    }

    clearModels() {
        this.models.forEach(model => {
            this.stage.removeChild(model)
            model.destroy()
        })
        this.textures = []
    }

    setSkin(skinName) {
        this.models.forEach(model => {
            if (model.skeleton.data.skins.some(skin => skin.name === skinName)) {
                const {skeleton} = model
                if (model.modernVersion === '4.3') {
                    skeleton.setSkin(skinName)
                } else {
                    skeleton.setSkinByName(skinName)
                }
                skeleton.setSlotsToSetupPose()
            }
        })
    }

    setAnimation(trackIndex, animationName, loop) {
        return this.models.map(model => model.state.setAnimation(trackIndex, animationName, loop))[0]
    }

    addAnimation(trackIndex, animationName, loop) {
        return this.models.map(model => model.state.addAnimation(trackIndex, animationName, loop, 0))[0]
    }

    setEmptyAnimation(trackIndex, mixTime) {
        this.models.forEach(model => model.state.setEmptyAnimation(trackIndex, mixTime))
    }

    addEmptyAnimation(trackIndex, mixTime) {
        this.models.forEach(model => model.state.addEmptyAnimation(trackIndex, mixTime, 0))
    }

    pauseAnimation() {
        this.models.forEach(model => model.state.timeScale = 0)
    }

    setAutoUpdate(value) {
        this.models.forEach(model => model.autoUpdate = value)
    }

    update(delta) {
        this.models.forEach(model => model.update(delta))
    }

    setBackgroundImage(url, x, y) {
        const background = new PIXI.Sprite.from(url)
        background.anchor.set(0.5)
        background.position.set(x, y)
        if (this.background) this.stage.removeChildAt(0)
        this.stage.addChildAt(background, 0)
        this.background = background
    }

    removeBackgroundImage() {
        if (!this.background) return
        this.stage.removeChildAt(0)
        this.background = null
    }

    getQueueInfo() {
        const info = {
            trackIndex: 0,
            animationNumber: 0,
            totalDuration: 0
        }
        for (let i = 0; i < 7; i++) {
            if (this.data.queue[i].length === 0) continue
            const totalDuration = this.data.queue[i].reduce((d, a) => d + a.duration, 0) / this.data.timeScale
            if (totalDuration > info.totalDuration) {
                info.trackIndex = i
                info.animationNumber = this.data.queue[i].filter(a => a.name !== null && a.name !== undefined).length
                info.totalDuration = totalDuration
            }
        }
        return info
    }

    playAnimationQueue(onComplete = console.log) {
        const info = this.getQueueInfo()
        if (!this.models.length || info.animationNumber === 0 || info.totalDuration === 0) return

        this.data.queue.forEach((queue, trackIndex) => {
            const animations = queue.filter(animation => animation.name != null)
            if (!animations.length) return

            let lastEntry = this.setAnimation(trackIndex, animations[0].name, false)
            for (const animation of animations.slice(1)) {
                lastEntry = this.addAnimation(trackIndex, animation.name, false)
            }

            const endMode = queue[queue.length - 1].name
            if (endMode === null) {
                this.addEmptyAnimation(trackIndex, this.data.defaultMix)
            }

            if (endMode === undefined || trackIndex === info.trackIndex) {
                lastEntry.listener = {
                    complete: () => {
                        lastEntry.listener = null
                        if (endMode === undefined) this.stage.alpha = 0
                        if (trackIndex === info.trackIndex) onComplete()
                    }
                }
            }
        })
    }

    addToQueue(trackIndex, animationName) {
        const names = this.data.queue[trackIndex].map(a => a.name)
        if (names.includes(null) || names.includes(undefined)) {
            return
        }
        this.data.queue[trackIndex].push(animationName)
    }

    addEmptyToQueue(trackIndex) {
        if (this.data.queue[trackIndex].length === 0) return
        const lastAnimation = this.data.queue[trackIndex][this.data.queue[trackIndex].length - 1]
        if (lastAnimation.name !== null && lastAnimation.name !== undefined) {
            this.data.queue[trackIndex].push({name: null, duration: 0})
        } else {
            lastAnimation.name = null
        }
    }

    addHiddenToQueue(trackIndex) {
        if (this.data.queue[trackIndex].length === 0) return
        const lastAnimation = this.data.queue[trackIndex][this.data.queue[trackIndex].length - 1]
        if (lastAnimation.name !== null && lastAnimation.name !== undefined) {
            this.data.queue[trackIndex].push({name: undefined, duration: 0})
        } else {
            lastAnimation.name = undefined
        }
    }

    clearQueue(trackIndex) {
        this.data.queue[trackIndex] = []
    }
}
