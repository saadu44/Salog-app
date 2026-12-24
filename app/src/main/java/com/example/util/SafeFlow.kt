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

/**
 * A live Firestore listener, as a flow that never takes a screen down (24 Dec 2026). Built as callbackFlow is - the
 * listener added, then awaitClose - but if the listener cannot even be started (Firestore out of reach, or a path made
 * from a blank id, which Firestore refuses at once) the flow simply ends, as [safeFlow] does for the phone's own
 * database, and the screen keeps what it shows. Before, such a failure travelled to the screen collecting the flow and
 * closed the app.
 */
fun <T> firestoreFlow(block: suspend kotlinx.coroutines.channels.ProducerScope<T>.() -> Unit): Flow<T> =
    kotlinx.coroutines.flow.callbackFlow(block).safeFlow()
