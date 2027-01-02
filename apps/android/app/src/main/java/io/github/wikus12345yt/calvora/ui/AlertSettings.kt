package io.github.wikus12345yt.calvora.ui

import android.Manifest
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wikus12345yt.calvora.R
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Composable
internal fun AlertSettings(model: AppViewModel, state: UiState) {
    val context = LocalContext.current
    val alerts = model.alerts
    var open by remember { mutableStateOf(false) }
    var blocked by remember { mutableStateOf(false) }
    var enabled by remember { mutableStateOf(alerts.enabled) }
    LifecycleResumeEffect(model) {
        model.checkSession()
        enabled = alerts.enabled
        if (open || enabled) blocked = !alerts.allowed()
        onPauseOrDispose { }
    }
    fun enable() {
        alerts.enable()
        enabled = alerts.enabled
        blocked = !enabled
        if (enabled) model.refresh(sync = false)
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted && model.state.value.signedIn) enable() else blocked = true
    }
    TextButton(onClick = {
        alerts.createChannel()
        enabled = alerts.enabled
        blocked = !alerts.allowed() && (enabled || Build.VERSION.SDK_INT < 33 || blocked)
        open = true
    }) { Text(stringResource(R.string.alerts)) }
    if (!open) return
    AlertDialog(
        onDismissRequest = { open = false },
        title = { Text(stringResource(R.string.alerts)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(stringResource(R.string.delivery_limits))
                Text(stringResource(R.string.enable_alerts))
                Switch(checked = enabled, enabled = !state.busy, onCheckedChange = { value ->
                    if (!value) {
                        alerts.clear()
                        enabled = false
                    } else if (Build.VERSION.SDK_INT >= 33 && !alerts.allowed()) {
                        permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                    } else enable()
                })
                if (blocked) {
                    Text(stringResource(R.string.blocked))
                    TextButton(onClick = {
                        context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
                    }) { Text(stringResource(R.string.settings)) }
                }
                val last = maxOf(state.lastSync ?: 0L, alerts.prefs.getLong("last", 0))
                if (last > 0) Text(stringResource(R.string.last_sync,
                    DateTimeFormatter.ofLocalizedDate(FormatStyle.SHORT)
                        .format(Instant.ofEpochMilli(last).atZone(state.zone)) + ", " + timeText(last, state.zone)))
                if (alerts.prefs.getBoolean("error", false)) Text(stringResource(R.string.sync_failed))
            }
        },
        confirmButton = { TextButton(onClick = { open = false }) { Text(stringResource(R.string.dismiss)) } },
    )
}
