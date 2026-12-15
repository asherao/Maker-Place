package app.makerplace.boox

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.ClipData
import android.content.ComponentName
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.Manifest
import android.content.pm.PackageManager
import android.media.ExifInterface
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail as WebRenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.MimeTypeMap
import android.widget.FrameLayout
import android.widget.Toast
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import org.json.JSONArray
import org.json.JSONObject
import org.lsposed.hiddenapibypass.HiddenApiBypass
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Maker Place universal Android shell (v0.3.0): the existing web app in a
 * WebView, a storage bridge to a user-picked folder (the Syncthing folder)
 * so projects are the same files desktop/web use, plus phone-companion
 * bridges (photo pick/capture, share intents, document export, file
 * chooser). On BOOX-class devices only, a native ink overlay captures
 * stylus strokes through the Onyx SDK; phones never create that view.
 *
 * Device class is detected once at startup (see computeDeviceClass) and
 * reported to the web app via MPAndroid.deviceInfo(); the web side gates
 * its UI on it, and native guards here are belt-and-braces.
 */
class MainActivity : Activity() {

    companion object {
        const val APP_VERSION = "0.5.8"
        private const val ORIGIN_HOST = "makerplace.local"
        private const val REQ_PICK_FOLDER = 41
        private const val REQ_PICK_PHOTO = 42
        private const val REQ_TAKE_PHOTO = 43
        private const val REQ_CREATE_DOCUMENT = 44
        private const val REQ_FILE_CHOOSER = 45
        private const val REQ_RECORD_AUDIO = 46
        private const val REQ_POST_NOTIFICATIONS = 47
        private const val PREFS = "makerplace-boox"
        private const val PREF_TREE_URI = "treeUri"
        private const val MAX_IMAGE_EDGE = 2048
        // Stage D 39: synced image-import setting, pushed by JS via
        // setImageImportSettings and persisted so a cold-start share
        // (encoded before JS boots) still honours it. maxDim 0 =
        // original size. Defaults match the pre-setting behaviour.
        private const val PREF_IMG_MAX_DIM = "imgMaxDim"
        private const val PREF_IMG_QUALITY = "imgQuality"
        private const val DEFAULT_IMG_QUALITY = 88
        private const val MAX_SHARED_IMAGES = 10
        // Phone/other root + window background: matches the web Dark Pro
        // theme so there is no white flash before first paint.
        private val DARK_BG = Color.rgb(0x14, 0x16, 0x1a)
    }

    private lateinit var root: FrameLayout
    private var webView: WebView? = null
    private lateinit var folderStore: FolderStore
    // Non-null only on BOOX-class devices.
    private var inkOverlay: InkOverlayView? = null
    private var hiddenApiBypass = false

    // Computed once in onCreate, before the WebView exists.
    private var deviceClass: String = "other"
    // Which Onyx-stack probe matched ("" = none / not probed); reported
    // in deviceInfo/diagnostics so a future BOOX classification can be
    // verified from Settings without logcat.
    private var onyxProbe: String = ""

    // Pending share / shortcut action, consumed by JS after boot (cold
    // start) or via the onShareReady / onActionReady events (warm start).
    private val pendingLock = Any()
    private var pendingShareJson: String? = null
    private var pendingAction: String? = null

    private var pendingCameraUri: Uri? = null
    private var pendingCameraName: String? = null
    private var pendingDownloadName: String? = null
    private var pendingDownloadBytes: ByteArray? = null
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null

    // Voice recording (Stage C 23): native MediaRecorder, AAC/.m4a
    // in the cache dir, bytes handed to JS as base64 on stop.
    private var voiceRecorder: MediaRecorder? = null
    private var voiceFile: File? = null
    private var voiceStartedAt: Long = 0
    private var voiceStartPendingPermission = false

    // Stored as Any so no API-33 type sits in a field signature on
    // older runtimes; cast inside SDK-guarded blocks.
    // Boox tag (v0.5.0): how many tag taps opened BOOX Notes and
    // which path fired last (view-intent / notes-activity / failed).
    @Volatile private var booxTagOpens = 0
    @Volatile private var lastBooxOpenPath = ""
    @Volatile private var lastBooxOpenError = ""
    @Volatile private var lastBooxOpenAttempts = ""
    // v0.5.7: MediaStore URI of the last .note copied to Downloads,
    // so Open Storage can try VIEW-ing the file itself at com.onyx.
    @Volatile private var lastCopiedNoteUri: String = ""

    private var backInvokedCallback: Any? = null
    private var backCheckInFlight = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        deviceClass = computeDeviceClass()
        if (deviceClass == "boox") {
            // The Onyx SDK reaches EPD pen state/region APIs by reflection
            // (SDMDevice -> android.onyx.hardware.DeviceController) and
            // silently no-ops when a lookup fails. Lift hidden-API
            // restrictions before any Onyx class is touched. Phones have
            // no Onyx classes, so skip it there.
            hiddenApiBypass = try {
                HiddenApiBypass.addHiddenApiExemptions("L")
            } catch (e: Throwable) { false }
        }
        installCrashCapture()
        folderStore = FolderStore(contentResolver)
        restoreFolder()
        // Stash any cold-start share / shortcut action before the page
        // loads; JS consumes it via consumeShare() / consumeAction().
        handleShareIntent(intent, fromNewIntent = false)
        handleActionIntent(intent, fromNewIntent = false)
        // Re-arm due-date reminders persisted by earlier sessions
        // (phone only; alarms do not survive reboot and there is
        // no boot receiver in this build's permission budget).
        if (deviceClass == "phone") {
            try { ReminderStore.rescheduleAll(this) } catch (e: Exception) {}
        }
        root = FrameLayout(this)
        root.setBackgroundColor(if (deviceClass == "boox") Color.WHITE else DARK_BG)
        setContentView(root)
        applyWindowChrome()
        registerPredictiveBack()
        createWebView()
        if (deviceClass == "boox") {
            val overlay = InkOverlayView(this)
            overlay.onStrokeJson = { json -> callJsEvent("onStroke", json) }
            overlay.onInkError = { msg -> callJsEvent("onInkError", msg) }
            overlay.onInkReady = { callJsEvent("onInkReady", "") }
            root.addView(
                overlay,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
            // Overlay stays VISIBLE (transparent, non-clickable, finger
            // events fall through): v0.1.0 kept it INVISIBLE until
            // activation, so TouchHelper captured an empty visible rect as
            // its limit region and raw drawing opened on a hidden view.
            overlay.visibility = View.VISIBLE
            inkOverlay = overlay
        }
        webView?.loadUrl("https://$ORIGIN_HOST/index.html")
        showPreviousCrashIfAny()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShareIntent(intent, fromNewIntent = true)
        handleActionIntent(intent, fromNewIntent = true)
    }

    // ---------- Device class ----------

    /**
     * boox: manufacturer/brand/model mentions Onyx or BOOX, OR the
     * Onyx ink/EPD stack is present in firmware (probeOnyxStack) —
     * future BOOX hardware may ship under a different brand string.
     * phone: smallest screen width under 600dp (the Material compact /
     * phone breakpoint). other: everything else (tablets, foldables
     * unfolded, Chromebooks). Computed once and cached in deviceClass.
     */
    private fun computeDeviceClass(): String {
        val ids = listOf(
            Build.MANUFACTURER ?: "",
            Build.BRAND ?: "",
            Build.MODEL ?: ""
        )
        if (ids.any {
                it.contains("onyx", ignoreCase = true) ||
                    it.contains("boox", ignoreCase = true)
            }
        ) {
            onyxProbe = "brand"
            return "boox"
        }
        onyxProbe = probeOnyxStack()
        if (onyxProbe.isNotEmpty()) return "boox"
        val smallest = resources.configuration.smallestScreenWidthDp
        return if (smallest in 1 until 600) "phone" else "other"
    }

    /**
     * Firmware presence probes for the Onyx EPD/ink stack, for BOOX
     * hardware whose brand strings do not say Onyx/BOOX. Returns a
     * short tag naming the probe that matched, or "" for none.
     *
     * Deliberately NOT probed: com.onyx.android.sdk.* classes — the
     * Onyx SDK is bundled in this APK, so those exist on every phone.
     * Only firmware-side signals count: Onyx system properties, the
     * android.onyx.* framework classes the SDK itself reaches by
     * reflection, and declared system features naming Onyx/BOOX.
     * Every probe is fail-soft; a phone (no Onyx firmware) matches
     * none of them and classifies by size exactly as before.
     */
    private fun probeOnyxStack(): String {
        // 1. Onyx system properties (read reflectively: SystemProperties
        //    is a hidden API).
        try {
            val sp = Class.forName("android.os.SystemProperties")
            val get = sp.getMethod("get", String::class.java, String::class.java)
            val keys = listOf(
                "ro.onyx.device", "ro.onyx.model", "ro.onyx.version",
                "ro.product.onyx.model", "persist.onyx.device",
                "ro.onyx.epd", "ro.onyx.ink"
            )
            for (k in keys) {
                val v = get.invoke(null, k, "") as? String
                if (!v.isNullOrEmpty()) return "prop:$k"
            }
        } catch (e: Throwable) { /* no property access: keep probing */ }
        // 2. Firmware framework classes (not in this APK, not in AOSP).
        val firmwareClasses = listOf(
            "android.onyx.hardware.DeviceController",
            "android.onyx.hardware.EpdController",
            "android.onyx.view.EpdView",
            "android.onyx.hardware.OnyxDevice"
        )
        for (name in firmwareClasses) {
            try {
                Class.forName(name)
                return "class:$name"
            } catch (e: Throwable) { /* absent on non-Onyx firmware */ }
        }
        // 3. Declared system features naming Onyx/BOOX.
        try {
            val features = packageManager.systemAvailableFeatures
            if (features != null) {
                for (f in features) {
                    val n = f.name ?: continue
                    if (n.contains("onyx", ignoreCase = true) ||
                        n.contains("boox", ignoreCase = true)
                    ) return "feature:$n"
                }
            }
        } catch (e: Throwable) { /* feature list unavailable */ }
        return ""
    }

    private fun systemDark(): Boolean =
        (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES

    // ---------- Window chrome (edge-to-edge on phone/other only) ----------

    /**
     * Phone/other: edge-to-edge with transparent system bars, light bar
     * icons (dark theme), and window-insets padding on the root so the
     * WebView is never under the bars or the keyboard. Native padding is
     * used instead of CSS env(safe-area-inset-*) so content is safe even
     * where the web layout does not consume the env() values; the padded
     * area shows the root's dark background, matching the app theme.
     *
     * BOOX keeps its exact previous window behaviour (opaque white bars,
     * dark icons, no insets padding): ink overlay coordinates assume the
     * full window, and shifting the canvas would misalign raw ink.
     */
    private fun applyWindowChrome() {
        if (deviceClass == "boox") {
            window.statusBarColor = Color.WHITE
            window.navigationBarColor = Color.WHITE
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility =
                View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or
                    View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
            return
        }
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            // Dark theme: clear the light-bar appearance flags so bar
            // icons render light.
            window.insetsController?.setSystemBarsAppearance(
                0,
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                    WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            )
        } else {
            // API 29 fallback for the same layout.
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility =
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                    View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        }
        root.setOnApplyWindowInsetsListener { view, insets ->
            val left: Int
            val top: Int
            val right: Int
            val bottom: Int
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars())
                val ime = insets.getInsets(WindowInsets.Type.ime())
                left = bars.left
                top = bars.top
                right = bars.right
                // Keyboard: pad by the IME inset (replicates adjustResize,
                // which decorFitsSystemWindows=false turns off).
                bottom = maxOf(bars.bottom, ime.bottom)
            } else {
                @Suppress("DEPRECATION")
                left = insets.systemWindowInsetLeft
                @Suppress("DEPRECATION")
                top = insets.systemWindowInsetTop
                @Suppress("DEPRECATION")
                right = insets.systemWindowInsetRight
                @Suppress("DEPRECATION")
                bottom = insets.systemWindowInsetBottom
            }
            view.setPadding(left, top, right, bottom)
            WindowInsets.CONSUMED
        }
    }

    // ---------- WebView ----------

    private fun createWebView() {
        val wv = WebView(this)
        wv.setBackgroundColor(if (deviceClass == "boox") Color.WHITE else DARK_BG)
        wv.overScrollMode = View.OVER_SCROLL_NEVER
        with(wv.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            builtInZoomControls = false
            displayZoomControls = false
            setSupportZoom(false)
            mediaPlaybackRequiresUserGesture = false
            // The app is bundled locally; a stale cache must never shadow it.
            cacheMode = android.webkit.WebSettings.LOAD_NO_CACHE
        }
        wv.addJavascriptInterface(MpBridge(), "MPAndroid")
        wv.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean = showFileChooser(filePathCallback, fileChooserParams)
        }
        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView, request: WebResourceRequest
            ): WebResourceResponse? {
                val url = request.url
                if (url.host != ORIGIN_HOST) return null
                return try {
                    serveAsset(url.path ?: "/index.html")
                } catch (e: Exception) {
                    WebResourceResponse(
                        "text/plain", "utf-8", 500, "Internal error",
                        mapOf("Cache-Control" to "no-store"),
                        ByteArrayInputStream("asset error".toByteArray())
                    )
                }
            }

            override fun shouldOverrideUrlLoading(
                view: WebView, request: WebResourceRequest
            ): Boolean {
                val url = request.url
                if (url.host == ORIGIN_HOST) return false
                // External links go to the system browser.
                return try {
                    startActivity(Intent(Intent.ACTION_VIEW, url))
                    true
                } catch (e: Exception) { true }
            }

            override fun onRenderProcessGone(
                view: WebView, detail: WebRenderProcessGoneDetail
            ): Boolean {
                // Renderer died: rebuild the WebView instead of crashing.
                runOnUiThread {
                    try {
                        root.removeView(view)
                        view.destroy()
                    } catch (e: Exception) {}
                    createWebView()
                    // Keep the ink overlay on top (BOOX only).
                    inkOverlay?.let { root.bringChildToFront(it) }
                    webView?.loadUrl("https://$ORIGIN_HOST/index.html")
                    Toast.makeText(this@MainActivity, "Display restarted.", Toast.LENGTH_SHORT).show()
                }
                return true
            }
        }
        wv.setDownloadListener { url, _, _, _, _ ->
            // http(s) downloads (e.g. model hand-off links) open externally.
            // blob: downloads are routed by JS through
            // MPAndroid.saveDownload(); this branch should rarely fire.
            if (url.startsWith("http://") || url.startsWith("https://")) {
                try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (e: Exception) {}
            } else {
                Toast.makeText(
                    this,
                    "This download is not supported here — use Export in the app.",
                    Toast.LENGTH_SHORT
                ).show()
            }
        }
        root.addView(
            wv, 0,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        webView = wv
    }

    private fun serveAsset(rawPath: String): WebResourceResponse {
        var path = Uri.decode(rawPath).trimStart('/')
        if (path.isEmpty()) path = "index.html"
        // Path traversal guard: assets only, no parent escapes.
        if (path.split('/').any { it == ".." }) {
            return WebResourceResponse(
                "text/plain", "utf-8", 403, "Forbidden",
                mapOf("Cache-Control" to "no-store"),
                ByteArrayInputStream(ByteArray(0))
            )
        }
        val mime = when (path.substringAfterLast('.', "").lowercase()) {
            "html" -> "text/html"
            "css" -> "text/css"
            "js" -> "text/javascript"
            "json", "webmanifest" -> "application/json"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "gif" -> "image/gif"
            "svg" -> "image/svg+xml"
            "ico" -> "image/x-icon"
            "woff2" -> "font/woff2"
            "woff" -> "font/woff"
            else -> "application/octet-stream"
        }
        return try {
            val stream = assets.open("www/$path")
            WebResourceResponse(
                mime, "utf-8", 200, "OK",
                mapOf("Cache-Control" to "no-store"),
                stream
            )
        } catch (e: Exception) {
            WebResourceResponse(
                "text/plain", "utf-8", 404, "Not found",
                mapOf("Cache-Control" to "no-store"),
                ByteArrayInputStream(ByteArray(0))
            )
        }
    }

    private fun callJsEvent(name: String, payload: String) {
        runOnUiThread {
            val js = "window.MPAndroidEvents&&window.MPAndroidEvents.$name(${JSONObject.quote(payload)});"
            webView?.evaluateJavascript(js, null)
        }
    }

    // ---------- Back handling ----------

    /**
     * JS gets first claim on Back (modal/sheet/panel/nav stack via
     * MPAndroidEvents.onBackPressed returning true). If JS declines, does
     * not answer within ~300ms, or errors: WebView history, then finish.
     */
    private fun handleBackPressed() {
        if (backCheckInFlight) return
        val wv = webView
        if (wv == null) {
            finish()
            return
        }
        backCheckInFlight = true
        var settled = false
        val handler = Handler(Looper.getMainLooper())
        fun fallback() {
            if (settled) return
            settled = true
            backCheckInFlight = false
            if (wv.canGoBack()) wv.goBack() else finish()
        }
        val timeout = Runnable { fallback() }
        handler.postDelayed(timeout, 300)
        try {
            wv.evaluateJavascript(
                "(function(){try{return !!(window.MPAndroidEvents&&" +
                    "window.MPAndroidEvents.onBackPressed&&" +
                    "window.MPAndroidEvents.onBackPressed());}" +
                    "catch(e){return false;}})()"
            ) { result ->
                handler.removeCallbacks(timeout)
                if (settled) return@evaluateJavascript
                val consumed = result?.trim()?.trim('"') == "true"
                if (consumed) {
                    settled = true
                    backCheckInFlight = false
                } else {
                    fallback()
                }
            }
        } catch (e: Exception) {
            handler.removeCallbacks(timeout)
            fallback()
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        handleBackPressed()
    }

    /**
     * API 33+ predictive back: registering a platform
     * OnBackInvokedCallback routes the gesture here instead of
     * onBackPressed (manifest sets enableOnBackInvokedCallback). The
     * system owns the exit animation; in-app states just need the same
     * JS-first consumption as the button path.
     */
    private fun registerPredictiveBack() {
        if (Build.VERSION.SDK_INT < 33) return
        try {
            val callback = OnBackInvokedCallback { handleBackPressed() }
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback
            )
            backInvokedCallback = callback
        } catch (e: Exception) { /* button path still works */ }
    }

    private fun unregisterPredictiveBack() {
        if (Build.VERSION.SDK_INT < 33) return
        try {
            (backInvokedCallback as? OnBackInvokedCallback)?.let {
                onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it)
            }
        } catch (e: Exception) {}
        backInvokedCallback = null
    }

    // ---------- Folder picking ----------

    private fun restoreFolder() {
        val saved = getSharedPreferences(PREFS, MODE_PRIVATE).getString(PREF_TREE_URI, null)
        if (saved != null) {
            val uri = Uri.parse(saved)
            val persisted = contentResolver.persistedUriPermissions.any {
                it.uri == uri && it.isReadPermission && it.isWritePermission
            }
            if (persisted) folderStore.treeUri = uri
        }
    }

    private fun launchFolderPicker() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
            )
        }
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(intent, REQ_PICK_FOLDER)
        } catch (e: Exception) {
            callJsEvent(
                "onFolderPicked",
                JSONObject().put("connected", false).put("name", JSONObject.NULL).toString()
            )
        }
    }

    // ---------- Photo pick / capture / document export ----------

    private fun launchPhotoPicker() {
        // System photo picker via ACTION_PICK: no permission needed on
        // API 29+ (scoped storage). Fall back to the document picker.
        val pick = Intent(Intent.ACTION_PICK).apply {
            // setDataAndType: setType() alone would clear the data URI.
            setDataAndType(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image/*")
        }
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(pick, REQ_PICK_PHOTO)
            return
        } catch (e: Exception) { /* fall through */ }
        try {
            val get = Intent(Intent.ACTION_GET_CONTENT).apply {
                type = "image/*"
                addCategory(Intent.CATEGORY_OPENABLE)
            }
            @Suppress("DEPRECATION")
            startActivityForResult(get, REQ_PICK_PHOTO)
        } catch (e: Exception) {
            photoError("no photo picker available")
        }
    }

    private fun launchCamera() {
        val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
        val name = "makerplace-$stamp.jpg"
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, name)
            put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            if (Build.VERSION.SDK_INT >= 29) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/MakerPlace")
            }
        }
        // MediaStore insert needs no permission (scoped storage) and
        // avoids FileProvider/AndroidX for EXTRA_OUTPUT.
        val uri = try {
            contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
        } catch (e: Exception) { null }
        if (uri == null) {
            photoError("could not create photo entry")
            return
        }
        pendingCameraUri = uri
        pendingCameraName = name
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
            putExtra(MediaStore.EXTRA_OUTPUT, uri)
            addFlags(
                Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
            )
        }
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(intent, REQ_TAKE_PHOTO)
        } catch (e: ActivityNotFoundException) {
            deleteMediaEntry(uri)
            pendingCameraUri = null
            pendingCameraName = null
            photoError("no camera app available")
        } catch (e: Exception) {
            deleteMediaEntry(uri)
            pendingCameraUri = null
            pendingCameraName = null
            photoError("camera failed to start")
        }
    }

    private fun deleteMediaEntry(uri: Uri) {
        try { contentResolver.delete(uri, null, null) } catch (e: Exception) {}
    }

    private fun launchCreateDocument(name: String, mime: String, bytes: ByteArray) {
        pendingDownloadName = name
        pendingDownloadBytes = bytes
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mime.ifBlank { "*/*" }
            putExtra(Intent.EXTRA_TITLE, name)
        }
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(intent, REQ_CREATE_DOCUMENT)
        } catch (e: Exception) {
            pendingDownloadName = null
            pendingDownloadBytes = null
            downloadError("no document provider available")
        }
    }

    private fun photoError(message: String) {
        callJsEvent(
            "onPhotoPicked",
            JSONObject().put("ok", false).put("error", message).toString()
        )
    }

    private fun downloadError(message: String) {
        callJsEvent(
            "onDownloadSaved",
            JSONObject().put("ok", false).put("error", message).toString()
        )
    }

    /** Encode on a background thread, then fire onPhotoPicked. */
    private fun deliverPhoto(uri: Uri, fallbackName: String) {
        Thread {
            try {
                val img = encodeImage(uri, fallbackName)
                callJsEvent(
                    "onPhotoPicked",
                    JSONObject()
                        .put("ok", true)
                        .put("name", img.name)
                        .put("mime", img.mime)
                        .put("base64", img.base64)
                        .toString()
                )
            } catch (e: Exception) {
                photoError(e.message ?: "could not read image")
            }
        }.start()
    }

    // ---------- Web <input type=file> ----------

    private fun showFileChooser(
        callback: ValueCallback<Array<Uri>>?,
        params: WebChromeClient.FileChooserParams?
    ): Boolean {
        // A previous chooser that never resolved must be cancelled first,
        // or the page's input stays wedged.
        fileChooserCallback?.onReceiveValue(null)
        fileChooserCallback = callback
        if (callback == null) return false

        // Accept types may be MIME types or extensions (".zip"); map
        // extensions through MimeTypeMap, drop anything unmappable.
        val accepts = (params?.acceptTypes ?: emptyArray())
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .mapNotNull { accept ->
                when {
                    accept.contains('/') -> accept
                    accept.startsWith(".") ->
                        MimeTypeMap.getSingleton()
                            .getMimeTypeFromExtension(accept.drop(1).lowercase())
                    else -> null
                }
            }
            .distinct()
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            when {
                accepts.size == 1 -> type = accepts[0]
                accepts.size > 1 -> {
                    type = "*/*"
                    putExtra(Intent.EXTRA_MIME_TYPES, accepts.toTypedArray())
                }
                else -> type = "*/*"
            }
            if (params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        return try {
            @Suppress("DEPRECATION")
            startActivityForResult(intent, REQ_FILE_CHOOSER)
            true
        } catch (e: Exception) {
            fileChooserCallback = null
            callback.onReceiveValue(null)
            true
        }
    }

    // ---------- Share intents + shortcut actions ----------

    private fun handleActionIntent(intent: Intent?, fromNewIntent: Boolean) {
        val action = intent?.getStringExtra("mp_action") ?: return
        if (action != "quick-note" && action != "quick-photo") return
        synchronized(pendingLock) { pendingAction = action }
        if (fromNewIntent) callJsEvent("onActionReady", "")
    }

    private fun handleShareIntent(intent: Intent?, fromNewIntent: Boolean) {
        if (intent == null) return
        when (intent.action) {
            Intent.ACTION_SEND -> {
                val stream = streamUriExtra(intent)
                val type = intent.type ?: ""
                if (stream != null && isNoteShare(stream, type)) {
                    // BOOX Notes .note share (v0.5.0). Bytes go to JS,
                    // which parses; a non-note octet-stream/zip share
                    // degrades to the plain-asset offer there.
                    Thread {
                        try {
                            val item = readNoteShare(stream)
                            if (item != null) {
                                stashShare(
                                    JSONObject()
                                        .put("kind", "booxnote")
                                        .put("name", item.first)
                                        .put("base64", item.second)
                                        .toString()
                                )
                            }
                        } catch (e: Exception) { /* unreadable share: drop */ }
                    }.start()
                } else if (stream != null && type.startsWith("image/")) {
                    Thread {
                        try {
                            val img = encodeImage(stream, "photo.jpg")
                            stashShare(
                                JSONObject()
                                    .put("kind", "image")
                                    .put("name", img.name)
                                    .put("mime", img.mime)
                                    .put("base64", img.base64)
                                    .toString()
                            )
                        } catch (e: Exception) { /* unreadable share: drop */ }
                    }.start()
                } else {
                    // Text (a shared URL stays kind=text; JS decides).
                    val subject =
                        intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString() ?: ""
                    val text =
                        intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() ?: ""
                    if (subject.isEmpty() && text.isEmpty()) return
                    stashShare(
                        JSONObject()
                            .put("kind", "text")
                            .put("subject", subject)
                            .put("text", text)
                            .toString()
                    )
                }
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val streams = streamUriListExtra(intent).take(MAX_SHARED_IMAGES)
                if (streams.isEmpty()) return
                val type = intent.type ?: ""
                Thread {
                    val items = JSONArray()
                    var notes = 0
                    for (uri in streams) {
                        try {
                            if (isNoteShare(uri, type)) {
                                val item = readNoteShare(uri) ?: continue
                                items.put(
                                    JSONObject()
                                        .put("name", item.first)
                                        .put("base64", item.second)
                                )
                                notes++
                            } else {
                                val img = encodeImage(uri, "photo.jpg")
                                items.put(
                                    JSONObject()
                                        .put("name", img.name)
                                        .put("mime", img.mime)
                                        .put("base64", img.base64)
                                )
                            }
                        } catch (e: Exception) { /* skip unreadable item */ }
                    }
                    if (items.length() > 0) {
                        stashShare(
                            JSONObject()
                                .put(
                                    "kind",
                                    if (notes == items.length()) "booxnotes"
                                    else "images"
                                )
                                .put("items", items)
                                .toString()
                        )
                    }
                }.start()
            }
            else -> return
        }
        // Warm start: JS is already listening. Cold start: the stash is
        // consumed after boot; firing anyway is harmless (the event is a
        // no-op until MPAndroidEvents exists) and covers the async image
        // case where encoding finishes after JS boot.
        if (fromNewIntent) callJsEvent("onShareReady", "")
    }

    private fun stashShare(json: String) {
        synchronized(pendingLock) { pendingShareJson = json }
        // Covers async (image) shares finishing after JS boot on a cold
        // start; on a warm start this may double-fire with the immediate
        // event in handleShareIntent — JS consumeShare() is idempotent
        // (second call returns null).
        callJsEvent("onShareReady", "")
    }

    /**
     * A share is a Boox-note candidate when the stream name ends in
     * .note, or the declared type is the generic binary/zip type
     * BOOX Notes shares with. Images are excluded first so a photo
     * share can never be misrouted.
     */
    private fun isNoteShare(uri: Uri, type: String): Boolean {
        if (type.startsWith("image/")) return false
        val name = displayNameFor(uri)?.lowercase() ?: ""
        return name.endsWith(".note") ||
            type == "application/octet-stream" || type == "application/zip"
    }

    /** Read a shared .note (cap 25 MB) as name + base64 for JS. */
    private fun readNoteShare(uri: Uri): Pair<String, String>? {
        val name = displayNameFor(uri)?.takeIf { it.isNotBlank() } ?: "note.note"
        val bytes = contentResolver.openInputStream(uri)?.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(64 * 1024)
            var total = 0
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                total += n
                if (total > 25 * 1024 * 1024) return null
                out.write(buf, 0, n)
            }
            out.toByteArray()
        } ?: return null
        return name to Base64.encodeToString(bytes, Base64.NO_WRAP)
    }

    private fun displayNameFor(uri: Uri): String? = try {
        contentResolver.query(
            uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null
        )?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
    } catch (e: Exception) { null }

    private fun streamUriExtra(intent: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
        }

    private fun streamUriListExtra(intent: Intent): List<Uri> =
        if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                ?: emptyList()
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
                ?: emptyList()
        }

    // ---------- Image read / downscale / encode ----------

    private data class EncodedImage(val name: String, val mime: String, val base64: String)

    private fun displayName(uri: Uri): String? = try {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
            ?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) cursor.getString(idx) else null
                } else null
            }
    } catch (e: Exception) { null }

    /**
     * Read an image URI and return base64 (NO_WRAP), downscaling the long
     * edge to the synced image-import cap (default 2048px, 0 = original)
     * and re-encoding JPEG at the synced quality (default q88). PNG
     * sources already within the cap stay PNG. EXIF orientation is
     * applied before re-encode so camera photos are not sideways once
     * EXIF is stripped. Runs on a background thread.
     */
    private fun imageMaxEdge(): Int =
        getSharedPreferences(PREFS, MODE_PRIVATE)
            .getInt(PREF_IMG_MAX_DIM, MAX_IMAGE_EDGE)
            .let { if (it == 0) 0 else it.coerceIn(256, 8192) }

    private fun imageJpegQuality(): Int =
        getSharedPreferences(PREFS, MODE_PRIVATE)
            .getInt(PREF_IMG_QUALITY, DEFAULT_IMG_QUALITY)
            .coerceIn(40, 100)

    private fun encodeImage(uri: Uri, fallbackName: String): EncodedImage {
        val maxEdge = imageMaxEdge()
        val jpegQuality = imageJpegQuality()
        val sourceMime = contentResolver.getType(uri) ?: "image/jpeg"
        val rawName = displayName(uri) ?: fallbackName

        // Bounds first so a huge photo never decodes at full size.
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, bounds)
        } ?: throw IllegalStateException("could not open image")
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            throw IllegalStateException("not a readable image")
        }
        val longEdge = maxOf(bounds.outWidth, bounds.outHeight)
        val rotation = exifRotationDegrees(uri)

        if (sourceMime == "image/png" && (maxEdge == 0 || longEdge <= maxEdge) && rotation == 0) {
            val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() }
                ?: throw IllegalStateException("could not open image")
            return EncodedImage(
                withExtension(rawName, "png"), "image/png",
                Base64.encodeToString(bytes, Base64.NO_WRAP)
            )
        }

        var sample = 1
        if (maxEdge > 0) {
            while (longEdge / (sample * 2) >= maxEdge) sample *= 2
        }
        val opts = BitmapFactory.Options().apply { inSampleSize = sample }
        var bitmap = contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, opts)
        } ?: throw IllegalStateException("could not decode image")

        if (rotation != 0) {
            val matrix = Matrix().apply { postRotate(rotation.toFloat()) }
            val rotated = Bitmap.createBitmap(
                bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true
            )
            if (rotated !== bitmap) bitmap.recycle()
            bitmap = rotated
        }
        val edge = maxOf(bitmap.width, bitmap.height)
        if (maxEdge > 0 && edge > maxEdge) {
            val scale = maxEdge.toFloat() / edge
            val scaled = Bitmap.createScaledBitmap(
                bitmap,
                (bitmap.width * scale).toInt().coerceAtLeast(1),
                (bitmap.height * scale).toInt().coerceAtLeast(1),
                true
            )
            if (scaled !== bitmap) bitmap.recycle()
            bitmap = scaled
        }

        val keepPng = sourceMime == "image/png" && (maxEdge == 0 || longEdge <= maxEdge)
        val out = ByteArrayOutputStream()
        if (keepPng) {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        } else {
            bitmap.compress(Bitmap.CompressFormat.JPEG, jpegQuality, out)
        }
        bitmap.recycle()
        return EncodedImage(
            withExtension(rawName, if (keepPng) "png" else "jpg"),
            if (keepPng) "image/png" else "image/jpeg",
            Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        )
    }

    private fun exifRotationDegrees(uri: Uri): Int = try {
        contentResolver.openInputStream(uri)?.use { stream ->
            when (ExifInterface(stream).getAttributeInt(
                ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL
            )) {
                ExifInterface.ORIENTATION_ROTATE_90 -> 90
                ExifInterface.ORIENTATION_ROTATE_180 -> 180
                ExifInterface.ORIENTATION_ROTATE_270 -> 270
                else -> 0
            }
        } ?: 0
    } catch (e: Exception) { 0 }

    private fun withExtension(name: String, ext: String): String {
        val base = name.substringBeforeLast('.', name).ifBlank { "photo" }
        return "$base.$ext"
    }

    // ---------- Activity results ----------

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        when (requestCode) {
            REQ_PICK_FOLDER -> {
                val uri = if (resultCode == RESULT_OK) data?.data else null
                if (uri != null) {
                    try {
                        contentResolver.takePersistableUriPermission(
                            uri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        )
                    } catch (e: Exception) { /* permission may still hold for this session */ }
                    folderStore.treeUri = uri
                    getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                        .putString(PREF_TREE_URI, uri.toString()).apply()
                }
                val status = JSONObject()
                    .put("connected", uri != null && folderStore.isConnected())
                    .put("name", folderStore.rootName() ?: JSONObject.NULL)
                callJsEvent("onFolderPicked", status.toString())
            }
            REQ_PICK_PHOTO -> {
                val uri = if (resultCode == RESULT_OK) data?.data else null
                when {
                    uri != null -> deliverPhoto(uri, "photo.jpg")
                    resultCode == RESULT_OK -> photoError("no image returned")
                    else -> photoError("cancelled")
                }
            }
            REQ_TAKE_PHOTO -> {
                val uri = pendingCameraUri
                val name = pendingCameraName ?: "photo.jpg"
                pendingCameraUri = null
                pendingCameraName = null
                when {
                    resultCode == RESULT_OK && uri != null -> deliverPhoto(uri, name)
                    resultCode == RESULT_OK -> photoError("no image returned")
                    else -> {
                        // Cancelled: remove the empty MediaStore entry.
                        if (uri != null) deleteMediaEntry(uri)
                        photoError("cancelled")
                    }
                }
            }
            REQ_CREATE_DOCUMENT -> {
                val uri = if (resultCode == RESULT_OK) data?.data else null
                val name = pendingDownloadName ?: "download"
                val bytes = pendingDownloadBytes
                pendingDownloadName = null
                pendingDownloadBytes = null
                when {
                    uri != null && bytes != null -> Thread {
                        try {
                            contentResolver.openOutputStream(uri, "wt")?.use {
                                it.write(bytes)
                            } ?: throw IllegalStateException("could not open destination")
                            callJsEvent(
                                "onDownloadSaved",
                                JSONObject()
                                    .put("ok", true)
                                    .put("name", displayName(uri) ?: name)
                                    .toString()
                            )
                        } catch (e: Exception) {
                            downloadError(e.message ?: "could not save file")
                        }
                    }.start()
                    resultCode == RESULT_OK -> downloadError("nothing to save")
                    else -> downloadError("cancelled")
                }
            }
            REQ_FILE_CHOOSER -> {
                val callback = fileChooserCallback
                fileChooserCallback = null
                val uris = if (resultCode == RESULT_OK && data != null) {
                    val clip = data.clipData
                    when {
                        clip != null && clip.itemCount > 0 ->
                            Array(clip.itemCount) { clip.getItemAt(it).uri }
                        data.data != null -> arrayOf(data.data!!)
                        else -> null
                    }
                } else null
                callback?.onReceiveValue(uris)
            }
        }
    }

    // ---------- Voice recording (Stage C 23) ----------
    // RECORD_AUDIO is requested contextually, only when JS asks to
    // start the first recording. BOOX never reaches here (the web
    // side hides the record entry there), and the guard below is
    // belt-and-braces.

    private fun voiceError(message: String) {
        callJsEvent(
            "onVoiceRecorded",
            JSONObject().put("ok", false).put("error", message).toString()
        )
    }

    private fun startVoiceRecording() {
        if (deviceClass == "boox") {
            voiceError("recording is not offered on this device")
            return
        }
        if (voiceRecorder != null) return // already recording
        if (Build.VERSION.SDK_INT >= 23 &&
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
                PackageManager.PERMISSION_GRANTED
        ) {
            voiceStartPendingPermission = true
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_RECORD_AUDIO)
            return
        }
        beginVoiceRecording()
    }

    private fun beginVoiceRecording() {
        val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
        val file = File(cacheDir, "voice-note-$stamp.m4a")
        val recorder = if (Build.VERSION.SDK_INT >= 31) {
            MediaRecorder(this)
        } else {
            @Suppress("DEPRECATION") MediaRecorder()
        }
        try {
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.setAudioEncodingBitRate(64000)
            recorder.setAudioSamplingRate(44100)
            recorder.setMaxDuration(10 * 60 * 1000)
            recorder.setOutputFile(file.absolutePath)
            recorder.setOnInfoListener { _, what, _ ->
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) {
                    stopVoiceRecording()
                }
            }
            recorder.prepare()
            recorder.start()
        } catch (e: Exception) {
            try { recorder.release() } catch (e2: Exception) {}
            voiceError("microphone unavailable")
            return
        }
        voiceRecorder = recorder
        voiceFile = file
        voiceStartedAt = System.currentTimeMillis()
    }

    private fun stopVoiceRecording() {
        val recorder = voiceRecorder
        val file = voiceFile
        voiceRecorder = null
        voiceFile = null
        if (recorder == null || file == null) {
            voiceError("not recording")
            return
        }
        val durationMs = System.currentTimeMillis() - voiceStartedAt
        try {
            recorder.stop()
        } catch (e: Exception) {
            // Stop too soon after start: no valid audio was captured.
            try { recorder.release() } catch (e2: Exception) {}
            file.delete()
            voiceError("recording too short")
            return
        }
        try { recorder.release() } catch (e: Exception) {}
        Thread {
            try {
                val bytes = file.readBytes()
                file.delete()
                if (bytes.isEmpty()) {
                    voiceError("recording was empty")
                    return@Thread
                }
                callJsEvent(
                    "onVoiceRecorded",
                    JSONObject()
                        .put("ok", true)
                        .put("name", file.name)
                        .put("mime", "audio/mp4")
                        .put("durationMs", durationMs)
                        .put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                        .toString()
                )
            } catch (e: Exception) {
                voiceError(e.message ?: "could not read recording")
            }
        }.start()
    }

    override fun onRequestPermissionsResult(
        requestCode: Int, permissions: Array<out String>, grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_RECORD_AUDIO && voiceStartPendingPermission) {
            voiceStartPendingPermission = false
            if (grantResults.isNotEmpty() &&
                grantResults[0] == PackageManager.PERMISSION_GRANTED
            ) {
                beginVoiceRecording()
            } else {
                voiceError("microphone permission not granted")
            }
        }
        // POST_NOTIFICATIONS denial needs no action: reminders stay
        // scheduled in-app (overdue highlighting) and simply do not
        // post until the user allows notifications.
    }

    // ---------- Crash capture (only reproduction evidence without logcat) ----------

    private fun crashFile() = File(filesDir, "last-crash.txt")

    private fun installCrashCapture() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                val sw = StringWriter()
                error.printStackTrace(PrintWriter(sw))
                crashFile().writeText(sw.toString())
            } catch (e: Exception) {}
            previous?.uncaughtException(thread, error)
        }
    }

    private fun showPreviousCrashIfAny() {
        try {
            val f = crashFile()
            if (!f.exists()) return
            val text = f.readText().take(4000)
            f.delete()
            AlertDialog.Builder(this)
                .setTitle("Maker Place crashed last time")
                .setMessage(text)
                .setPositiveButton("OK", null)
                .show()
        } catch (e: Exception) {}
    }

    override fun onPause() {
        // v0.5.2 bugfix: raw drawing/scribble must never stay armed
        // while another activity is foreground. Owner report: tag
        // tap -> Notes "file type is not supported" -> back in Maker
        // Place pen drew everywhere, nothing selectable. There was
        // no onPause handling at all; firmware pen capture outlived
        // the window focus change. Disarm here; JS re-arms on resume.
        try { inkOverlay?.forceDisarm() } catch (e: Exception) {}
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        // Tell JS native ink was force-disarmed so its handshake
        // state resets and syncNativeInk re-arms cleanly (or stays
        // off if a modal/tool change happened meanwhile).
        callJsEvent("onAppResume", "")
    }

    override fun onDestroy() {
        unregisterPredictiveBack()
        try { inkOverlay?.shutdown() } catch (e: Exception) {}
        fileChooserCallback?.onReceiveValue(null)
        fileChooserCallback = null
        try { voiceRecorder?.release() } catch (e: Exception) {}
        voiceRecorder = null
        voiceFile?.delete()
        voiceFile = null
        webView?.destroy()
        super.onDestroy()
    }

    // ---------- JS bridge (window.MPAndroid) ----------

    inner class MpBridge {
        @JavascriptInterface
        fun deviceInfo(): String {
            val cfg = resources.configuration
            return JSONObject()
                .put("deviceClass", deviceClass)
                .put("onyxProbe", onyxProbe)
                .put("manufacturer", Build.MANUFACTURER ?: "")
                .put("model", Build.MODEL ?: "")
                .put("smallestWidthDp", cfg.smallestScreenWidthDp)
                .put("widthDp", cfg.screenWidthDp)
                .put("heightDp", cfg.screenHeightDp)
                .put("systemDark", systemDark())
                .put("version", APP_VERSION)
                .toString()
        }

        /** Stage D 39: JS pushes the synced image-import setting;
         *  persisted so cold-start share/camera encodes honour it
         *  before JS next boots. */
        @JavascriptInterface
        fun setImageImportSettings(maxDim: Int, quality: Int) {
            val dim = if (maxDim == 0) 0 else maxDim.coerceIn(256, 8192)
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putInt(PREF_IMG_MAX_DIM, dim)
                .putInt(PREF_IMG_QUALITY, quality.coerceIn(40, 100))
                .apply()
        }

        @JavascriptInterface
        fun pickPhoto() {
            runOnUiThread { launchPhotoPicker() }
        }

        @JavascriptInterface
        fun takePhoto() {
            runOnUiThread { launchCamera() }
        }

        /** Stage C 23: start native voice recording (permission is
         *  requested here, contextually, on first use). */
        @JavascriptInterface
        fun startVoiceRecording() {
            runOnUiThread { this@MainActivity.startVoiceRecording() }
        }

        /** Stage C 23: stop and deliver via onVoiceRecorded. */
        @JavascriptInterface
        fun stopVoiceRecording() {
            runOnUiThread { this@MainActivity.stopVoiceRecording() }
        }

        /**
         * Stage C 26: schedule an inexact due-date reminder
         * (phone only). POST_NOTIFICATIONS is requested
         * contextually the first time a reminder is scheduled.
         */
        @JavascriptInterface
        fun scheduleReminder(id: String, atMs: Long, title: String, body: String) {
            if (deviceClass != "phone") return
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= 33 &&
                    checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
                        PackageManager.PERMISSION_GRANTED
                ) {
                    requestPermissions(
                        arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                        REQ_POST_NOTIFICATIONS
                    )
                }
                ReminderStore.ensureChannel(this@MainActivity)
                ReminderStore.schedule(this@MainActivity, id, atMs, title, body)
            }
        }

        @JavascriptInterface
        fun cancelReminder(id: String) {
            if (deviceClass != "phone") return
            ReminderStore.cancel(this@MainActivity, id)
        }

        @JavascriptInterface
        fun saveDownload(name: String, mime: String, base64: String) {
            val bytes = try {
                Base64.decode(base64, Base64.DEFAULT)
            } catch (e: Exception) {
                downloadError("invalid download data")
                return
            }
            runOnUiThread { launchCreateDocument(name, mime, bytes) }
        }

        @JavascriptInterface
        fun consumeShare(): String? = synchronized(pendingLock) {
            val share = pendingShareJson
            pendingShareJson = null
            share
        }

        @JavascriptInterface
        fun consumeAction(): String? = synchronized(pendingLock) {
            val action = pendingAction
            pendingAction = null
            action
        }

        /**
         * Open a URL in the system browser (Stage B item 21: the
         * update prompt's release page). Restricted to https on
         * github.com so the bridge can never become a general
         * intent launcher for page content.
         */
        @JavascriptInterface
        fun openExternal(url: String) {
            val uri = try { Uri.parse(url) } catch (e: Exception) { return }
            if (uri.scheme != "https" || uri.host != "github.com") return
            runOnUiThread {
                try { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                catch (e: Exception) {}
            }
        }

        /**
         * Launch the Notes app via its launcher intent (exported by
         * definition). Candidates: com.onyx first, then any visible
         * com.onyx* package whose label mentions Notes. Records
         * attempts in diagnostics; returns "notes-launch:<pkg>" or
         * "failed".
         */
        private fun launchNotesApp(attempts: StringBuilder): String {
            val pkgs = LinkedHashSet<String>()
            pkgs.add("com.onyx")
            try {
                for (pi in packageManager.getInstalledPackages(0)) {
                    val label = try {
                        packageManager.getApplicationLabel(pi.applicationInfo).toString()
                    } catch (e: Exception) { "" }
                    if (pi.packageName.startsWith("com.onyx") &&
                        label.contains("note", true)) pkgs.add(pi.packageName)
                }
            } catch (e: Exception) {}
            attempts.append("notes-pkgs[").append(pkgs.joinToString(",")).append("];")
            for (pkg in pkgs) {
                val launch = try {
                    packageManager.getLaunchIntentForPackage(pkg)
                } catch (e: Exception) { null }
                if (launch == null) {
                    attempts.append("launch-intent:$pkg:none;")
                    continue
                }
                try {
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(launch)
                    attempts.append("launch-intent:$pkg:ok;")
                    return "notes-launch:$pkg"
                } catch (e: Exception) {
                    attempts.append("launch-intent:$pkg:threw;")
                    lastBooxOpenError = "notes launch $pkg: ${e.message}"
                }
            }
            return "failed"
        }

        /** Boox tag sheet option: open the Notes app itself. */
        @JavascriptInterface
        fun openNotesApp(): String {
            booxTagOpens++
            runOnUiThread { try { inkOverlay?.forceDisarm() } catch (e: Exception) {} }
            val attempts = StringBuilder("open-notes-app;")
            val r = launchNotesApp(attempts)
            lastBooxOpenPath = r
            lastBooxOpenAttempts = attempts.toString().take(900)
            return r
        }

        /**
         * Boox tag sheet option: open BOOX's built-in Storage app
         * so the copied .note in Download/MakerPlace can be tapped
         * to restore in Notes. v0.5.5 device evidence: BOOX
         * Storage restores .note correctly, while system Files
         * hands the tap to NeoReader (kreader) and errors. Order:
         * BOOX Storage -> generic Downloads VIEW (non-Onyx handler)
         * -> DocumentsUI last. Never launch NeoReader/kreader.
         * Each step recorded in diagnostics; returns
         * "storage:<what>" or "failed".
         */
        @JavascriptInterface
        fun openStorageApp(): String {
            runOnUiThread { try { inkOverlay?.forceDisarm() } catch (e: Exception) {} }
            val attempts = StringBuilder(lastBooxOpenAttempts)
            attempts.append("open-storage;")
            fun tryIntent(label: String, intent: Intent): Boolean {
                val resolves = try {
                    packageManager.queryIntentActivities(intent, 0).isNotEmpty()
                } catch (e: Exception) { false }
                if (!resolves) {
                    attempts.append("storage:$label:noresolve;")
                    return false
                }
                return try {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(intent)
                    attempts.append("storage:$label:ok;")
                    true
                } catch (e: Exception) {
                    attempts.append("storage:$label:threw;")
                    lastBooxOpenError = "storage $label: ${e.message}"
                    false
                }
            }
            var done: String? = null
            // 0. v0.5.7: VIEW the copied file itself, package-locked
            // to com.onyx (launcher/Storage owner). No documented
            // Storage-tab extras exist, so none are invented. Only
            // fired if an exported com.onyx activity resolves it;
            // recorded either way.
            if (lastCopiedNoteUri.isEmpty()) {
                attempts.append("storage:view-file:no-uri;")
            } else {
                val view = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(Uri.parse(lastCopiedNoteUri),
                        "application/octet-stream")
                    setPackage("com.onyx")
                    addCategory(Intent.CATEGORY_DEFAULT)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    clipData = ClipData.newRawUri("note",
                        Uri.parse(lastCopiedNoteUri))
                }
                val handlers = try {
                    packageManager.queryIntentActivities(view, 0)
                } catch (e: Exception) { emptyList() }
                attempts.append("view-file-handlers[")
                    .append(handlers.joinToString(",") {
                        it.activityInfo.packageName + "/" +
                        it.activityInfo.name.substringAfterLast('.') +
                        if (it.activityInfo.exported) ":exp" else ":noexp"
                    }).append("];")
                if (handlers.any { it.activityInfo.exported }) {
                    if (tryIntent("view-file", view))
                        done = "storage:view-file"
                } else {
                    attempts.append("storage:view-file:noresolve;")
                }
            }
            // 1. BOOX Storage. v0.5.5 device evidence: discovery
            // found zero packages (Android 11+ visibility; manifest
            // now declares MAIN/LAUNCHER queries). No separate
            // Storage package is documented -- Storage appears to
            // be part of the com.onyx launcher app -- so probe
            // candidate packages, then scan launchable com.onyx*
            // packages, recording all of them for diagnostics.
            val onyxPkgs = LinkedHashSet<String>()
            try {
                val main = Intent(Intent.ACTION_MAIN)
                    .addCategory(Intent.CATEGORY_LAUNCHER)
                for (ri in packageManager.queryIntentActivities(main, 0)) {
                    val p = ri.activityInfo.packageName
                    if (p.startsWith("com.onyx")) onyxPkgs.add(p)
                }
            } catch (e: Exception) {}
            attempts.append("onyx-pkgs[")
                .append(onyxPkgs.joinToString(",")).append("];")
            val pkgs = LinkedHashSet<String>()
            // Candidate packages first (queries-declared).
            for (cand in listOf("com.onyx.filemanager",
                    "com.onyx.storage", "com.onyx.android.filemanager")) {
                val has = try {
                    packageManager.getLaunchIntentForPackage(cand) != null
                } catch (e: Exception) { false }
                attempts.append("storage-cand:$cand:")
                    .append(if (has) "launchable" else "none").append(";")
                if (has) pkgs.add(cand)
            }
            try {
                for (pi in packageManager.getInstalledPackages(0)) {
                    val label = try {
                        packageManager.getApplicationLabel(pi.applicationInfo).toString()
                    } catch (e: Exception) { "" }
                    val hay = (pi.packageName + " " + label).lowercase()
                    if (pi.packageName.startsWith("com.onyx") &&
                        ("storage" in hay || "file" in hay) &&
                        "kreader" !in hay && "reader" !in hay &&
                        "library" !in hay && "note" !in hay)
                        pkgs.add(pi.packageName)
                }
            } catch (e: Exception) {}
            // Storage tab lives in the com.onyx launcher on known
            // firmware; launching home beats Files/NeoReader.
            if ("com.onyx" in onyxPkgs) pkgs.add("com.onyx")
            attempts.append("storage-pkgs[").append(pkgs.joinToString(",")).append("];")
            for (pkg in if (done == null) pkgs else emptySet()) {
                val launch = try {
                    packageManager.getLaunchIntentForPackage(pkg)
                } catch (e: Exception) { null }
                if (launch == null) {
                    attempts.append("storage-launch:$pkg:none;")
                    continue
                }
                if (tryIntent("launch:$pkg", launch)) {
                    done = "storage:$pkg"
                    break
                }
            }
            // 2. Generic Downloads view via a non-Onyx handler.
            if (done == null) {
                val intent = Intent(Intent.ACTION_VIEW,
                    Uri.parse("content://downloads/my_downloads"))
                val handlers = try {
                    packageManager.queryIntentActivities(intent, 0)
                } catch (e: Exception) { emptyList() }
                attempts.append("downloads-handlers[")
                    .append(handlers.joinToString(",") {
                        it.activityInfo.packageName }).append("];")
                val pick = handlers.firstOrNull {
                    !it.activityInfo.packageName.startsWith("com.onyx") &&
                    it.activityInfo.exported
                }
                if (pick == null) {
                    attempts.append("storage:downloads-view:no-non-onyx-handler;")
                } else {
                    intent.setClassName(pick.activityInfo.packageName,
                        pick.activityInfo.name)
                    if (tryIntent("downloads-view:" +
                            pick.activityInfo.packageName, intent))
                        done = "storage:downloads-view:" +
                            pick.activityInfo.packageName
                }
            }
            // 3. DocumentsUI last (Files routes .note to NeoReader,
            // but it beats nothing).
            if (done == null) {
                val launch = try {
                    packageManager.getLaunchIntentForPackage("com.android.documentsui")
                } catch (e: Exception) { null }
                if (launch == null) {
                    attempts.append("storage:documentsui:none;")
                } else if (tryIntent("documentsui", launch)) {
                    done = "storage:documentsui"
                }
            }
            lastBooxOpenAttempts = attempts.toString().take(900)
            if (done != null) lastBooxOpenPath = done
            return done ?: "failed"
        }

        /**
         * Boox tag: open the stored source .note in BOOX Notes.
         * v0.5.2 device evidence: com.onyx/.common.note.ui.NoteActivity
         * is NOT exported (explicit intents throw SecurityException;
         * resolving != launchable), and the only resolver handler was
         * com.google.android.gms, which answered "Format is not
         * supported". No documented exported .note intent exists
         * (BOOX docs: restore by opening the .note from Storage), so
         * v0.5.3 discovers handlers at runtime, launches ONLY exported
         * com.onyx* handlers, records every discovered handler in
         * diagnostics, and falls back to launching the Notes app via
         * its launcher intent. Never hand a .note to a non-Onyx app.
         * v0.5.4: device evidence shows the only exported com.onyx*
         * handler is kreader (ebook reader) -- denylisted below; the
         * tag UI now goes straight to the Storage-restore sheet and
         * this direct-open path is retained only for diagnostics /
         * future firmware that may export a real Notes handler.
         */
        @JavascriptInterface
        fun openBooxNote(rel: String, base64: String, fileName: String): String {
            booxTagOpens++
            runOnUiThread { try { inkOverlay?.forceDisarm() } catch (e: Exception) {} }
            val attempts = StringBuilder()
            var uri: Uri? = if (rel.isNotEmpty()) folderStore.documentUriFor(rel) else null
            if (uri != null) attempts.append("saf-uri;")
            if (uri == null && base64.isNotEmpty()) {
                uri = try {
                    var safe = fileName.replace(Regex("[^A-Za-z0-9._-]"), "_")
                        .ifBlank { "note.note" }
                    if (!safe.endsWith(".note", true)) safe += ".note"
                    val dir = File(cacheDir, "boox-notes")
                    dir.mkdirs()
                    val f = File(dir, safe)
                    f.writeBytes(Base64.decode(base64, Base64.DEFAULT))
                    attempts.append("cache-uri;")
                    Uri.parse("content://app.makerplace.boox.notes/$safe")
                } catch (e: Exception) {
                    lastBooxOpenError = "cache write: ${e.message}"
                    null
                }
            }
            if (uri != null) {
                val mimes = listOf("application/octet-stream", "application/zip", "*/*")
                // Discover first, launch second: record ALL handlers
                // (package/activity/exported) so a failed device test
                // is still conclusive.
                data class Handler(val mime: String, val pkg: String,
                                   val act: String, val exported: Boolean)
                val found = LinkedHashMap<String, Handler>()
                for (mime in mimes) {
                    val probe = Intent(Intent.ACTION_VIEW).apply {
                        setDataAndType(uri, mime)
                        addCategory(Intent.CATEGORY_DEFAULT)
                    }
                    val list = try {
                        packageManager.queryIntentActivities(probe, 0)
                    } catch (e: Exception) { emptyList() }
                    for (ri in list) {
                        val ai = ri.activityInfo
                        if (ai.packageName == packageName) continue
                        val key = ai.packageName + "/" + ai.name
                        if (!found.containsKey(key)) {
                            found[key] = Handler(mime, ai.packageName, ai.name, ai.exported)
                        }
                    }
                }
                attempts.append("handlers[").append(
                    if (found.isEmpty()) "none" else found.values.joinToString(",") {
                        it.pkg + "/" + it.act.substringAfterLast('.') +
                            ":" + it.mime.substringAfterLast('/') +
                            if (it.exported) ":exp" else ":noexp"
                    }
                ).append("];")
                // Denylist (v0.5.4, owner device evidence Dec 12 2026):
                // the ONLY exported com.onyx* VIEW handler on the
                // NoteAir3C is com.onyx.kreader/ReaderHomeActivity --
                // the ebook reader, not Notes. Launching it with a
                // .note is wrong; no exported Notes .note handler
                // exists on this firmware. Exclude reader/library
                // handlers from launch candidates (still recorded in
                // the handlers[...] diagnostics list above).
                fun denied(h: Handler): Boolean {
                    val hay = (h.pkg + "/" + h.act).lowercase()
                    return h.pkg == "com.onyx.kreader" ||
                        "kreader" in hay || "reader" in hay ||
                        "library" in hay
                }
                val candidates = found.values.filter {
                    it.exported && it.pkg.startsWith("com.onyx") && !denied(it)
                }
                val deniedFound = found.values.filter { denied(it) }
                if (deniedFound.isNotEmpty()) attempts.append("denied[")
                    .append(deniedFound.joinToString(",") { it.pkg })
                    .append("];")
                for (h in candidates) {
                    try {
                        val view = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(uri, h.mime)
                            component = ComponentName(h.pkg, h.act)
                            addFlags(
                                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                                    Intent.FLAG_ACTIVITY_NEW_TASK
                            )
                            clipData = android.content.ClipData.newRawUri("", uri)
                        }
                        startActivity(view)
                        attempts.append("launch:${h.pkg}/${h.act.substringAfterLast('.')}:ok;")
                        lastBooxOpenPath = "view-intent:${h.pkg}"
                        lastBooxOpenAttempts = attempts.toString().take(900)
                        return lastBooxOpenPath
                    } catch (e: Exception) {
                        attempts.append("launch:${h.pkg}:threw;")
                        lastBooxOpenError = "launch ${h.pkg}: ${e.message}"
                    }
                }
                if (candidates.isEmpty()) attempts.append("no-exported-onyx-handler;")
            } else {
                attempts.append("no-uri;")
            }
            // Fallback: launch the Notes app itself.
            val launched = launchNotesApp(attempts)
            if (launched != "failed") {
                lastBooxOpenPath = launched
                lastBooxOpenAttempts = attempts.toString().take(900)
                return launched
            }
            lastBooxOpenPath = "failed"
            lastBooxOpenAttempts = attempts.toString().take(900)
            return "failed"
        }

        /**
         * Copy the source .note into Downloads via MediaStore (own
         * insert, no permission on API 29+) so BOOX Storage restore
         * can reach it — the documented .note restore path.
         * Returns "downloads:<name>" or "failed:<reason>".
         */
        /**
         * v0.5.8: JS-side Boox Sketches save records its result in
         * the same diagnostics attempts string as tag opens.
         */
        @JavascriptInterface
        fun noteBooxDiag(msg: String) {
            val clean = msg.replace(Regex("[;\\n\\r]"), " ").take(200)
            lastBooxOpenAttempts =
                (lastBooxOpenAttempts + ";" + clean).takeLast(900)
            if (clean.startsWith("save-boox-sketches:ok:")) {
                lastBooxOpenPath = clean.removePrefix("save-boox-sketches:ok:")
            }
        }

        @JavascriptInterface
        fun copyBooxNoteToDownloads(rel: String, base64: String, fileName: String): String {
            val bytes: ByteArray = try {
                when {
                    base64.isNotEmpty() -> Base64.decode(base64, Base64.DEFAULT)
                    rel.isNotEmpty() -> {
                        val uri = folderStore.documentUriFor(rel)
                            ?: return "failed:no-file"
                        contentResolver.openInputStream(uri)?.use { it.readBytes() }
                            ?: return "failed:unreadable"
                    }
                    else -> return "failed:no-source"
                }
            } catch (e: Exception) {
                return "failed:${e.message}"
            }
            var safe = fileName.replace(Regex("[^A-Za-z0-9._-]"), "_")
                .ifBlank { "note.note" }
            if (!safe.endsWith(".note", true)) safe += ".note"
            val mime = "application/octet-stream"
            return try {
                val values = android.content.ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, safe)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, "Download/MakerPlace")
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = contentResolver.insert(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI, values
                ) ?: return "failed:insert"
                contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                    ?: return "failed:write"
                values.clear()
                values.put(MediaStore.Downloads.IS_PENDING, 0)
                contentResolver.update(uri, values, null, null)
                lastCopiedNoteUri = uri.toString()
                lastBooxOpenPath = "downloads:Download/MakerPlace/$safe"
                lastBooxOpenAttempts = (lastBooxOpenAttempts +
                    "copy-downloads:ok:$safe:mime=$mime;").take(900)
                "downloads:$safe"
            } catch (e: Exception) {
                "failed:${e.message}"
            }
        }

        /** v0.5.2 recovery: Settings "Reset pen overlay" button. */
        @JavascriptInterface
        fun resetInkOverlay(): String {
            runOnUiThread { try { inkOverlay?.forceDisarm() } catch (e: Exception) {} }
            callJsEvent("onAppResume", "")
            return "reset"
        }

        @JavascriptInterface
        fun haptic(kind: String) {
            // performHapticFeedback needs no permission (unlike
            // Vibrator / navigator.vibrate, which would need VIBRATE).
            val constant = when (kind) {
                "longPress", "long" -> HapticFeedbackConstants.LONG_PRESS
                "confirm" ->
                    if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM
                    else HapticFeedbackConstants.CONTEXT_CLICK
                "reject" ->
                    if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.REJECT
                    else HapticFeedbackConstants.LONG_PRESS
                else -> HapticFeedbackConstants.CONTEXT_CLICK
            }
            runOnUiThread {
                try { root.performHapticFeedback(constant) } catch (e: Exception) {}
            }
        }

        @JavascriptInterface
        fun folderStatus(): String = JSONObject()
            .put("connected", folderStore.isConnected())
            .put("name", folderStore.rootName() ?: JSONObject.NULL)
            .toString()

        @JavascriptInterface
        fun pickFolder() {
            runOnUiThread { launchFolderPicker() }
        }

        @JavascriptInterface
        fun listDir(rel: String): String = folderStore.listDirJson(rel)

        @JavascriptInterface
        fun readText(rel: String): String? = folderStore.readText(rel)

        @JavascriptInterface
        fun fileMtime(rel: String): Long = folderStore.fileMtime(rel)

        @JavascriptInterface
        fun writeText(rel: String, text: String): Boolean = folderStore.writeText(rel, text)

        @JavascriptInterface
        fun readBase64(rel: String): String? = folderStore.readBase64(rel)

        @JavascriptInterface
        fun writeBase64(rel: String, b64: String): Boolean = folderStore.writeBase64(rel, b64)

        @JavascriptInterface
        fun deleteFile(rel: String): Boolean = folderStore.deleteFile(rel)

        @JavascriptInterface
        fun mkdirs(rel: String): Boolean = folderStore.mkdirs(rel)

        @JavascriptInterface
        fun diagnostics(): String {
            // Ink keys keep their names/types on every class; without an
            // overlay (phone/other) they report the overlay's initial
            // values so existing JS diagnostics code cannot break.
            val ink = inkOverlay
            return JSONObject()
                .put("deviceClass", deviceClass)
                .put("manufacturer", Build.MANUFACTURER ?: "")
                .put("model", Build.MODEL ?: "")
                .put("onyxSdk", ink?.onyxDetected() ?: false)
                .put("rawInk", ink?.rawInkActive() ?: false)
                .put("rawInkState", ink?.inkState() ?: "not armed")
                .put("lastInkError", ink?.lastInkError ?: JSONObject.NULL)
                .put("strokesBegun", ink?.strokesBegun ?: 0)
                .put("strokesEnded", ink?.strokesEnded ?: 0)
                .put("pointsReceived", ink?.pointsReceived ?: 0)
                .put(
                    "avgPointsPerStroke",
                    if ((ink?.strokesEnded ?: 0) > 0)
                        (ink?.pointsReceived ?: 0) / (ink?.strokesEnded ?: 1) else 0
                )
                .put("lastCommitMs", ink?.lastCommitMs ?: -1L)
                .put("lastStrokePoints", ink?.lastStrokePoints ?: 0)
                .put("scribbleMode", ink?.scribbleMode ?: "off")
                .put("epdSystemMode", ink?.epdSystemMode() ?: "?")
                .put("epdViewMode", ink?.epdViewMode() ?: "?")
                // v0.1.3 touch-routing / EPD-scope diagnostics (added keys
                // only; existing keys unchanged).
                .put("overlayIntercepting", ink?.overlayIntercepting() ?: false)
                .put("outsideTapsPassedThrough", ink?.outsideTapsPassedThrough ?: 0)
                .put("lastOutsideTapTool", ink?.lastOutsideTapTool ?: "none")
                .put("insideStrokesCaptured", ink?.insideStrokesCaptured ?: 0)
                .put("lastDispatchDecision", ink?.lastDispatchDecision ?: "none")
                .put("scribbleTarget", ink?.scribbleTarget() ?: "none")
                .put("duTarget", ink?.duTarget() ?: "none")
                .put("canvasRectDevice", ink?.canvasRectDeviceString() ?: JSONObject.NULL)
                .put("epdRootMode", ink?.epdRootMode() ?: "?")
                .put("duplicatePointsDropped", ink?.duplicatePointsDropped ?: 0)
                // v0.1.4: live-settings re-arm + chip exclude-rect counters.
                .put("configRearms", ink?.configRearms ?: 0)
                .put("excludeTapsPassedThrough", ink?.excludeTapsPassedThrough ?: 0)
                // v0.1.5: thickness readback — what native received and
                // the live width in device px pushed into TouchHelper.
                .put("appliedLiveWidthPx", (ink?.appliedLiveWidthPx ?: 0f).toDouble())
                .put("configThickness", ink?.configThickness ?: 0.0)
                // v0.1.6: cycle discipline + quality region refresh.
                .put("rectOnlyApplies", ink?.rectOnlyApplies ?: 0)
                .put("coalescedConfigUpdates", ink?.coalescedConfigUpdates ?: 0)
                .put("lastCycleMs", ink?.lastCycleMs ?: -1L)
                .put("lastCycleReason", ink?.lastCycleReason ?: "none")
                .put("qualityRefreshes", ink?.qualityRefreshes ?: 0)
                .put("lastRefreshError", ink?.lastRefreshError ?: JSONObject.NULL)
                // v0.1.7: refresh troubleshooting instrumentation.
                .put("ackCount", ink?.ackCount ?: 0)
                .put("refreshAttempts", ink?.refreshAttempts ?: 0)
                .put("refreshSkipped", ink?.refreshSkipped ?: 0)
                .put("lastRefreshSkipReason", ink?.lastRefreshSkipReason ?: "none")
                .put("lastRefreshBbox", ink?.lastRefreshBbox ?: JSONObject.NULL)
                .put("lastAckToRefreshMs", ink?.lastAckToRefreshMs ?: -1L)
                .put("lastRefreshModes", ink?.lastRefreshModes ?: JSONObject.NULL)
                .put("refreshMethodProbe", ink?.refreshMethodProbe ?: JSONObject.NULL)
                .put("rootLocationOnScreen", ink?.rootLocationOnScreen ?: JSONObject.NULL)
                // v0.1.8: pressure factor readouts, scribble-exit refresh
                // counter, live exclude-rect count.
                .put("lastFactorMin", ink?.lastFactorMin ?: -1.0)
                .put("lastFactorMax", ink?.lastFactorMax ?: -1.0)
                .put("lastFactorAvg", ink?.lastFactorAvg ?: -1.0)
                .put("lastRawNormMin", ink?.lastRawNormMin ?: -1.0)
                .put("lastRawNormMax", ink?.lastRawNormMax ?: -1.0)
                .put("maxTouchPressure", ink?.maxTouchPressureDenominator ?: -1.0)
                .put("pressureSettings", ink?.lastPressureSettings ?: JSONObject.NULL)
                .put("scribbleRefreshExits", ink?.scribbleRefreshExits ?: 0)
                .put("excludeRectCount", ink?.excludeRectCount() ?: 0)
                .put("inkStyle", ink?.appliedInkStyle ?: "pencil")
                // v0.2.0: penbrush ink bitmap capture counters. A rising
                // bitmapErrors with lastBitmapError naming
                // UnsatisfiedLinkError means libneopen_jni.so failed to
                // load (JS is on hint-stroke fallback meanwhile).
                .put("bitmapsCaptured", ink?.bitmapsCaptured ?: 0)
                .put("lastBitmapKb", ink?.lastBitmapKb ?: 0.0)
                .put("bitmapErrors", ink?.bitmapErrors ?: 0)
                .put("lastBitmapError", ink?.lastBitmapError ?: JSONObject.NULL)
                .put("lastBitmapMs", ink?.lastBitmapMs ?: -1L)
                .put("hiddenApiBypass", hiddenApiBypass)
                .put("booxTagOpens", booxTagOpens)
                .put("lastBooxOpenPath", lastBooxOpenPath)
                .put("lastBooxOpenError", lastBooxOpenError)
                .put("lastBooxOpenAttempts", lastBooxOpenAttempts)
                .put("folder", folderStore.isConnected())
                .put("folderName", folderStore.rootName() ?: JSONObject.NULL)
                .put("version", APP_VERSION)
                .toString()
        }

        @JavascriptInterface
        fun inkSetActive(active: Boolean, configJson: String) {
            val overlay = inkOverlay ?: return
            runOnUiThread {
                val cfg = try { JSONObject(configJson) } catch (e: Exception) { null }
                overlay.setInkActive(active, cfg)
                overlay.visibility = View.VISIBLE
            }
        }

        @JavascriptInterface
        fun inkCommitAck() {
            inkOverlay?.ackCommit()
        }

        @JavascriptInterface
        fun inkUpdateConfig(configJson: String) {
            val overlay = inkOverlay ?: return
            runOnUiThread {
                val cfg = try { JSONObject(configJson) } catch (e: Exception) { null }
                if (cfg != null) overlay.updateConfig(cfg)
            }
        }
    }
}
