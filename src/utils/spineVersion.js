const versionPattern = /^\d+\.\d+(?:\.\d+)?(?:[-+][a-z0-9.-]+)?$/i

export const isSkeletonFile = path => /\.(skel|json)$/i.test(path)

export function readBinarySpineVersion(bytes) {
    // Spine 4.x writes an eight-byte hash. Older exports write a string hash.
    const readString = offset => {
        let length = 0
        for (let shift = 0; shift <= 28 && offset < bytes.length; shift += 7) {
            const byte = bytes[offset++]
            length += (byte & 127) * (2 ** shift)
            if (byte & 128) continue
            length = Math.max(length - 1, 0)
            if (length > bytes.length - offset) return null
            return {
                value: Buffer.from(bytes.subarray(offset, offset + length)).toString('utf8'),
                end: offset + length
            }
        }
        return null
    }

    const modern = readString(8)?.value
    if (modern && versionPattern.test(modern) && Number(modern.split('.')[0]) >= 4) return modern

    const hash = readString(0)
    const legacy = hash && readString(hash.end)?.value
    return legacy && versionPattern.test(legacy) ? legacy : null
}

export async function readSpineVersion(path) {
    const {open, readFile} = window.require('node:fs/promises')
    let version
    if (/\.json$/i.test(path)) {
        const text = await readFile(path, 'utf8')
        version = JSON.parse(text.replace(/^\uFEFF/, '')).skeleton?.spine
    } else {
        const file = await open(path, 'r')
        try {
            const header = Buffer.alloc(256)
            const {bytesRead} = await file.read(header, 0, header.length, 0)
            version = readBinarySpineVersion(header.subarray(0, bytesRead))
        } finally {
            await file.close()
        }
    }
    if (typeof version !== 'string' || !versionPattern.test(version)) {
        throw new Error('Missing or invalid Spine export version')
    }
    return version
}
