package net.youtube.desktop

/**
 * Launcher branding aliases (Vertex Settings > app name / icon).
 * Generated table: every icon x name combo has one
 * activity-alias in AndroidManifest.xml; exactly one is enabled
 * at a time (default classic:youtube). Keep this map, the
 * manifest aliases and the mipmap/ic_brand_* icons in sync.
 */
object Branding {
  val ICONS = listOf("classic", "dark", "white", "vertex", "music")
  val NAMES = listOf("youtube", "vertex", "music", "tube", "play")
  val ALIASES: Map<String, String> = mapOf(
    "classic:youtube" to "net.youtube.desktop.branding.ClassicYoutube",
    "classic:vertex" to "net.youtube.desktop.branding.ClassicVertex",
    "classic:music" to "net.youtube.desktop.branding.ClassicMusic",
    "classic:tube" to "net.youtube.desktop.branding.ClassicTube",
    "classic:play" to "net.youtube.desktop.branding.ClassicPlay",
    "dark:youtube" to "net.youtube.desktop.branding.DarkYoutube",
    "dark:vertex" to "net.youtube.desktop.branding.DarkVertex",
    "dark:music" to "net.youtube.desktop.branding.DarkMusic",
    "dark:tube" to "net.youtube.desktop.branding.DarkTube",
    "dark:play" to "net.youtube.desktop.branding.DarkPlay",
    "white:youtube" to "net.youtube.desktop.branding.WhiteYoutube",
    "white:vertex" to "net.youtube.desktop.branding.WhiteVertex",
    "white:music" to "net.youtube.desktop.branding.WhiteMusic",
    "white:tube" to "net.youtube.desktop.branding.WhiteTube",
    "white:play" to "net.youtube.desktop.branding.WhitePlay",
    "vertex:youtube" to "net.youtube.desktop.branding.VertexYoutube",
    "vertex:vertex" to "net.youtube.desktop.branding.VertexVertex",
    "vertex:music" to "net.youtube.desktop.branding.VertexMusic",
    "vertex:tube" to "net.youtube.desktop.branding.VertexTube",
    "vertex:play" to "net.youtube.desktop.branding.VertexPlay",
    "music:youtube" to "net.youtube.desktop.branding.MusicYoutube",
    "music:vertex" to "net.youtube.desktop.branding.MusicVertex",
    "music:music" to "net.youtube.desktop.branding.MusicMusic",
    "music:tube" to "net.youtube.desktop.branding.MusicTube",
    "music:play" to "net.youtube.desktop.branding.MusicPlay"
  )
}
