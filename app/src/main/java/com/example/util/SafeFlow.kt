package com.example.util

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch

/**
 * Database flows must never take the whole app down. If a query fails (a damaged row, a full cursor window, a locked file)
 * the flow simply stops and the screen keeps what it already shows, instead of crashing the app.
 */
fun <T> Flow<T>.safeFlow(): Flow<T> = this.catch { e ->
    if (e is CancellationException) throw e
    Log.w("SafeFlow", "Database flow stopped: ${e.message}", e)
}
