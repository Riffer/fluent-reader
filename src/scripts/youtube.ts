export function getYouTubeVideoId(link: string): string | null {
    let url: URL
    try {
        url = new URL(link)
    } catch {
        return null
    }

    if (url.protocol !== "https:" && url.protocol !== "http:") return null

    const host = url.hostname.toLowerCase()
    let id: string | null = null
    if (host === "youtu.be" || host === "www.youtu.be") {
        id = url.pathname.split("/")[1]
    } else if (
        host === "youtube.com" || host === "www.youtube.com" ||
        host === "m.youtube.com" || host === "youtube-nocookie.com" ||
        host === "www.youtube-nocookie.com"
    ) {
        const parts = url.pathname.split("/")
        if (url.pathname === "/watch") id = url.searchParams.get("v")
        else if (["shorts", "embed", "live", "v"].includes(parts[1])) id = parts[2]
    }

    return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null
}
