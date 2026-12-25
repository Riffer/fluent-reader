export const mediaRssFields: [string, string, { keepArray: true }?][] = [
    ["media:group", "mediaGroup"],
    ["media:thumbnail", "mediaThumbnail", { keepArray: true }],
]

interface MediaThumbnail {
    $?: { url?: string }
}

export interface MediaRssItem {
    mediaGroup?: {
        "media:thumbnail"?: MediaThumbnail[]
        "media:description"?: unknown[]
    }
    mediaThumbnail?: MediaThumbnail[]
}

export function getMediaRssThumbnail(item: MediaRssItem): string | undefined {
    const url = item.mediaGroup?.["media:thumbnail"]?.[0]?.$?.url
        || item.mediaThumbnail?.[0]?.$?.url
    return typeof url === "string" ? url : undefined
}

export function getMediaRssDescription(item: MediaRssItem): string | undefined {
    const description = item.mediaGroup?.["media:description"]?.[0]
    return typeof description === "string" ? description : undefined
}
