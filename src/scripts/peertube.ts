export function getPeerTubeEmbedUrl(link: string, feedLink: string): string | null {
    let video: URL
    let feed: URL
    try {
        video = new URL(link)
        feed = new URL(feedLink)
    } catch {
        return null
    }

    if (
        (video.protocol !== "https:" && video.protocol !== "http:") ||
        video.origin !== feed.origin ||
        video.username || video.password || feed.username || feed.password ||
        !/^\/feeds\/(?:podcast\/)?videos\.xml\/?$/.test(feed.pathname)
    ) return null

    const match = video.pathname.match(
        /^\/(?:w\/|videos\/(?:watch|embed)\/)([a-zA-Z0-9]{22}|[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})\/?$/
    )
    return match ? `${video.origin}/videos/embed/${match[1]}?autoplay=1` : null
}
