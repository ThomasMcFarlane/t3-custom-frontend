package dev.dynacom.t3infinity

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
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
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicReference

class MainActivity : AppCompatActivity() {
    private lateinit var prefs: T3Preferences
    private lateinit var channels: NotificationChannelManager
    private lateinit var rootContainer: FrameLayout
    private var webView: WebView? = null
    private var setupContainer: View? = null

    private val currentOriginUrl = AtomicReference<String?>(null)
    private var pendingAudioRequest: PermissionRequest? = null
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingDeepLink: DeepLinkTarget? = null
    private var pageLoaded = false

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { /* Permission result handled dynamically on next notification */ }

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        val req = pendingAudioRequest
        pendingAudioRequest = null
        if (req != null) {
            if (granted) req.grant(req.resources) else req.deny()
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

        if (prefs.isBackgroundSyncEnabled()) {
            T3SyncForegroundService.syncState(this, true)
        }
        maybeRequestNotificationPermission()
        captureDeepLink(intent)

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
        captureDeepLink(intent)
        deliverPendingDeepLink()
    }

    override fun onResume() {
        super.onResume()
        val configured = prefs.getServerUrl()
        val loadedOrigin = currentOriginUrl.get()
        if (configured != null && webView == null) {
            mountWebView(configured)
        } else if (configured != null && loadedOrigin != null && !NotificationRouting.isSameOrigin(loadedOrigin, configured)) {
            webView?.loadUrl(configured)
        }
    }

    override fun onDestroy() {
        pendingAudioRequest?.deny()
        pendingAudioRequest = null
        pendingFileCallback?.onReceiveValue(null)
        pendingFileCallback = null
        webView?.destroy()
        webView = null
        super.onDestroy()
    }

    private fun captureDeepLink(intent: Intent?) {
        val data = intent?.dataString ?: return
        val target = NotificationRouting.parseDeepLink(data) ?: return
        pendingDeepLink = target
        target.threadKey?.let { channels.clearThreadNotification(it) }
    }

    private fun deliverPendingDeepLink() {
        val target = pendingDeepLink ?: return
        val wv = webView ?: return
        if (!pageLoaded) return
        pendingDeepLink = null

        val payload = JSONObject()
            .put("threadId", target.threadId)
            .put("environmentId", target.environmentId)
            .put("threadKey", target.threadKey)
            .toString()
        val js = "window.__t3InfinityOpenThread && window.__t3InfinityOpenThread($payload);"
        wv.evaluateJavascript(js, null)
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

    @SuppressLint("SetJavaScriptEnabled")
    private fun mountWebView(serverUrl: String) {
        setupContainer?.let { rootContainer.removeView(it) }
        setupContainer = null
        pageLoaded = false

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
            getCurrentOriginUrl = { currentOriginUrl.get() },
            onThemeColor = { hex, isDark -> applySystemBarTheme(hex, isDark) },
            onRequestNotificationPermission = { runOnUiThread { maybeRequestNotificationPermission() } },
        )
        wv.addJavascriptInterface(bridge, "T3InfinityAndroid")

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
                    NotificationRouting.parseDeepLink(targetUrl)?.let {
                        pendingDeepLink = it
                        deliverPendingDeepLink()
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

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                currentOriginUrl.set(url)
                pageLoaded = true
                deliverPendingDeepLink()
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                val wantsAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (!wantsAudio) {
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
}
