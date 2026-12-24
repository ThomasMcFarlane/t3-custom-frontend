package dev.dynacom.t3infinity

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.provider.Settings
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class NotificationSettingsActivity : AppCompatActivity() {
    private lateinit var prefs: T3Preferences
    private lateinit var channels: NotificationChannelManager
    private lateinit var contentList: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = T3Preferences(this)
        channels = NotificationChannelManager(this).also { it.ensureDefaultChannels() }

        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.BLACK
        window.navigationBarColor = Color.BLACK
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = false
        controller.isAppearanceLightNavigationBars = false

        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.BLACK)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }
        val pad = (16 * resources.displayMetrics.density).toInt()
        contentList = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }
        scroll.addView(contentList)
        setContentView(scroll)

        ViewCompat.setOnApplyWindowInsetsListener(scroll) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        renderSettings()
    }

    private fun renderSettings() {
        contentList.removeAllViews()
        val gap = (12 * resources.displayMetrics.density).toInt()

        contentList.addView(sectionTitle("T3 Infinity Mobile"))

        val syncSwitch = Switch(this).apply {
            text = "Keep background sync connected"
            setTextColor(Color.WHITE)
            isChecked = prefs.isBackgroundSyncEnabled()
            setOnCheckedChangeListener { _, checked ->
                prefs.setBackgroundSyncEnabled(checked)
                T3SyncForegroundService.syncState(this@NotificationSettingsActivity, checked)
            }
        }
        contentList.addView(syncSwitch, rowParams(gap))

        val serverBtn = Button(this).apply {
            text = "Server URL: ${prefs.getServerUrl() ?: "Not set"}"
            setOnClickListener { promptServerUrl() }
        }
        contentList.addView(serverBtn, rowParams(gap))

        contentList.addView(sectionTitle("Default Notification Channels"))
        contentList.addView(
            channelButton("Needs Input & Questions (System Channel)", NotificationRouting.CHANNEL_ALERTS),
            rowParams(gap / 2),
        )
        contentList.addView(
            channelButton("Agent Activity (System Channel)", NotificationRouting.CHANNEL_ACTIVITY),
            rowParams(gap / 2),
        )

        val groups = prefs.getKnownGroups()
        contentList.addView(sectionTitle("Per-Group Notifications (${groups.size})"))
        if (groups.isEmpty()) {
            contentList.addView(mutedLabel("Open T3 Infinity to sync your sidebar groups."), rowParams(gap / 2))
        } else {
            for (group in groups) {
                contentList.addView(
                    scopeControlRow(
                        label = group.name,
                        currentMode = prefs.getGroupMode(group.id),
                        onSelectMode = { mode ->
                            prefs.setGroupMode(group.id, mode)
                            renderSettings()
                        },
                        onSystemChannel = {
                            val ch = channels.ensureGroupChannel(group.id, group.name)
                            openSystemChannel(ch)
                        },
                    ),
                    rowParams(gap / 2),
                )
            }
        }

        val threads = prefs.getKnownThreads()
        contentList.addView(sectionTitle("Per-Thread Notifications (${threads.size})"))
        if (threads.isEmpty()) {
            contentList.addView(mutedLabel("Active threads will appear here automatically."), rowParams(gap / 2))
        } else {
            for (thread in threads) {
                contentList.addView(
                    scopeControlRow(
                        label = thread.name,
                        currentMode = prefs.getThreadMode(thread.id),
                        onSelectMode = { mode ->
                            prefs.setThreadMode(thread.id, mode)
                            renderSettings()
                        },
                        onSystemChannel = {
                            val ch = channels.ensureThreadChannel(thread.id, thread.name)
                            openSystemChannel(ch)
                        },
                    ),
                    rowParams(gap / 2),
                )
            }
        }
    }

    private fun scopeControlRow(
        label: String,
        currentMode: NotificationMode,
        onSelectMode: (NotificationMode) -> Unit,
        onSystemChannel: () -> Unit,
    ): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = (10 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.parseColor("#111114"))
        }
        val title = TextView(this).apply {
            text = "$label — ${currentMode.label}"
            setTextColor(Color.WHITE)
            textSize = 14f
        }
        val actions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val modeBtn = Button(this).apply {
            text = "Mode"
            setOnClickListener {
                val modes = NotificationMode.entries
                AlertDialog.Builder(this@NotificationSettingsActivity)
                    .setTitle(label)
                    .setItems(modes.map { it.label }.toTypedArray()) { _, which ->
                        onSelectMode(modes[which])
                    }
                    .show()
            }
        }
        val chBtn = Button(this).apply {
            text = "Sound / Channel"
            setOnClickListener { onSystemChannel() }
        }
        actions.addView(modeBtn)
        actions.addView(chBtn)
        row.addView(title)
        row.addView(actions)
        return row
    }

    private fun channelButton(label: String, channelId: String): Button = Button(this).apply {
        text = label
        setOnClickListener { openSystemChannel(channelId) }
    }

    private fun openSystemChannel(channelId: String) {
        val intent = Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
            putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
        }
        startActivity(intent)
    }

    private fun promptServerUrl() {
        val input = EditText(this).apply {
            setText(prefs.getServerUrl().orEmpty())
            setSingleLine(true)
        }
        AlertDialog.Builder(this)
            .setTitle("T3 Infinity Server URL")
            .setView(input)
            .setPositiveButton("Save") { _, _ ->
                if (prefs.setServerUrl(input.text.toString()) != null) {
                    renderSettings()
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun sectionTitle(text: String): TextView = TextView(this).apply {
        this.text = text
        setTextColor(Color.parseColor("#60A5FA"))
        textSize = 15f
        val top = (18 * resources.displayMetrics.density).toInt()
        setPadding(0, top, 0, (4 * resources.displayMetrics.density).toInt())
    }

    private fun mutedLabel(text: String): TextView = TextView(this).apply {
        this.text = text
        setTextColor(Color.parseColor("#A1A1AA"))
        textSize = 13f
    }

    private fun rowParams(topMarginPx: Int): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = topMarginPx }
}
