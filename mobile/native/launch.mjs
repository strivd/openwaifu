// Android 12+ draws the system launch window before our full-screen ImageView.
// Use the same outlined mark and byline before the full gradient appears.
export function launchTheme(xml) {
  const launch = /(<style name="AppTheme\.NoActionBarLaunch"[^>]*>)[\s\S]*?<\/style>/
  if (!launch.test(xml)) throw Error('Missing Capacitor launch theme')
  return xml.replace(launch, `$1
        <item name="windowSplashScreenBackground">#8049eb</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/launch_mark</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
    </style>`)
}

export function launchMark(artwork) {
  const path = artwork.match(/<clipPath id="w">\s*<path d="([^"]+)"/)?.[1]
  if (!path) throw Error('Missing OpenWaifu mark outline')
  const byline = artwork.match(/<path id="byline"[^>]* d="([^"]+)"/)?.[1]
  if (!byline) throw Error('Missing launch byline')
  // Center the glyph at (128, 126) within Android's 192dp circular safe area.
  return `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="192dp" android:height="192dp"
    android:viewportWidth="352" android:viewportHeight="352">
    <group android:translateX="48" android:translateY="50">
        <path android:fillColor="#ffffff" android:pathData="${path.replace(/\s+/g, ' ')}"/>
    </group>
    <group android:translateX="176" android:translateY="280">
        <path android:fillColor="#ffffff" android:pathData="${byline}"/>
    </group>
</vector>
`
}
