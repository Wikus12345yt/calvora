package io.github.wikus12345yt.calvora

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import io.github.wikus12345yt.calvora.ui.AppViewModel
import io.github.wikus12345yt.calvora.ui.CalvoraApp
import io.github.wikus12345yt.calvora.ui.CalvoraTheme

class MainActivity : ComponentActivity() {
    private val model: AppViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { CalvoraTheme { CalvoraApp(model) } }
    }
}
