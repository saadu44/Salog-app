package com.example.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CoroutineScope

/**
 * Like LaunchedEffect, but the work runs ONLY while the app is on screen. When the person locks the phone or switches to
 * another app it stops at once (no battery or data used), and starts again from the top when they come back.
 * Use it for anything that repeats (checking for new messages, timers, watching what is visible).
 */
@Composable
fun ForegroundEffect(vararg keys: Any?, block: suspend CoroutineScope.() -> Unit) {
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(owner, *keys) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { block() }
    }
}
