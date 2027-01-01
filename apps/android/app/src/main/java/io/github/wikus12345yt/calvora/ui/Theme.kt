package io.github.wikus12345yt.calvora.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// The same palette as the web app.
private val light = lightColorScheme(
    primary = Color(0xFF4338CA), onPrimary = Color.White,
    primaryContainer = Color(0xFFE0E7FF), onPrimaryContainer = Color(0xFF3730A3),
    background = Color(0xFFF8FAFC), onBackground = Color(0xFF0F172A),
    surface = Color(0xFFF8FAFC), onSurface = Color(0xFF0F172A), onSurfaceVariant = Color(0xFF475569),
)
private val dark = darkColorScheme(
    primary = Color(0xFFA5B4FC), onPrimary = Color(0xFF1E1B4B),
    primaryContainer = Color(0xFF31396C), onPrimaryContainer = Color(0xFFC7D2FE),
    background = Color(0xFF0E1524), onBackground = Color(0xFFF1F5F9),
    surface = Color(0xFF0E1524), onSurface = Color(0xFFF1F5F9), onSurfaceVariant = Color(0xFFB9C6DB),
)

@Composable
fun CalvoraTheme(content: @Composable () -> Unit) =
    MaterialTheme(if (isSystemInDarkTheme()) dark else light, content = content)
