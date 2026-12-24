package dev.dynacom.t3infinity

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicReference

class MainActivity : AppCompatActivity() {
    private lateinit var prefs: T3Preferences
    private lateinit var channels: NotificationChannelManager
    private lateinit var rootContainer: FrameLayout
    private var webView: WebView? = null
    private var setupContainer: View? = null
    private var errorContainer: View? = null
    private var mountedServerUrl: String? = null

    private val currentOriginUrl = AtomicReference<String?>(null)
    private val mainHandler = Handler(Looper.getMainLooper())
    private var pendingAudioRequest: PermissionRequest? = null
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingDeepLink: DeepLinkTarget? = null
    private var deepLinkAttempts = 0
    private var pageLoaded = false

    private val deepLinkRetryRunnable = Runnable {
        deliverPendingDeepLink()
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { /* Permission result handled dynamically on next notification */ }

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        val req = pendingAudioRequest
        pendingAudioRequest = null
        if (req != null) {
            val trustedOrigin = NotificationRouting.isSameOrigin(
                req.origin?.toString(),
                prefs.getServerUrl(),
            )
            if (granted && trustedOrigin) {
                req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
            } else {
                req.deny()
            }
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        callback?.onReceiveValue(uris)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = T3Preferences(this)
        channels = NotificationChannelManager(this).also { it.ensureDefaultChannels() }
        publishSettingsShortcut()

        WindowCompat.setDecorFitsSystemWindows(window, false)
        applySystemBarTheme("#000000", isDark = true)

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }
        setContentView(rootContainer)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    val wv = webView
                    if (wv != null && wv.canGoBack()) {
                        wv.goBack()
                    } else {
                        moveTaskToBack(true)
                    }
                }
            },
        )

        maybeRequestNotificationPermission()
        handleIncomingIntent(intent)

        val savedUrl = prefs.getServerUrl()
        if (savedUrl != null) {
            mountWebView(savedUrl)
        } else {
            showServerSetup()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
        deliverPendingDeepLink()
    }

    override fun onResume() {
        super.onResume()
        val configured = prefs.getServerUrl()
        if (configured != null && (webView == null || mountedServerUrl != configured)) {
            mountWebView(configured)
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(deepLinkRetryRunnable)
        pendingAudioRequest?.deny()
        pendingAudioRequest = null
        pendingFileCallback?.onReceiveValue(null)
        pendingFileCallback = null
        teardownWebView()
        super.onDestroy()
    }

    private fun publishSettingsShortcut() {
        runCatching {
            val settingsIntent = Intent(this, MainActivity::class.java).apply {
                action = ACTION_OPEN_SETTINGS
            }
            val shortcut = ShortcutInfoCompat.Builder(this, "t3_settings")
                .setShortLabel(getString(R.string.shortcut_settings_short))
                .setLongLabel(getString(R.string.shortcut_settings_long))
                .setIcon(IconCompat.createWithResource(this, R.mipmap.ic_launcher))
                .setIntent(settingsIntent)
                .build()
            ShortcutManagerCompat.pushDynamicShortcut(this, shortcut)
        }
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent?.action == ACTION_OPEN_SETTINGS) {
            startActivity(Intent(this, NotificationSettingsActivity::class.java))
            return
        }
        captureDeepLink(intent)
    }

    private fun captureDeepLink(intent: Intent?) {
        val data = intent?.dataString ?: return
        val target = NotificationRouting.parseDeepLink(data) ?: return
        pendingDeepLink = target
        deepLinkAttempts = 0
        target.threadKey?.let { channels.clearThreadNotification(it) }
    }

    private fun deliverPendingDeepLink() {
        mainHandler.removeCallbacks(deepLinkRetryRunnable)
        val target = pendingDeepLink ?: return
        val wv = webView ?: return
        if (!pageLoaded) return
        if (!NotificationRouting.isSameOrigin(currentOriginUrl.get(), prefs.getServerUrl())) return

        val payload = JSONObject().apply {
            put("threadId", target.threadId)
            if (target.environmentId != null) put("environmentId", target.environmentId)
            if (target.threadKey != null) put("threadKey", target.threadKey)
        }.toString()
        val js = "Boolean(window.__t3InfinityOpenThread && window.__t3InfinityOpenThread($payload));"
        wv.evaluateJavascript(js) { result ->
            if (result == "true") {
                if (pendingDeepLink == target) {
                    pendingDeepLink = null
                    deepLinkAttempts = 0
                }
            } else if (pendingDeepLink == target && deepLinkAttempts < MAX_DEEP_LINK_ATTEMPTS) {
                deepLinkAttempts += 1
                mainHandler.postDelayed(deepLinkRetryRunnable, DEEP_LINK_RETRY_DELAY_MS)
            }
        }
    }

    private fun maybeRequestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    private fun applySystemBarTheme(hexColor: String, isDark: Boolean) {
        runOnUiThread {
            val color = runCatching { Color.parseColor(hexColor) }.getOrDefault(Color.BLACK)
            window.statusBarColor = color
            window.navigationBarColor = color
            if (::rootContainer.isInitialized) {
                rootContainer.setBackgroundColor(color)
            }
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            controller.isAppearanceLightStatusBars = !isDark
            controller.isAppearanceLightNavigationBars = !isDark
        }
    }

    private fun teardownWebView() {
        webView?.let { existing ->
            (existing.parent as? ViewGroup)?.removeView(existing)
            existing.stopLoading()
            existing.destroy()
        }
        webView = null
        mountedServerUrl = null
        pageLoaded = false
    }

    private fun hideErrorOverlay() {
        errorContainer?.let { rootContainer.removeView(it) }
        errorContainer = null
    }

    private fun showLoadError(message: String) {
        runOnUiThread {
            hideErrorOverlay()
            val density = resources.displayMetrics.density
            val pad = (24 * density).toInt()
            val gap = (12 * density).toInt()

            val layout = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(pad, pad, pad, pad)
                setBackgroundColor(Color.BLACK)
                layoutParams = FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT,
                )
            }

            val title = TextView(this).apply {
                text = getString(R.string.load_error_title)
                setTextColor(Color.WHITE)
                textSize = 20f
            }
            val detail = TextView(this).apply {
                text = message
                setTextColor(Color.parseColor("#A1A1AA"))
                textSize = 14f
            }
            val retryBtn = Button(this).apply {
                text = getString(R.string.load_error_retry)
                setOnClickListener {
                    hideErrorOverlay()
                    val url = prefs.getServerUrl()
                    if (url != null) {
                        if (webView == null) {
                            mountWebView(url)
                        } else {
                            webView?.reload()
                        }
                    } else {
                        showServerSetup()
                    }
                }
            }
            val settingsBtn = Button(this).apply {
                text = getString(R.string.load_error_settings)
                setOnClickListener {
                    startActivity(Intent(this@MainActivity, NotificationSettingsActivity::class.java))
                }
            }

            layout.addView(title)
            layout.addView(detail, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = gap / 2 })
            layout.addView(retryBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = gap })
            layout.addView(settingsBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = gap / 2 })

            errorContainer = layout
            rootContainer.addView(layout)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun mountWebView(serverUrl: String) {
        teardownWebView()
        hideErrorOverlay()
        setupContainer?.let { rootContainer.removeView(it) }
        setupContainer = null
        pageLoaded = false
        mountedServerUrl = serverUrl

        val wv = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            overScrollMode = View.OVER_SCROLL_NEVER
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(wv, true)

        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            setSupportMultipleWindows(false)
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = "$userAgentString T3InfinityAndroid/${BuildConfig.VERSION_NAME}"
        }

        val bridge = T3WebBridge(
            context = this,
            prefs = prefs,
            channels = channels,
            onThemeColor = { hex, isDark -> applySystemBarTheme(hex, isDark) },
            onRequestNotificationPermission = { runOnUiThread { maybeRequestNotificationPermission() } },
            onBridgeReady = { runOnUiThread { deliverPendingDeepLink() } },
        )

        val originRule = NotificationRouting.originRule(serverUrl)
        if (originRule != null && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                wv,
                "T3InfinityAndroid",
                setOf(originRule),
            ) { _, message, sourceOrigin, isMainFrame, _ ->
                bridge.handleWebMessage(message.data, sourceOrigin.toString(), isMainFrame)
            }
        }

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val targetUrl = request.url?.toString().orEmpty()
                if (targetUrl.isEmpty()) return false
                val configured = prefs.getServerUrl()
                if (NotificationRouting.isSameOrigin(targetUrl, configured)) {
                    return false
                }
                val scheme = request.url?.scheme?.lowercase().orEmpty()
                if (scheme == "t3infinity") {
                    if (request.isForMainFrame) {
                        NotificationRouting.parseDeepLink(targetUrl)?.let {
                            pendingDeepLink = it
                            deepLinkAttempts = 0
                            deliverPendingDeepLink()
                        }
                    }
                    return true
                }
                if (scheme == "http" || scheme == "https") {
                    runCatching {
                        startActivity(Intent(Intent.ACTION_VIEW, request.url))
                    }
                    return true
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                currentOriginUrl.set(url)
                pageLoaded = false
                hideErrorOverlay()
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                currentOriginUrl.set(url)
                pageLoaded = true
                deliverPendingDeepLink()
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                super.onReceivedError(view, request, error)
                if (request.isForMainFrame) {
                    pageLoaded = false
                    showLoadError(error.description?.toString().orEmpty().ifBlank { serverUrl })
                }
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: WebResourceResponse,
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request.isForMainFrame && errorResponse.statusCode >= 500) {
                    pageLoaded = false
                    showLoadError("HTTP ${errorResponse.statusCode} from $serverUrl")
                }
            }

            override fun onReceivedSslError(
                view: WebView,
                handler: SslErrorHandler,
                error: SslError,
            ) {
                handler.cancel()
                pageLoaded = false
                showLoadError("TLS certificate error connecting to $serverUrl")
            }

            override fun onRenderProcessGone(
                view: WebView,
                detail: RenderProcessGoneDetail,
            ): Boolean {
                if (view === webView) {
                    teardownWebView()
                    showLoadError(getString(R.string.load_error_renderer))
                }
                return true
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                val trustedOrigin = NotificationRouting.isSameOrigin(
                    request.origin?.toString(),
                    prefs.getServerUrl(),
                )
                val wantsAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (!trustedOrigin || !wantsAudio) {
                    request.deny()
                    return
                }
                val granted = ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.RECORD_AUDIO,
                ) == PackageManager.PERMISSION_GRANTED
                if (granted) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                } else {
                    pendingAudioRequest?.deny()
                    pendingAudioRequest = request
                    audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                }
            }

            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                pendingFileCallback?.onReceiveValue(null)
                pendingFileCallback = filePathCallback
                return runCatching {
                    fileChooserLauncher.launch(fileChooserParams.createIntent())
                    true
                }.getOrElse {
                    pendingFileCallback = null
                    false
                }
            }
        }

        webView = wv
        rootContainer.addView(wv)
        currentOriginUrl.set(serverUrl)
        wv.loadUrl(serverUrl)
    }

    private fun showServerSetup() {
        teardownWebView()
        hideErrorOverlay()
        val density = resources.displayMetrics.density
        val pad = (24 * density).toInt()
        val gap = (12 * density).toInt()

        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.BLACK)
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }

        val title = TextView(this).apply {
            text = getString(R.string.server_setup_title)
            setTextColor(Color.WHITE)
            textSize = 22f
        }
        val input = EditText(this).apply {
            hint = getString(R.string.server_setup_hint)
            setTextColor(Color.WHITE)
            setHintTextColor(Color.parseColor("#A1A1AA"))
            setSingleLine(true)
        }
        val errorText = TextView(this).apply {
            setTextColor(Color.parseColor("#F87171"))
            textSize = 13f
            visibility = View.GONE
        }
        val connectBtn = Button(this).apply {
            text = getString(R.string.server_setup_connect)
            setOnClickListener {
                val saved = prefs.setServerUrl(input.text.toString())
                if (saved == null) {
                    errorText.text = getString(R.string.server_setup_invalid)
                    errorText.visibility = View.VISIBLE
                } else {
                    errorText.visibility = View.GONE
                    mountWebView(saved)
                }
            }
        }

        layout.addView(title)
        layout.addView(input, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = gap })
        layout.addView(errorText, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = gap / 2 })
        layout.addView(connectBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = gap })

        setupContainer = layout
        rootContainer.addView(layout)
    }

    companion object {
        const val ACTION_OPEN_SETTINGS = "dev.dynacom.t3infinity.ACTION_OPEN_SETTINGS"
        private const val MAX_DEEP_LINK_ATTEMPTS = 10
        private const val DEEP_LINK_RETRY_DELAY_MS = 300L
    }
}
