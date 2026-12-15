package app.makerplace.boox

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.util.Base64
import android.view.MotionEvent
import android.view.View
import com.onyx.android.sdk.api.device.epd.EpdController
import com.onyx.android.sdk.api.device.epd.UpdateMode
import com.onyx.android.sdk.base.data.TouchPoint as BaseTouchPoint
import com.onyx.android.sdk.data.note.TouchPoint
import com.onyx.android.sdk.pen.NeoBrushPen
import com.onyx.android.sdk.pen.NeoCharcoalPen
import com.onyx.android.sdk.pen.NeoCharcoalPenV2
import com.onyx.android.sdk.pen.NeoFountainPen
import com.onyx.android.sdk.pen.NeoMarkerPen
import com.onyx.android.sdk.pen.NeoPen
import com.onyx.android.sdk.pen.NeoPenConfig
import com.onyx.android.sdk.pen.NeoSquarePen
import com.onyx.android.sdk.pen.PenResult
import com.onyx.android.sdk.pen.RawInputCallback
import com.onyx.android.sdk.pen.TouchHelper
import com.onyx.android.sdk.pen.data.TouchPointList
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin

/**
 * Transparent native ink overlay above the WebView. Active only while the
 * sketch editor's Pen tool is selected (JS drives it via inkSetActive).
 * Stylus strokes are captured through the Onyx raw-drawing path so live ink
 * renders on the E Ink fast path; on pen-up the stroke is converted to
 * sketch world coordinates and handed to JS as a normal stroke item.
 * Only a stylus/eraser gesture that STARTS inside the canvas rect is
 * captured (and forwarded to TouchHelper for its whole life, even if
 * it moves outside). Finger touch anywhere, and stylus taps outside
 * the canvas rect, are never consumed here — they fall through to the
 * WebView for pan/zoom/UI, so toolbars/panels/tabs stay tappable with
 * finger AND pen while the Pen tool is armed (v0.1.3 fix: previously
 * every stylus touch anywhere was forwarded to TouchHelper, and
 * scribble mode was applied to the root container, which froze the
 * WebView's panel updates — see activate()). If the Onyx path fails
 * to initialise, the overlay
 * fails its readback, reports onInkError, and WebView ink takes over.
 * JS suppresses its own ink only after onInkReady (handshake).
 */
class InkOverlayView(context: Context) : View(context) {

    var onStrokeJson: ((String) -> Unit)? = null
    var onInkError: ((String) -> Unit)? = null
    var onInkReady: (() -> Unit)? = null

    private var helper: TouchHelper? = null
    @Volatile private var active = false
    @Volatile private var armed = false
    @Volatile private var config: JSONObject? = null

    // Diagnostics: never fail silently. Every init/activation exception
    // lands in lastInkError; callback counters prove whether the raw
    // reader ever delivered a point.
    @Volatile var lastInkError: String? = null
        private set
    @Volatile var strokesBegun = 0
        private set
    @Volatile var strokesEnded = 0
        private set
    @Volatile var pointsReceived = 0
        private set
    // Lag diagnostics (v0.1.2): scribble/fast EPD scheme state, EPD
    // update-mode readbacks, and pen-up -> JS-commit-ack duration.
    @Volatile var scribbleMode = "off"
        private set
    @Volatile var lastCommitMs = -1L
        private set
    @Volatile var lastStrokePoints = 0
        private set
    @Volatile private var penUpAtMs = 0L
    // Touch-routing diagnostics (v0.1.3): prove on device that
    // outside-canvas taps are passed to the WebView (and with which
    // tool — if a pen tap on a toolbar does not move this counter, the
    // firmware is swallowing it before dispatch) and that
    // inside-canvas stylus gestures are the only ones captured.
    @Volatile var outsideTapsPassedThrough = 0
        private set
    @Volatile var insideStrokesCaptured = 0
        private set
    @Volatile var lastOutsideTapTool = "none"
        private set
    @Volatile var lastDispatchDecision = "none"
        private set
    // True only while a captured inside-canvas stylus gesture is live.
    @Volatile private var gestureCaptured = false
    // Canvas rect in device px (config rect is CSS px; converted with
    // the config dpr in applyConfig). Overlay is full-screen at 0,0,
    // so MotionEvent coords are already in this space. Null until the
    // first successful applyConfig; unknown rect = pass everything
    // through (UI safety beats ink).
    @Volatile private var canvasRectDevice: Rect? = null
    // Canvas-overlay chip rects in device px (rotation lock / angle
    // chip, sent by JS in the ink config). A stylus ACTION_DOWN inside
    // one passes through to the WebView so the chip stays pen-tappable
    // while Pen is armed (v0.1.4; previously captured as a stroke dot).
    // Also handed to TouchHelper as setLimitRect exclude rects so the
    // firmware itself does not draw raw ink over the chips.
    @Volatile private var excludeRectsDevice: List<Rect> = emptyList()
    @Volatile var excludeTapsPassedThrough = 0
        private set
    // Config re-arm diagnostics (v0.1.4): how many times a live
    // settings change cycled raw drawing so the SDK would honour it.
    @Volatile var configRearms = 0
        private set
    // Thickness diagnostics (v0.1.5): what native last received and
    // pushed into TouchHelper, so the owner can read back whether a
    // thickness change reached the SDK and at what device-px width.
    @Volatile var appliedLiveWidthPx = 0f
        private set
    @Volatile var configThickness = 0.0
        private set
    // Live ink style diagnostics (v0.1.9): style last pushed into
    // TouchHelper from the JS config ("pencil" default).
    @Volatile var appliedInkStyle = "pencil"
        private set
    // Ink bitmap capture diagnostics (v0.2.0): committed strokes in
    // fountain/brush/marker/charcoal/charcoal2/square styles are
    // re-rendered with the Onyx penbrush Neo*Pen software renderers
    // and shipped to JS as a PNG bitmap in the onStroke payload, so
    // the committed stroke keeps the live ink's character instead of
    // the JS hint stroke's uniform polyline. Every failure (native
    // lib load, render throw, sanity bound) lands here and the
    // payload simply omits the bitmap — JS paints the hint stroke,
    // exactly the pre-v0.2.0 behaviour. Never blocks stroke commit.
    @Volatile var bitmapsCaptured = 0
        private set
    @Volatile var lastBitmapKb = 0.0
        private set
    @Volatile var bitmapErrors = 0
        private set
    @Volatile var lastBitmapError: String? = null
        private set
    @Volatile var lastBitmapMs = -1L
        private set
    // True between raw-drawing begin/end callbacks (reader thread).
    // A settings change arriving mid-stroke is deferred to pen-up:
    // cycling raw drawing under a live stroke would kill it.
    @Volatile private var strokeInProgress = false
    @Volatile private var pendingConfig: JSONObject? = null
    // Config-apply state (v0.1.6). lastAppliedConfig is what the
    // TouchHelper actually has; config may run ahead of it (JS-side
    // conversion/pressure shaping uses config immediately, the
    // helper apply is debounced/coalesced). v0.1.5 cycled
    // close/reopen on ANY rect/scale string change, and paint()
    // calls syncNativeInk() constantly with fractional CSS rects —
    // sub-pixel rect/scale jitter (panel reflow, scroll, resize
    // observer) therefore fired the heavy cycle over and over,
    // freezing interaction (owner: "pen pressure setting freezes").
    // Now only thickness/colour/scale-beyond-tolerance/dpr/
    // exclude-rects cycle; rect-only and pressure-shaping updates
    // apply live via setLimitRect or not at all.
    @Volatile private var lastAppliedConfig: JSONObject? = null
    @Volatile private var applyingCycle = false
    @Volatile private var pendingApplyConfig: JSONObject? = null
    @Volatile var rectOnlyApplies = 0
        private set
    @Volatile var coalescedConfigUpdates = 0
        private set
    @Volatile var lastCycleMs = -1L
        private set
    @Volatile var lastCycleReason = "none"
        private set
    // Quality region refresh after commit (v0.1.6): while Pen is
    // armed the root posts in DU (fast, ~1-bit), so a committed
    // stroke's per-point pressure width/anti-aliasing is not visible
    // until a tool switch restores quality mode. On commit ack we
    // GU-refresh just the stroke's bbox (union across rapid strokes).
    @Volatile var qualityRefreshes = 0
        private set
    @Volatile var lastRefreshError: String? = null
        private set
    @Volatile private var pendingRefreshRect: Rect? = null
    private var refreshRetries = 0
    // Refresh troubleshooting (v0.1.7): v0.1.6's GU region refresh
    // did not reveal pressure width on device. SDK evidence
    // (onyxsdk-device 1.3.7 bytecode): refreshScreenRegion is a
    // reflective call to the hidden firmware method
    // View.refreshScreen(int,int,int,int,int), invoked via
    // ReflectUtil.invokeMethodSafely — every failure is swallowed,
    // so "executed" in v0.1.6 only meant "called". These counters
    // split attempts/executed/skipped with reasons, and the probe
    // reports whether the hidden method exists on this firmware.
    @Volatile var ackCount = 0
        private set
    @Volatile var refreshAttempts = 0
        private set
    @Volatile var refreshSkipped = 0
        private set
    @Volatile var lastRefreshSkipReason = "none"
        private set
    @Volatile var lastRefreshBbox: String? = null
        private set
    @Volatile var lastAckToRefreshMs = -1L
        private set
    @Volatile var lastRefreshModes: String? = null
        private set
    @Volatile var refreshMethodProbe: String? = null
        private set
    @Volatile var rootLocationOnScreen: String? = null
        private set
    // Pressure factor diagnostics (v0.1.8): v0.1.7 device evidence
    // showed the quality refresh executing in GU with the correct
    // region, yet no width variation and no flicker. Either scribble
    // mode freezes the overlay layer region against re-post (refresh
    // sequence now exits scribble around the refresh), or the
    // per-point factors themselves are near-uniform. These readouts
    // settle the second suspect numerically: last stroke factor
    // min/max/avg (what JS stored per point), raw normalized
    // pressure min/max (pen pressure / denominator, before
    // gate/ramp/gain), the denominator, and the settings in force.
    // At gain 1 a light-to-hard stroke should span factor ~0.5-1.5.
    @Volatile var lastFactorMin = -1.0
        private set
    @Volatile var lastFactorMax = -1.0
        private set
    @Volatile var lastFactorAvg = -1.0
        private set
    @Volatile var lastRawNormMin = -1.0
        private set
    @Volatile var lastRawNormMax = -1.0
        private set
    @Volatile var maxTouchPressureDenominator = -1.0
        private set
    @Volatile var lastPressureSettings: String? = null
        private set
    // How many times the refresh sequence exited scribble mode
    // (v0.1.8), and whether scribble is currently suspended for a
    // refresh (re-entered on restore, or immediately if a stroke
    // begins during the window).
    @Volatile var scribbleRefreshExits = 0
        private set
    @Volatile private var scribbleSuspendedForRefresh = false
    @Volatile private var ackAtMs = 0L
    @Volatile private var refreshGeneration = 0
    // EPD state actually applied, so teardown resets exactly those
    // views even if a later step threw. Flags stay set on a failed
    // reset so the next disarm/shutdown retries instead of giving up.
    @Volatile private var scribbleOnOverlay = false
    @Volatile private var duTargetView: View? = null
    @Volatile private var duTargetLabel: String? = null

    fun overlayIntercepting(): Boolean = active && gestureCaptured

    fun scribbleTarget(): String = if (scribbleOnOverlay) "overlay" else "none"

    /** Exclude rects currently mirrored for dispatch (v0.1.8). */
    fun excludeRectCount(): Int = excludeRectsDevice.size

    fun duTarget(): String = duTargetLabel ?: "none"

    fun canvasRectDeviceString(): String? =
        canvasRectDevice?.let { "${it.left},${it.top},${it.right},${it.bottom}" }

    fun epdRootMode(): String = try {
        val r = parent as? View
        if (r == null) "?" else EpdController.getViewDefaultUpdateMode(r)?.name ?: "?"
    } catch (e: Throwable) { "err" }

    fun epdSystemMode(): String = try {
        EpdController.getSystemDefaultUpdateMode()?.name ?: "?"
    } catch (e: Throwable) { "err" }

    fun epdViewMode(): String = try {
        EpdController.getViewDefaultUpdateMode(this)?.name ?: "?"
    } catch (e: Throwable) { "err" }

    /**
     * JS calls this after a native stroke is committed + painted
     * (JS now acks after a double requestAnimationFrame, so the
     * WebView compositor has presented the committed pixels).
     * Native side adds a Choreographer frame + delay before the
     * first refresh and a second delayed pass, attacking the
     * timing candidate from both ends (v0.1.7).
     */
    fun ackCommit() {
        ackCount++
        ackAtMs = System.currentTimeMillis()
        val t = penUpAtMs
        if (t > 0) lastCommitMs = ackAtMs - t
        if (pendingRefreshRect != null) {
            refreshRetries = 0
            val gen = ++refreshGeneration
            removeCallbacks(qualityRefreshRunnable)
            removeCallbacks(secondRefreshRunnable)
            android.view.Choreographer.getInstance().postFrameCallback {
                postDelayed(qualityRefreshRunnable, 100)
            }
            postDelayed(secondRefreshRunnable, 350)
            // Generation guard: a newer ack supersedes this schedule.
            pendingRefreshGeneration = gen
        }
    }

    @Volatile private var pendingRefreshGeneration = 0
    @Volatile private var lastExecutedRefreshRect: Rect? = null

    private val qualityRefreshRunnable: Runnable = Runnable {
        executeQualityRefresh(secondPass = false)
    }

    private val secondRefreshRunnable: Runnable = Runnable {
        executeQualityRefresh(secondPass = true)
    }

    /**
     * One quality-refresh attempt. Mode attack (v0.1.7): while Pen
     * is armed the root's default update mode is DU, which may
     * downgrade/ignore a GU region refresh. So: temporarily set
     * the root default to GU, invalidate just the stroke region
     * (forces the WebView/root to re-post those pixels with a
     * grayscale waveform), call refreshScreenRegion with REGAL
     * (quality grayscale partial; GU fallback), then restore DU
     * after the frame has had time to post — only if still armed
     * and no newer refresh superseded this one.
     *
     * Scribble exit (v0.1.8): v0.1.7 on device executed this in GU
     * with the correct region and the firmware method present, yet
     * no variation and no flicker — the one state that never lifted
     * was scribble mode on the overlay (enablePost(overlay, 0)).
     * If that freezes the layer region against re-post, the refresh
     * has nothing new to show. So the sequence now exits scribble
     * first, refreshes, and re-enters scribble in the restore step
     * (450 ms, generation-guarded). If a stroke begins during the
     * window, onBeginRawDrawing re-enters scribble immediately so
     * live ink is unaffected. Region-scoped throughout; no
     * full-screen flash.
     */
    private fun executeQualityRefresh(secondPass: Boolean) {
        refreshAttempts++
        val rect = if (secondPass) {
            lastExecutedRefreshRect ?: pendingRefreshRect
        } else pendingRefreshRect
        if (rect == null) {
            refreshSkipped++
            lastRefreshSkipReason = "no-rect"
            return
        }
        if (!active || !armed) {
            // Tool switch already restored quality mode.
            refreshSkipped++
            lastRefreshSkipReason = "not-armed"
            if (!secondPass) pendingRefreshRect = null
            return
        }
        if (strokeInProgress) {
            // Never refresh under a live stroke; retain/union the
            // rect so the next ack's refresh covers it.
            refreshSkipped++
            lastRefreshSkipReason = "stroke-in-progress"
            val pending = pendingRefreshRect
            if (pending == null) pendingRefreshRect = Rect(rect)
            else if (pending !== rect) pending.union(rect)
            if (!secondPass && refreshRetries < 10) {
                refreshRetries++
                postDelayed(qualityRefreshRunnable, 150)
            }
            return
        }
        if (!secondPass) {
            pendingRefreshRect = null
            lastExecutedRefreshRect = Rect(rect)
        }
        val root = (parent as? View) ?: this
        lastRefreshBbox = "${rect.left},${rect.top},${rect.right},${rect.bottom}"
        lastAckToRefreshMs =
            if (ackAtMs > 0) System.currentTimeMillis() - ackAtMs else -1L
        // Exit scribble BEFORE the refresh (v0.1.8, see above);
        // modes are captured after the exit so diagnostics prove
        // scribble was off at refresh time.
        exitScribbleForRefresh()
        lastRefreshModes = "sys=${epdSystemMode()} root=${epdRootMode()} " +
            "view=${epdViewMode()} scribble=$scribbleMode"
        val loc = IntArray(2)
        try {
            root.getLocationOnScreen(loc)
            rootLocationOnScreen = "${loc[0]},${loc[1]} " +
                "${root.width}x${root.height}"
        } catch (e: Throwable) { /* diagnostic only */ }
        if (refreshMethodProbe == null) refreshMethodProbe = probeRefreshMethod()
        val gen = refreshGeneration
        try {
            // Briefly lift the root out of DU so the re-posted frame
            // and the region refresh use a grayscale waveform.
            try {
                EpdController.setViewDefaultUpdateMode(root, UpdateMode.GU)
            } catch (e: Throwable) { /* refresh below may still land */ }
            root.invalidate(rect)
            val mode = try {
                if (EpdController.supportRegal() &&
                    EpdController.isRegalEnabled()
                ) UpdateMode.REGAL else UpdateMode.GU
            } catch (e: Throwable) { UpdateMode.GU }
            EpdController.refreshScreenRegion(
                root, rect.left, rect.top, rect.right, rect.bottom, mode
            )
            qualityRefreshes++
            lastRefreshError = null
        } catch (e: Throwable) {
            lastRefreshError = "refreshScreenRegion: " +
                e.javaClass.simpleName + (e.message?.let { " - $it" } ?: "")
        } finally {
            // Restore the armed EPD state — re-enter scribble on the
            // overlay and DU on the root — after the refreshed frame
            // has had time to post, unless disarm/a newer refresh
            // already owns that state (generation guard). Safe even
            // if a stroke started meanwhile: scribble+DU is exactly
            // the normal armed state live ink expects.
            postDelayed({
                if (active && armed && refreshGeneration == gen) {
                    reenterScribble()
                    try {
                        EpdController.setViewDefaultUpdateMode(
                            root, UpdateMode.DU
                        )
                    } catch (e: Throwable) { /* disarm resets anyway */ }
                }
            }, 450)
        }
    }

    /**
     * Leave scribble mode for the quality refresh only (DU on the
     * root is handled by the refresh sequence itself). No-op if
     * scribble is not applied or already suspended by an earlier
     * pass of the same refresh. On failure the flag stays set so
     * teardown retries, mirroring leaveScribble().
     */
    private fun exitScribbleForRefresh() {
        if (!scribbleOnOverlay || scribbleSuspendedForRefresh) return
        try {
            EpdController.leaveScribbleMode(this)
            scribbleOnOverlay = false
            scribbleSuspendedForRefresh = true
            scribbleMode = "off"
            scribbleRefreshExits++
        } catch (e: Throwable) {
            scribbleMode = "error"
            recordError("leaveScribbleMode(refresh)", e)
        }
    }

    /**
     * Re-enter scribble mode after a refresh suspension. Idempotent:
     * no-op when scribble is already applied or ink is disarmed
     * (disarm/activate own the state then). Runs on the UI thread
     * (restore runnable, or posted from onBeginRawDrawing).
     */
    private fun reenterScribble() {
        if (!active || !armed || scribbleOnOverlay) {
            scribbleSuspendedForRefresh = false
            return
        }
        try {
            EpdController.enterScribbleMode(this)
            scribbleOnOverlay = true
            scribbleMode = "on"
        } catch (e: Throwable) {
            // May have partially applied; force a leave attempt on
            // teardown rather than assuming it never took effect
            // (same handling as activate()).
            scribbleOnOverlay = true
            scribbleMode = "error"
            recordError("enterScribbleMode(refresh restore)", e)
        }
        scribbleSuspendedForRefresh = false
    }

    /**
     * Does the hidden firmware View.refreshScreen(int×5) that the
     * SDK reflectively calls actually exist here? Diagnostic only —
     * if this says missing, refreshScreenRegion is a silent no-op
     * on this firmware and the invalidate-in-GU path is the reveal.
     */
    private fun probeRefreshMethod(): String = try {
        val m = View::class.java.getMethod(
            "refreshScreen",
            Int::class.javaPrimitiveType, Int::class.javaPrimitiveType,
            Int::class.javaPrimitiveType, Int::class.javaPrimitiveType,
            Int::class.javaPrimitiveType
        )
        "present:${m.name}"
    } catch (e: Throwable) {
        try {
            View::class.java.getDeclaredMethod(
                "refreshScreen",
                Int::class.javaPrimitiveType, Int::class.javaPrimitiveType,
                Int::class.javaPrimitiveType, Int::class.javaPrimitiveType,
                Int::class.javaPrimitiveType
            )
            "present-declared"
        } catch (e2: Throwable) {
            "missing:${e2.javaClass.simpleName}"
        }
    }

    // Points of the stroke in progress; written on the Onyx reader thread.
    private val strokePoints = ArrayList<TouchPoint>()
    private val strokeLock = Any()
    // Monotonic-acceptance state (v0.1.3, stroke-closure fix), guarded
    // by strokeLock. The SDK delivers every point twice: press/move
    // fire begin/move callbacks AND accumulate into an internal list,
    // which the list callback redelivers whole at pen-up (verified in
    // RawInputReader: pressReceived/moveReceived addToList + callback;
    // releaseReceived invokes the list callback, then end). Merging
    // all callbacks naively yielded p0..pn,p0..pn,pend — the stroke
    // drew back to its start and retraced. Accepting only points that
    // advance past the last accepted timestamp drops the redelivered
    // prefix while keeping the list path usable if a firmware variant
    // ever delivers points only there.
    private var lastAcceptedTimestamp = Long.MIN_VALUE
    private var lastAcceptedX = Float.NaN
    private var lastAcceptedY = Float.NaN
    // Exact (timestamp, x, y) of every accepted point this stroke, so
    // a redelivered point is dropped even if the whole stroke shares
    // one millisecond timestamp. Bounded by stroke length.
    private val seenPoints = HashSet<String>()
    @Volatile var duplicatePointsDropped = 0
        private set

    /** Caller must hold strokeLock. */
    private fun clearStrokeLocked() {
        strokePoints.clear()
        seenPoints.clear()
        lastAcceptedTimestamp = Long.MIN_VALUE
        lastAcceptedX = Float.NaN
        lastAcceptedY = Float.NaN
    }

    /**
     * Caller must hold strokeLock. Accepts a point only if it advances
     * past the last accepted timestamp (an equal timestamp is accepted
     * only at different coords — same-ms samples) and is not an exact
     * redelivery of a point already accepted this stroke. Legitimately
     * revisiting the start coords later (closed shape) has a newer
     * timestamp and is kept. pointsReceived counts accepted only.
     */
    private fun acceptPointLocked(p: TouchPoint): Boolean {
        val key = "${p.timestamp}:${p.x.toRawBits()}:${p.y.toRawBits()}"
        val dup = p.timestamp < lastAcceptedTimestamp ||
            (p.timestamp == lastAcceptedTimestamp &&
                p.x == lastAcceptedX && p.y == lastAcceptedY) ||
            key in seenPoints
        if (dup) {
            duplicatePointsDropped++
            return false
        }
        seenPoints.add(key)
        lastAcceptedTimestamp = p.timestamp
        lastAcceptedX = p.x
        lastAcceptedY = p.y
        strokePoints.add(p)
        pointsReceived++
        return true
    }

    init {
        setBackgroundColor(Color.TRANSPARENT)
        isClickable = false
        isFocusable = false
    }

    fun onyxDetected(): Boolean = try {
        Class.forName("com.onyx.android.sdk.pen.TouchHelper")
        true
    } catch (e: Throwable) { false }

    /** True only after activation readback confirms raw drawing armed. */
    fun rawInkActive(): Boolean = armed

    fun inkState(): String = when {
        armed -> "armed"
        lastInkError != null -> "error"
        else -> "not armed"
    }

    private fun recordError(stage: String, e: Throwable) {
        lastInkError = stage + ": " + e.javaClass.simpleName +
            (e.message?.let { " - $it" } ?: "")
    }

    /**
     * Arm raw drawing, following the Onyx demo sequence, and confirm via
     * readback. The host view is VISIBLE and laid out by now (v0.1.0
     * probe-initialised while INVISIBLE: TouchHelper.create ->
     * RawInputManager.setHostView captured an empty getLocalVisibleRect
     * as the limit region, and openRawDrawing ran before the view was
     * ever shown). FEATURE_SF_TOUCH_RENDER is forced instead of relying
     * on the SDK's hasStylus() device-name detection, which would
     * silently pick the app-render path that needs forwarded touch
     * events. Returns true only when created+input+render all read back
     * enabled; JS suppresses its own ink only after onInkReady.
     */
    private fun activate(): Boolean {
        return try {
            val h = helper ?: TouchHelper.create(
                this, TouchHelper.FEATURE_SF_TOUCH_RENDER, rawCallback
            ).also { helper = it }
            try { h.enableSideBtnErase(false) } catch (e: Throwable) {
                recordError("enableSideBtnErase", e) // non-fatal
            }
            h.enableFingerTouch(false)
            // Pen-up refresh OFF: it redraws the region from the app
            // layer before JS has painted the committed stroke, so the
            // stroke vanishes then reappears (reads as lag/flicker).
            // The JS commit paint is the refresh now.
            h.setPenUpRefreshEnabled(false)
            try { h.setFilterRepeatMovePoint(true) } catch (e: Throwable) {}
            try { h.debugLog(false) } catch (e: Throwable) {}
            if (!applyConfig()) return false
            if (!h.isRawDrawingCreated()) h.openRawDrawing()
            // openRawDrawing resets stroke style/status; re-apply config
            // (limit rect, width, colour, style) before enabling.
            if (!applyConfig()) return false
            h.setRawDrawingEnabled(true)
            val created = h.isRawDrawingCreated()
            val input = h.isRawDrawingInputEnabled()
            val render = h.isRawDrawingRenderEnabled()
            armed = created && input && render
            if (!armed) {
                lastInkError = "readback created=$created input=$input render=$render"
                return false
            }
            // Fast EPD scheme while ink is armed. Scribble mode is
            // scoped to THIS overlay view only — never the root.
            // In the SDK, enterScribbleMode(view) is enablePost(view, 0)
            // (SDMDevice): it stops that view's layer posting to the
            // panel so SF-drawn raw ink is not fought by app redraws.
            // v0.1.2 applied it to the root container (overlay +
            // WebView), so the whole window stopped posting: raw ink
            // still appeared (drawn by the EPD path), but every WebView
            // UI repaint — toolbar/panel/tab taps registering in JS —
            // never reached the panel. The UI looked dead after
            // drawing. The overlay itself draws nothing, so disabling
            // its posting is harmless and the WebView sibling keeps
            // posting normally.
            var epdOk = true
            try {
                EpdController.enterScribbleMode(this)
                scribbleOnOverlay = true
                scribbleMode = "on"
            } catch (e: Throwable) {
                // May have partially applied; force a leave attempt on
                // teardown rather than assuming it never took effect.
                scribbleOnOverlay = true
                scribbleMode = "error"
                epdOk = false
                recordError("enterScribbleMode", e)
            }
            // DU stays on the root while armed: it is only the update
            // waveform for posted frames (not a posting gate), and it
            // is the WebView commit repaint that must refresh fast
            // instead of costing a slow quality-mode refresh. Reset on
            // disarm so normal UI refresh quality returns.
            try {
                val parentView = parent as? View
                val target = parentView ?: this
                EpdController.setViewDefaultUpdateMode(target, UpdateMode.DU)
                duTargetView = target
                duTargetLabel = if (parentView != null) "root" else "overlay"
            } catch (e: Throwable) {
                duTargetView = (parent as? View) ?: this
                duTargetLabel = if (parent is View) "root" else "overlay"
                epdOk = false
                recordError("setViewDefaultUpdateMode(DU)", e)
            }
            if (epdOk) lastInkError = null
            lastAppliedConfig = config
            true
        } catch (e: Throwable) {
            recordError("activate", e)
            armed = false
            false
        }
    }

    fun setInkActive(on: Boolean, cfg: JSONObject?) {
        if (cfg != null) config = cfg
        if (!on) {
            disarm()
            return
        }
        active = true
        if (activate()) {
            onInkReady?.invoke()
        } else {
            // Full teardown on failure: a failed (re)activation must
            // not leave raw drawing, scribble mode, or DU applied
            // while JS falls back to WebView ink — that stuck state
            // is exactly "UI unresponsive after drawing".
            val err = lastInkError
            disarm()
            if (err != null) lastInkError = err
            onInkError?.invoke(err ?: "Onyx raw ink failed to start")
        }
    }

    /**
     * Leave every armed state, each step guarded so one failure never
     * skips the rest: raw drawing off first (so the firmware stops
     * capturing the pen), then scribble/DU reset on the exact views
     * they were applied to.
     */
    /** v0.5.2: force-disarm from activity lifecycle / recovery.
     * Raw drawing is firmware-level pen capture; leaving it armed
     * while another activity is foreground (e.g. BOOX Notes after a
     * tag tap) left the pen drawing over the whole UI on return. */
    fun forceDisarm() { disarm() }

    private fun disarm() {
        active = false
        armed = false
        scribbleSuspendedForRefresh = false
        gestureCaptured = false
        strokeInProgress = false
        pendingConfig = null
        pendingApplyConfig = null
        pendingRefreshRect = null
        lastAppliedConfig = null
        applyScheduled = false
        removeCallbacks(applyConfigRunnable)
        removeCallbacks(qualityRefreshRunnable)
        removeCallbacks(secondRefreshRunnable)
        refreshGeneration++
        try { helper?.setRawDrawingEnabled(false) } catch (e: Throwable) {
            recordError("setRawDrawingEnabled(false)", e)
        }
        leaveScribble()
        synchronized(strokeLock) { clearStrokeLocked() }
    }

    fun updateConfig(cfg: JSONObject) {
        if (!active || !armed) {
            config = cfg
            return
        }
        if (strokeInProgress) {
            // Never cycle raw drawing under a live stroke. The newest
            // config wins; it is applied at pen-up (see onEndRawDrawing).
            pendingConfig = cfg
            return
        }
        // Conversion/pressure shaping read config immediately; only
        // the TouchHelper apply is debounced/coalesced below.
        config = cfg
        // Dispatch mirrors update NOW, ahead of the debounce/cycle:
        // when a modal opens over the canvas, JS sends the new
        // exclude rects at once, and a pen tap landing inside the
        // 120 ms debounce (or the ~100 ms re-arm cycle) must already
        // pass through to the modal instead of drawing on it
        // (v0.1.9; v0.1.8 mirrors only moved in applyLimitOnly/
        // applyConfig, after the debounce). The helper's own
        // setLimitRect still applies on the normal schedule.
        updateDispatchMirrors(cfg)
        if (applyingCycle) {
            // Re-entrant update during a cycle: coalesce, apply after.
            if (pendingApplyConfig != null) coalescedConfigUpdates++
            pendingApplyConfig = cfg
            return
        }
        scheduleApply()
    }

    private val applyConfigRunnable = Runnable {
        applyScheduled = false
        if (!active || !armed) return@Runnable
        if (strokeInProgress) {
            pendingConfig = config
            return@Runnable
        }
        val cfg = config ?: return@Runnable
        applyLiveConfig(cfg)
        val pending = pendingApplyConfig
        if (pending != null) {
            pendingApplyConfig = null
            if (active && armed && !strokeInProgress) applyLiveConfig(pending)
        }
    }

    /**
     * Debounce helper applies: a burst (panel reflow + resize
     * observer + scroll + paint) produces at most one apply, with
     * the newest config. 120 ms is below notice for a settings
     * change and long enough to swallow a reflow burst.
     */
    @Volatile private var applyScheduled = false

    private fun scheduleApply() {
        if (applyScheduled) coalescedConfigUpdates++
        applyScheduled = true
        removeCallbacks(applyConfigRunnable)
        postDelayed(applyConfigRunnable, 120)
    }

    /**
     * Apply a config update while raw drawing is armed.
     *
     * The Onyx SDK only honours setStrokeWidth/setStrokeColor/
     * setStrokeStyle values set before raw drawing opens; applied
     * live to an open session they are silently ignored (thickness
     * fix, v0.1.4/v0.1.5). Those fields therefore keep the full
     * close/reopen cycle. Everything else must NOT cycle:
     * - rect-only changes (panel reflow/scroll/resize jitter) apply
     *   live via setLimitRect + dispatch-mirror update;
     * - pressure/ramp/gain/gate are JS-side shaping at commit and
     *   never reach the helper (style is fixed PENCIL);
     * - offset/rotation are conversion-only.
     * v0.1.5 compared rect/scale as JSON strings, so fractional
     * CSS-px jitter from paint()-driven syncNativeInk() fired the
     * close/reopen cycle repeatedly and froze interaction. Numeric
     * comparison with tolerances (scale 0.5%, rect/exclude jitter
     * 4 device px) plus the debounce above ends that.
     *
     * Freeze safety: every cycle path ends in a known-good state —
     * armed with a verified config, or fully disarmed (raw off,
     * scribble/DU reset) with onInkError so JS falls back to
     * WebView ink. A failed apply first retries once with the last
     * working config inside the same closed window.
     */
    private fun applyLiveConfig(cfg: JSONObject) {
        config = cfg
        val prev = lastAppliedConfig
        val reason = if (prev == null) "initial" else cycleReason(prev, cfg)
        if (reason == null) {
            // No cycle: rect/exclude changes apply live, the rest is
            // stored-config only.
            if (prev == null || limitChanged(prev, cfg)) {
                if (applyLimitOnly(cfg)) {
                    lastAppliedConfig = cfg
                    rectOnlyApplies++
                }
                // On failure keep lastAppliedConfig (and mirrors) at
                // the last working values; config already holds cfg
                // for conversion, off by at most the rect delta.
            } else {
                lastAppliedConfig = cfg
            }
            return
        }
        val h = helper
        if (h == null) {
            lastAppliedConfig = cfg
            return
        }
        applyingCycle = true
        val startedAt = System.currentTimeMillis()
        var applied: JSONObject? = null
        try {
            h.setRawDrawingEnabled(false)
            h.closeRawDrawing()
            config = cfg
            applied = if (applyConfig()) cfg else {
                // Restore the last working config inside the same
                // closed window, then reopen below either way.
                config = prev
                if (prev != null && applyConfig()) prev else null
            }
            h.openRawDrawing()
            // openRawDrawing resets stroke style/status; re-apply.
            if (!applyConfig()) applied = null
            // Re-assert the activation-time helper settings that a
            // close/reopen may have reset.
            try { h.enableSideBtnErase(false) } catch (e: Throwable) {}
            h.enableFingerTouch(false)
            h.setPenUpRefreshEnabled(false)
            try { h.setFilterRepeatMovePoint(true) } catch (e: Throwable) {}
            try { h.debugLog(false) } catch (e: Throwable) {}
            h.setRawDrawingEnabled(true)
            val created = h.isRawDrawingCreated()
            val input = h.isRawDrawingInputEnabled()
            val render = h.isRawDrawingRenderEnabled()
            if (!(created && input && render)) {
                lastInkError =
                    "rearm readback created=$created input=$input render=$render"
                applied = null
            }
        } catch (e: Throwable) {
            recordError("updateConfig rearm", e)
            applied = null
        } finally {
            applyingCycle = false
            lastCycleMs = System.currentTimeMillis() - startedAt
        }
        if (applied != null) {
            config = applied
            lastAppliedConfig = applied
            configRearms++
            lastCycleReason = reason
        } else {
            // Raw layer is not provably live: full teardown (raw
            // off, scribble/DU reset) and tell JS so WebView ink
            // takes over — never leave EPD state stuck applied.
            val err = lastInkError ?: "Onyx raw ink re-arm failed"
            disarm()
            lastInkError = err
            onInkError?.invoke(err)
        }
    }

    /**
     * Why a config change needs the close/reopen cycle, or null if
     * it can apply live / is stored-config only. Numeric comparison
     * with tolerances so fractional jitter never cycles.
     */
    private fun cycleReason(a: JSONObject, b: JSONObject): String? {
        if (a.optDouble("thickness", 4.0) != b.optDouble("thickness", 4.0)) {
            return "thickness"
        }
        if (a.optInt("colorGray", 0) != b.optInt("colorGray", 0)) return "colour"
        // "color" (hex, v0.2.0) is deliberately NOT a cycle trigger:
        // live ink is grayscale and already cycles on colorGray; the
        // hex only feeds the penbrush bitmap render at commit, which
        // reads the stored config — a hue change at equal gray must
        // not cost a close/reopen cycle.
        if (a.optString("style", "pencil") != b.optString("style", "pencil")) {
            return "style"
        }
        val sa = a.optDouble("scale", 1.0)
        val sb = b.optDouble("scale", 1.0)
        if (sa > 0 && kotlin.math.abs(sb - sa) / sa > 0.005) return "scale"
        if (a.optDouble("dpr", 1.0) != b.optDouble("dpr", 1.0)) return "dpr"
        if (excludeRectsChanged(a, b)) return "excludeRects"
        return null
    }

    /** Device-px rect from a config rect object, or null if empty. */
    private fun deviceRect(r: JSONObject?, dpr: Double): Rect? {
        if (r == null || r.optDouble("w") <= 0 || r.optDouble("h") <= 0) return null
        val dev = Rect(
            (r.optDouble("x") * dpr).toInt(),
            (r.optDouble("y") * dpr).toInt(),
            ((r.optDouble("x") + r.optDouble("w")) * dpr).toInt(),
            ((r.optDouble("y") + r.optDouble("h")) * dpr).toInt()
        )
        return if (dev.isEmpty) null else dev
    }

    /** Canvas/exclude dispatch mirrors from a config, immediately. */
    private fun updateDispatchMirrors(cfg: JSONObject) {
        deviceRect(cfg.optJSONObject("rect"), cfg.optDouble("dpr", 1.0))
            ?.let { canvasRectDevice = it }
        excludeRectsDevice = deviceExcludes(cfg)
    }

    private fun deviceExcludes(cfg: JSONObject): List<Rect> {
        val dpr = cfg.optDouble("dpr", 1.0)
        val out = ArrayList<Rect>()
        val arr = cfg.optJSONArray("excludeRects") ?: return out
        for (i in 0 until arr.length()) {
            deviceRect(arr.optJSONObject(i), dpr)?.let { out.add(it) }
        }
        return out
    }

    private fun rectsNear(a: Rect?, b: Rect?, tolPx: Int): Boolean {
        if (a == null || b == null) return a == b
        return kotlin.math.abs(a.left - b.left) <= tolPx &&
            kotlin.math.abs(a.top - b.top) <= tolPx &&
            kotlin.math.abs(a.right - b.right) <= tolPx &&
            kotlin.math.abs(a.bottom - b.bottom) <= tolPx
    }

    /** Exclude-rect change beyond 4-device-px jitter (chip moved). */
    private fun excludeRectsChanged(a: JSONObject, b: JSONObject): Boolean {
        val ea = deviceExcludes(a)
        val eb = deviceExcludes(b)
        if (ea.size != eb.size) return true
        for (i in ea.indices) if (!rectsNear(ea[i], eb[i], 4)) return true
        return false
    }

    /** Limit/exclude rects differ at all in device px. */
    private fun limitChanged(a: JSONObject, b: JSONObject): Boolean {
        val la = deviceRect(a.optJSONObject("rect"), a.optDouble("dpr", 1.0))
        val lb = deviceRect(b.optJSONObject("rect"), b.optDouble("dpr", 1.0))
        if (la != lb) return true
        val ea = deviceExcludes(a)
        val eb = deviceExcludes(b)
        if (ea.size != eb.size) return true
        for (i in ea.indices) if (ea[i] != eb[i]) return true
        return false
    }

    /**
     * Rect-only apply: push the new limit/exclude rects into the
     * helper live (no close/reopen) and mirror them for dispatch
     * gating. Width/colour/style are untouched — they are the
     * fields the SDK ignores live, and they did not change.
     */
    private fun applyLimitOnly(cfg: JSONObject): Boolean {
        val h = helper ?: return false
        val limit = deviceRect(cfg.optJSONObject("rect"), cfg.optDouble("dpr", 1.0))
            ?: run {
                lastInkError = "applyLimitOnly: empty canvas rect"
                return false
            }
        val excludes = deviceExcludes(cfg)
        return try {
            h.setLimitRect(limit, excludes)
            canvasRectDevice = Rect(limit)
            excludeRectsDevice = excludes
            true
        } catch (e: Throwable) {
            recordError("applyLimitOnly", e)
            false
        }
    }

    private fun applyConfig(): Boolean {
        val cfg = config ?: run {
            lastInkError = "applyConfig: no config"
            return false
        }
        val h = helper ?: run {
            lastInkError = "applyConfig: no helper"
            return false
        }
        return try {
            val rect = cfg.optJSONObject("rect")
            val dpr = cfg.optDouble("dpr", 1.0).toFloat()
            if (rect == null || rect.optDouble("w") <= 0 || rect.optDouble("h") <= 0) {
                lastInkError = "applyConfig: empty canvas rect $rect"
                return false
            }
            val limit = Rect(
                (rect.optDouble("x") * dpr).toInt(),
                (rect.optDouble("y") * dpr).toInt(),
                ((rect.optDouble("x") + rect.optDouble("w")) * dpr).toInt(),
                ((rect.optDouble("y") + rect.optDouble("h")) * dpr).toInt()
            )
            if (limit.isEmpty) {
                lastInkError = "applyConfig: empty limit rect $limit (dpr=$dpr)"
                return false
            }
            // Exclude rects: canvas-overlay chips (CSS px in config)
            // the firmware must not draw raw ink over and dispatch
            // must pass pen taps through (v0.1.4).
            val excludes = ArrayList<Rect>()
            val exArr = cfg.optJSONArray("excludeRects")
            if (exArr != null) {
                for (i in 0 until exArr.length()) {
                    val er = exArr.optJSONObject(i) ?: continue
                    if (er.optDouble("w") <= 0 || er.optDouble("h") <= 0) continue
                    val dev = Rect(
                        (er.optDouble("x") * dpr).toInt(),
                        (er.optDouble("y") * dpr).toInt(),
                        ((er.optDouble("x") + er.optDouble("w")) * dpr).toInt(),
                        ((er.optDouble("y") + er.optDouble("h")) * dpr).toInt()
                    )
                    if (!dev.isEmpty) excludes.add(dev)
                }
            }
            h.setLimitRect(limit, excludes)
            val scale = cfg.optDouble("scale", 1.0)
            val thickness = cfg.optDouble("thickness", 4.0)
            // Live width in device px. Committed stroke renders at
            // thickness * (canvasCssW/W) * zoom * dpr device px, and
            // config scale is exactly (canvasCssW/W) * zoom, so this
            // matches the committed width at current zoom (before
            // per-point pressure shaping in JS).
            val liveWidthPx = (thickness * scale * dpr).toFloat().coerceAtLeast(1f)
            h.setStrokeWidth(liveWidthPx)
            appliedLiveWidthPx = liveWidthPx
            configThickness = thickness
            val gray = cfg.optInt("colorGray", 0).coerceIn(0, 255)
            h.setStrokeColor(Color.rgb(gray, gray, gray))
            // Live ink style (v0.1.9 picker): helper-affecting like
            // width/colour — only honoured when set before raw
            // drawing opens, so a change goes through the close/
            // reopen cycle (see cycleReason). Brush additionally
            // needs the brush raw-drawing flag; it is set from the
            // style on every apply so switching away restores it.
            val styleName = cfg.optString("style", "pencil")
            h.setStrokeStyle(when (styleName) {
                "fountain" -> TouchHelper.STROKE_STYLE_FOUNTAIN
                "brush" -> TouchHelper.STROKE_STYLE_NEO_BRUSH
                "marker" -> TouchHelper.STROKE_STYLE_MARKER
                "charcoal" -> TouchHelper.STROKE_STYLE_CHARCOAL
                "charcoal2" -> TouchHelper.STROKE_STYLE_CHARCOAL_V2
                "square" -> TouchHelper.STROKE_STYLE_SQUARE_PEN
                "dash" -> TouchHelper.STROKE_STYLE_DASH
                else -> TouchHelper.STROKE_STYLE_PENCIL
            })
            try { h.setBrushRawDrawingEnabled(styleName == "brush") }
            catch (e: Throwable) { recordError("setBrushRawDrawingEnabled", e) }
            appliedInkStyle = styleName
            // Only now is the rect live in the helper; mirror it for
            // dispatch gating so the two never disagree.
            canvasRectDevice = Rect(limit)
            excludeRectsDevice = excludes
            true
        } catch (e: Throwable) {
            recordError("applyConfig", e)
            false
        }
    }

    private fun toolName(tool: Int): String = when (tool) {
        MotionEvent.TOOL_TYPE_STYLUS -> "stylus"
        MotionEvent.TOOL_TYPE_ERASER -> "eraser"
        MotionEvent.TOOL_TYPE_FINGER -> "finger"
        MotionEvent.TOOL_TYPE_MOUSE -> "mouse"
        else -> "unknown($tool)"
    }

    /**
     * Touch routing, decided once per gesture at ACTION_DOWN:
     * - Stylus/eraser starting INSIDE the canvas rect: capture. The
     *   overlay consumes the gesture (becomes the touch target) and
     *   forwards every event to TouchHelper, even if the stroke moves
     *   outside the canvas; the WebView never sees it, so a stroke
     *   ending over a toolbar cannot click it and a resting palm
     *   joining mid-stroke is swallowed with the gesture.
     * - Anything starting OUTSIDE the canvas rect (finger or stylus):
     *   return false, always — the WebView gets the tap. The owner
     *   uses the pen as UI input, so pen taps on toolbars/panels/tabs
     *   must work while the Pen tool is armed.
     * - Finger/mouse starting inside the canvas: return false —
     *   pan/zoom gestures and canvas-overlay chips stay WebView-owned.
     * A gesture that started outside is never captured later (e.g. a
     * stylus joining a finger gesture): only ACTION_DOWN can capture.
     * Event coords are device px in overlay space (full-screen at
     * 0,0); canvasRectDevice is the config CSS rect scaled by dpr.
     */
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (!active || !armed) {
            gestureCaptured = false
            return false
        }
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val tool = event.getToolType(0)
                val stylus = tool == MotionEvent.TOOL_TYPE_STYLUS ||
                    tool == MotionEvent.TOOL_TYPE_ERASER
                val rect = canvasRectDevice
                val inside = rect != null &&
                    rect.contains(event.x.toInt(), event.y.toInt())
                // Stylus starting on a canvas-overlay chip (exclude
                // rect) passes through so the chip stays pen-tappable
                // while Pen is armed (v0.1.4). Finger behavior is
                // unchanged (already passed through inside canvas).
                if (stylus && inside && excludeRectsDevice.any {
                        it.contains(event.x.toInt(), event.y.toInt())
                    }) {
                    gestureCaptured = false
                    excludeTapsPassedThrough++
                    lastDispatchDecision = "pass-exclude-${toolName(tool)}"
                    return false
                }
                if (stylus && inside) {
                    gestureCaptured = true
                    insideStrokesCaptured++
                    lastDispatchDecision = "capture-inside-${toolName(tool)}"
                    super.dispatchTouchEvent(event) // forward to TouchHelper
                    return true
                }
                gestureCaptured = false
                if (!inside) {
                    outsideTapsPassedThrough++
                    lastOutsideTapTool = toolName(tool)
                    lastDispatchDecision = "pass-outside-${toolName(tool)}"
                } else {
                    lastDispatchDecision = "pass-inside-${toolName(tool)}"
                }
                return false
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (!gestureCaptured) return false
                super.dispatchTouchEvent(event)
                gestureCaptured = false
                return true
            }
            else -> {
                // MOVE / POINTER_DOWN / POINTER_UP of a captured
                // stroke keep being forwarded wherever they go.
                if (!gestureCaptured) return false
                super.dispatchTouchEvent(event)
                return true
            }
        }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        // Forward captured stylus events to TouchHelper (the demo
        // pattern: host view forwards onTouchEvent). The SF render
        // path reads the pen from the kernel and its onTouchEvent is
        // the interface default (false); consumption is decided by
        // dispatchTouchEvent above, not by this return value.
        if (!active) return false
        val h = helper ?: return false
        return try {
            h.onTouchEvent(event)
        } catch (e: Throwable) {
            recordError("onTouchEvent", e)
            false
        }
    }

    /**
     * Reset scribble + DU on the exact views they were applied to.
     * Each reset is attempted independently and unconditionally when
     * its flag is set (v0.1.2 returned early unless scribbleMode was
     * "on", so one failed leave stuck the device in scribble mode
     * forever). Flags clear only on success, so a failed reset is
     * retried by the next disarm/shutdown.
     */
    private fun leaveScribble() {
        var ok = true
        if (scribbleOnOverlay) {
            try {
                EpdController.leaveScribbleMode(this)
                scribbleOnOverlay = false
            } catch (e: Throwable) {
                ok = false
                recordError("leaveScribbleMode", e)
            }
        }
        val duView = duTargetView
        if (duView != null) {
            try {
                EpdController.resetViewUpdateMode(duView)
                duTargetView = null
                duTargetLabel = null
            } catch (e: Throwable) {
                ok = false
                recordError("resetViewUpdateMode", e)
            }
        }
        scribbleMode = if (ok) "off" else "error"
    }

    override fun onDetachedFromWindow() {
        // Never leave scribble/raw state applied to a detached view.
        if (active || armed || scribbleOnOverlay || duTargetView != null) disarm()
        super.onDetachedFromWindow()
    }

    fun shutdown() {
        active = false
        armed = false
        gestureCaptured = false
        try { helper?.setRawDrawingEnabled(false) } catch (e: Throwable) {
            recordError("shutdown setRawDrawingEnabled(false)", e)
        }
        try { helper?.closeRawDrawing() } catch (e: Throwable) {
            recordError("shutdown closeRawDrawing", e)
        }
        // Scribble/DU reset runs even if raw-drawing teardown threw.
        leaveScribble()
        synchronized(strokeLock) { clearStrokeLocked() }
        helper = null
    }

    // ---------- Onyx raw input (callbacks on the reader thread) ----------

    private val rawCallback = object : RawInputCallback() {
        override fun onBeginRawDrawing(shortcut: Boolean, point: TouchPoint) {
            strokeInProgress = true
            strokesBegun++
            // A stroke beginning inside the refresh window (scribble
            // suspended, v0.1.8) re-enters scribble immediately so
            // live ink rendering is unaffected; the pending restore
            // then no-ops for scribble and only restores DU.
            if (scribbleSuspendedForRefresh) post { reenterScribble() }
            synchronized(strokeLock) {
                clearStrokeLocked()
                acceptPointLocked(point)
            }
        }

        override fun onEndRawDrawing(shortcut: Boolean, point: TouchPoint) {
            strokeInProgress = false
            penUpAtMs = System.currentTimeMillis()
            strokesEnded++
            val pts: List<TouchPoint>
            synchronized(strokeLock) {
                // Final point exactly once: acceptPointLocked drops it
                // only if it exactly repeats the last accepted point
                // (already included). A distinct final point is kept
                // even on an equal timestamp via the coords rule.
                if (!acceptPointLocked(point) &&
                    (point.x != lastAcceptedX || point.y != lastAcceptedY)
                ) {
                    // Distinct coords but a stale timestamp (should not
                    // happen: release follows moves) — the genuine end
                    // point still belongs in the stroke, once.
                    strokePoints.add(point)
                    pointsReceived++
                }
                pts = ArrayList(strokePoints)
                clearStrokeLocked()
            }
            emitStroke(pts)
            // A settings change that arrived mid-stroke was deferred;
            // apply it now (pen is up, stroke already emitted with the
            // config it was drawn under). Posted to the UI thread,
            // where updateConfig normally runs.
            val pending = pendingConfig
            if (pending != null) {
                pendingConfig = null
                post {
                    if (active && armed && !strokeInProgress) {
                        applyLiveConfig(pending)
                    } else if (active) {
                        config = pending
                    }
                }
            }
        }

        override fun onRawDrawingTouchPointMoveReceived(point: TouchPoint) {
            synchronized(strokeLock) { acceptPointLocked(point) }
        }

        override fun onRawDrawingTouchPointListReceived(list: TouchPointList) {
            // At pen-up this redelivers the whole stroke-so-far (see
            // acceptPointLocked); monotonic acceptance drops the
            // already-seen prefix and keeps only any genuinely new
            // tail points.
            synchronized(strokeLock) {
                for (p in list.points) acceptPointLocked(p)
            }
        }

        override fun onBeginRawErasing(shortcut: Boolean, point: TouchPoint) {}
        override fun onEndRawErasing(shortcut: Boolean, point: TouchPoint) {}
        override fun onRawErasingTouchPointMoveReceived(point: TouchPoint) {}
        override fun onRawErasingTouchPointListReceived(list: TouchPointList) {}
    }

    /**
     * Convert captured screen-px points to sketch world coordinates.
     * JS contract: cssLocal = R(rotationDeg) * (scale * world + offset),
     * where cssLocal is CSS px relative to the canvas rect's top-left.
     * So world = (R(-rot) * cssLocal - offset) / scale.
     * Pressure factor mirrors the web editor's pressFactor().
     */
    private fun emitStroke(raw: List<TouchPoint>) {
        val cfg = config ?: return
        if (!active || raw.isEmpty()) return
        // Dedupe (move + list callbacks can both deliver a point) and thin.
        lastStrokePoints = raw.size
        val kept = ArrayList<TouchPoint>()
        for (p in raw) {
            val last = kept.lastOrNull()
            if (last != null && last.timestamp == p.timestamp &&
                last.x == p.x && last.y == p.y
            ) continue
            if (last != null) {
                val dx = p.x - last.x
                val dy = p.y - last.y
                if (dx * dx + dy * dy < 0.25f && p !== raw.last()) continue
            }
            kept.add(p)
        }
        if (kept.isEmpty()) return

        // Stroke bbox in device px (TouchPoint coords are already
        // device px) for the post-commit quality region refresh;
        // union across rapid strokes so none is left in DU rendering.
        val margin = (appliedLiveWidthPx / 2f + 8f).toInt()
        var minX = Float.MAX_VALUE; var minY = Float.MAX_VALUE
        var maxX = -Float.MAX_VALUE; var maxY = -Float.MAX_VALUE
        for (p in kept) {
            if (p.x < minX) minX = p.x
            if (p.y < minY) minY = p.y
            if (p.x > maxX) maxX = p.x
            if (p.y > maxY) maxY = p.y
        }
        val bbox = Rect(
            (minX.toInt() - margin).coerceAtLeast(0),
            (minY.toInt() - margin).coerceAtLeast(0),
            maxX.toInt() + margin,
            maxY.toInt() + margin
        )
        canvasRectDevice?.let { bbox.intersect(it) }
        if (!bbox.isEmpty) {
            val pending = pendingRefreshRect
            if (pending == null) pendingRefreshRect = bbox
            else pending.union(bbox)
        }

        val rect = cfg.optJSONObject("rect") ?: return
        val dpr = cfg.optDouble("dpr", 1.0)
        val scale = cfg.optDouble("scale", 1.0)
        if (scale == 0.0) return
        val offsetX = cfg.optDouble("offsetX", 0.0)
        val offsetY = cfg.optDouble("offsetY", 0.0)
        val rot = Math.toRadians(cfg.optDouble("rotationDeg", 0.0))
        val cosR = cos(rot)
        val sinR = sin(rot)
        val pressureOn = cfg.optBoolean("pressure", true)
        val gain = cfg.optDouble("gain", 1.0)
        val gate = cfg.optDouble("gate", 0.0)
        val rampExp = when (cfg.optString("ramp", "normal")) {
            "soft" -> 0.7
            "firm" -> 1.4
            else -> 1.0
        }
        val maxPressure = try {
            val m = EpdController.getMaxTouchPressure()
            if (m > 0f) m.toDouble() else 4096.0
        } catch (e: Throwable) { 4096.0 }

        // Pressure factor diagnostics (v0.1.8): track the factor
        // range JS will store and the raw normalized pressure range
        // behind it, so a near-uniform factor (denominator far
        // above real pen output) is visible numerically.
        var fMin = Double.MAX_VALUE; var fMax = -Double.MAX_VALUE
        var fSum = 0.0
        var rawMin = Double.MAX_VALUE; var rawMax = -Double.MAX_VALUE
        val points = JSONArray()
        // World coords kept alongside for the penbrush bitmap render
        // (v0.2.0), which replays the stroke in world-aligned space.
        val worldXs = DoubleArray(kept.size)
        val worldYs = DoubleArray(kept.size)
        var wi = 0
        for (p in kept) {
            val cssX = p.x / dpr - rect.optDouble("x")
            val cssY = p.y / dpr - rect.optDouble("y")
            // R(-rot) * css
            val unX = cosR * cssX + sinR * cssY
            val unY = -sinR * cssX + cosR * cssY
            val worldX = (unX - offsetX) / scale
            val worldY = (unY - offsetY) / scale
            val rawNorm = p.pressure / maxPressure
            if (rawNorm < rawMin) rawMin = rawNorm
            if (rawNorm > rawMax) rawMax = rawNorm
            val factor = if (!pressureOn) 1.0 else {
                var pr = rawNorm
                if (pr <= 0.0) pr = 0.6
                pr = if (pr <= gate) 0.0 else (pr - gate) / (1.0 - gate)
                0.5 + pr.pow(rampExp) * gain
            }
            if (factor < fMin) fMin = factor
            if (factor > fMax) fMax = factor
            fSum += factor
            worldXs[wi] = worldX
            worldYs[wi] = worldY
            wi++
            points.put(JSONArray().put(worldX).put(worldY).put(factor))
        }
        if (kept.isNotEmpty()) {
            fun r3(v: Double) = Math.round(v * 1000.0) / 1000.0
            lastFactorMin = r3(fMin)
            lastFactorMax = r3(fMax)
            lastFactorAvg = r3(fSum / kept.size)
            lastRawNormMin = r3(rawMin)
            lastRawNormMax = r3(rawMax)
            maxTouchPressureDenominator = maxPressure
            lastPressureSettings = "pressure=${if (pressureOn) "on" else "off"} " +
                "ramp=${cfg.optString("ramp", "normal")} gain=$gain gate=$gate"
        }
        val payload = JSONObject()
            .put("points", points)
            .put("thickness", cfg.optDouble("thickness", 4.0))
            .put("colorGray", cfg.optInt("colorGray", 0))
        // Ink bitmap capture (v0.2.0): rendered synchronously here,
        // before onStrokeJson, so JS paints the bitmap on first
        // commit paint (no hint-then-swap flicker). Pencil/dash are
        // skipped — the JS hint is faithful for pencil and dash has
        // no penbrush type. Any failure omits the bitmap and JS
        // falls back to the hint stroke; commit is never blocked.
        val style = cfg.optString("style", "pencil")
        if (style in BITMAP_STYLES) {
            renderStrokeBitmap(
                cfg, style, kept, worldXs, worldYs, scale, dpr, maxPressure
            )?.let { payload.put("bitmap", it) }
        }
        onStrokeJson?.invoke(payload.toString())
    }

    /**
     * Re-render a committed stroke with the Onyx penbrush renderer
     * for its live style and return the JS bitmap object
     * {png, x, y, w, h, scale} (rect in sketch world coordinates,
     * scale = bitmap px per world unit), or null on any failure.
     *
     * The replay happens in WORLD-aligned space: kept points are
     * translated from their world coords into bitmap px, so view
     * rotation/offset never skew the bitmap — JS draws it axis-
     * aligned in world space under the same transform as the hint
     * stroke. Raw device pressure, size, tilt and timestamps are
     * preserved per point so the native pressure/velocity model
     * behaves as it did for live ink; only x/y are remapped.
     *
     * Render scale s = clamp(config.scale * dpr, 1, 3) px per world
     * unit — i.e. device-px resolution at current zoom, capped so
     * zooming in cannot inflate PNG size — further reduced so no
     * bitmap side exceeds 2048 px. Below s = 0.2 (huge stroke bbox
     * at far zoom-out) the bitmap would be a wrong-width blur when
     * JS scales it back up, so it is omitted and the hint paints.
     *
     * Margin around the world-points bbox: thickness * 1.2 world
     * units (fountain/marker), * 1.6 (brush/charcoal spread),
     * * 1.8 (square nib), plus 2 bitmap px for anti-aliasing.
     * If the native result rect still extends past the bitmap the
     * ink is clipped at the edge — margin tuning is a device check.
     *
     * NeoPenConfig: type per style, width = thickness * s bitmap
     * px, color = config "color" hex (gray fallback), and
     * maxTouchPressure = the same EpdController denominator the
     * pressure-factor conversion used, so raw pressures mean the
     * same thing here as in the factor math. dpi = 227, the Note
     * Air 3 panel density live ink was drawn at (library default
     * is 320); when s equals scale*dpr — the common case inside
     * the 1..3 clamp — bitmap px are device px and 227 is exact.
     * At extreme zoom s diverges from device px/world and the
     * native velocity/width model sees a proportionally scaled
     * stroke; if that reads wrong on device, dpi = 227 * s /
     * (scale*dpr) is the one-line tuning knob.
     *
     * Time-boxing is by sanity bounds, checked before/after the
     * synchronous native replay (a native call cannot be
     * preempted): point count, bitmap side, total px (implied by
     * the side cap), PNG/base64 size, and an empty-result check
     * so an inkless bitmap can never replace (and erase) the hint
     * stroke in JS. lastBitmapMs records the actual cost.
     */
    private fun renderStrokeBitmap(
        cfg: JSONObject,
        style: String,
        kept: List<TouchPoint>,
        worldXs: DoubleArray,
        worldYs: DoubleArray,
        scale: Double,
        dpr: Double,
        maxPressure: Double
    ): JSONObject? {
        val startedAt = System.currentTimeMillis()
        var pen: NeoPen? = null
        var bitmap: Bitmap? = null
        try {
            if (kept.size > MAX_BITMAP_POINTS) {
                throw IllegalStateException(
                    "too-many-points:${kept.size}"
                )
            }
            val thickness = cfg.optDouble("thickness", 4.0)
            if (!(thickness > 0.0)) {
                throw IllegalStateException("bad-thickness:$thickness")
            }
            var minWX = Double.MAX_VALUE; var minWY = Double.MAX_VALUE
            var maxWX = -Double.MAX_VALUE; var maxWY = -Double.MAX_VALUE
            for (i in kept.indices) {
                if (worldXs[i] < minWX) minWX = worldXs[i]
                if (worldYs[i] < minWY) minWY = worldYs[i]
                if (worldXs[i] > maxWX) maxWX = worldXs[i]
                if (worldYs[i] > maxWY) maxWY = worldYs[i]
            }
            val marginFactor = when (style) {
                "brush", "charcoal", "charcoal2" -> 1.6
                "square" -> 1.8
                else -> 1.2 // fountain, marker
            }
            var s = (scale * dpr).coerceIn(1.0, 3.0)
            // Margin needs s for its +2px term; compute dims, then
            // shrink s (and recompute) if a side exceeds the cap.
            var margin = thickness * marginFactor + 2.0 / s
            var wPx = ceil((maxWX - minWX + 2 * margin) * s).toInt()
            var hPx = ceil((maxWY - minWY + 2 * margin) * s).toInt()
            val longest = maxOf(wPx, hPx)
            if (longest > MAX_BITMAP_SIDE_PX) {
                s *= MAX_BITMAP_SIDE_PX.toDouble() / longest
                margin = thickness * marginFactor + 2.0 / s
                wPx = ceil((maxWX - minWX + 2 * margin) * s).toInt()
                hPx = ceil((maxWY - minWY + 2 * margin) * s).toInt()
            }
            if (s < MIN_BITMAP_SCALE) {
                throw IllegalStateException(
                    "scale-too-small:${Math.round(s * 1000.0) / 1000.0}"
                )
            }
            wPx = wPx.coerceAtLeast(1)
            hPx = hPx.coerceAtLeast(1)
            val originX = minWX - margin
            val originY = minWY - margin

            val argb = parseStrokeColor(cfg)
            val penConfig = NeoPenConfig().apply {
                type = when (style) {
                    "fountain" -> NeoPenConfig.NEOPEN_PEN_TYPE_FOUNTAIN
                    "brush" -> NeoPenConfig.NEOPEN_PEN_TYPE_BRUSH
                    "marker" -> NeoPenConfig.NEOPEN_PEN_TYPE_MARKER
                    "charcoal" -> NeoPenConfig.NEOPEN_PEN_TYPE_CHARCOAL
                    "charcoal2" -> NeoPenConfig.NEOPEN_PEN_TYPE_CHARCOAL_V2
                    else -> NeoPenConfig.NEOPEN_PEN_TYPE_SQUARE
                }
                color = argb
                width = (thickness * s).toFloat()
                maxTouchPressure = maxPressure.toFloat()
                dpi = 227f // Note Air 3 panel; see KDoc above.
            }
            // Companion.create loads libneopen_jni.so on first use;
            // an UnsatisfiedLinkError here (missing lib, libc++
            // mismatch) is caught below like every other failure.
            pen = when (style) {
                "fountain" -> NeoFountainPen.create(penConfig)
                "brush" -> NeoBrushPen.create(penConfig)
                "marker" -> NeoMarkerPen.create(penConfig)
                "charcoal" -> NeoCharcoalPen.create(penConfig)
                "charcoal2" -> NeoCharcoalPenV2.create(penConfig)
                else -> NeoSquarePen.create(penConfig)
            }
            val activePen = pen
                ?: throw IllegalStateException("pen-create-returned-null")
            // Replay in bitmap px. Prediction results (Pair.second)
            // are discarded: the stroke is complete, only the real
            // ink (Pair.first) belongs in the committed bitmap.
            val replay = ArrayList<BaseTouchPoint>(kept.size)
            for (i in kept.indices) {
                val p = kept[i]
                replay.add(
                    BaseTouchPoint(
                        ((worldXs[i] - originX) * s).toFloat(),
                        ((worldYs[i] - originY) * s).toFloat(),
                        p.pressure, p.size, p.tiltX, p.tiltY, p.timestamp
                    )
                )
            }
            var acc: PenResult? = null
            fun accumulate(result: PenResult?) {
                if (result != null) {
                    acc = acc?.append(result) ?: result
                }
            }
            accumulate(activePen.onPenDown(replay.first(), false).first)
            if (replay.size > 1) {
                // Move points in batches; the batch's last point is
                // also the "current" point argument. The final
                // point goes through onPenUp, not onPenMove.
                val movePoints = replay.subList(1, replay.size)
                var from = 0
                while (from < movePoints.size) {
                    val to = minOf(from + BITMAP_MOVE_BATCH, movePoints.size)
                    val batch = ArrayList(movePoints.subList(from, to))
                    accumulate(
                        activePen.onPenMove(batch, batch.last(), false).first
                    )
                    from = to
                }
            }
            // Single-point stroke: down+up on the same point; some
            // pens stamp a dot, some return an empty result — the
            // empty checks below omit the bitmap in the latter case
            // so the JS hint dot still paints.
            accumulate(activePen.onPenUp(replay.last(), false).first)

            val result = acc
                ?: throw IllegalStateException("empty-result:no-result")
            val rr = result.rect
            if (rr == null || rr.width() <= 0f || rr.height() <= 0f) {
                throw IllegalStateException("empty-result:rect=$rr")
            }
            val bmp = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888)
            bitmap = bmp
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = argb }
            result.draw(Canvas(bmp), paint)
            // Inkless-bitmap guard for small bitmaps (dots/short
            // strokes): a fully transparent bitmap must never
            // replace the hint stroke. Large bitmaps skip the scan
            // — a multi-point stroke with a non-empty result rect
            // has ink, and scanning megapixels costs commit time.
            if (wPx.toLong() * hPx <= BITMAP_ALPHA_SCAN_MAX_PX) {
                val px = IntArray(wPx * hPx)
                bmp.getPixels(px, 0, wPx, 0, 0, wPx, hPx)
                if (px.none { (it ushr 24) != 0 }) {
                    throw IllegalStateException("empty-result:transparent")
                }
            }
            val out = ByteArrayOutputStream()
            if (!bmp.compress(Bitmap.CompressFormat.PNG, 100, out)) {
                throw IllegalStateException("png-compress-failed")
            }
            val png = out.toByteArray()
            val b64 = Base64.encodeToString(png, Base64.NO_WRAP)
            if (b64.length > MAX_BITMAP_B64_CHARS) {
                throw IllegalStateException("png-too-large:${png.size}B")
            }
            bitmapsCaptured++
            lastBitmapKb = Math.round(png.size / 102.4) / 10.0
            lastBitmapError = null
            fun r4(v: Double) = Math.round(v * 10000.0) / 10000.0
            return JSONObject()
                .put("png", b64)
                .put("x", r4(originX))
                .put("y", r4(originY))
                .put("w", r4(wPx / s))
                .put("h", r4(hPx / s))
                .put("scale", r4(s))
        } catch (e: Throwable) {
            bitmapErrors++
            lastBitmapError = "bitmap($style): " + e.javaClass.simpleName +
                (e.message?.let { " - $it" } ?: "")
            return null
        } finally {
            lastBitmapMs = System.currentTimeMillis() - startedAt
            try { pen?.destroy() } catch (e: Throwable) { /* already done */ }
            try { bitmap?.recycle() } catch (e: Throwable) { /* ditto */ }
        }
    }

    /**
     * Stroke colour for the bitmap render: config "color" hex
     * ("#rrggbb" / "#aarrggbb", '#' optional) when present and
     * parseable, else the colorGray gray live ink used. Alpha is
     * forced opaque — a translucent config colour would double-
     * apply if JS also fades the bitmap, and penbrush stamp pens
     * bake their own alpha falloff into the result.
     */
    private fun parseStrokeColor(cfg: JSONObject): Int {
        val hex = cfg.optString("color", "").trim()
        if (hex.isNotEmpty()) {
            try {
                val parsed = Color.parseColor(
                    if (hex.startsWith("#")) hex else "#$hex"
                )
                return parsed or Color.BLACK // force alpha = 0xFF
            } catch (e: Throwable) { /* fall through to gray */ }
        }
        val gray = cfg.optInt("colorGray", 0).coerceIn(0, 255)
        return Color.rgb(gray, gray, gray)
    }

    private companion object {
        // Styles with a penbrush renderer whose committed bitmap
        // beats the JS hint stroke. Pencil (hint is faithful) and
        // dash (no penbrush type) are excluded.
        val BITMAP_STYLES = setOf(
            "fountain", "brush", "marker",
            "charcoal", "charcoal2", "square"
        )
        const val MAX_BITMAP_SIDE_PX = 2048
        const val MIN_BITMAP_SCALE = 0.2
        const val MAX_BITMAP_POINTS = 4000
        const val BITMAP_MOVE_BATCH = 64
        const val BITMAP_ALPHA_SCAN_MAX_PX = 262144L // 512x512
        const val MAX_BITMAP_B64_CHARS = 1_500_000
    }
}
