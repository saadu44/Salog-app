package com.example.shadows

import com.google.firebase.firestore.FirebaseFirestore
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

/**
 * Robolectric shadow for FirebaseFirestore.getInstance().
 *
 * Why this exists: a thread dump taken while CI hung proved the real
 * FirebaseFirestore.getInstance() tries to construct a FirestoreClient with a real
 * gRPC transport, and Robolectric's sandboxed classloader gets stuck instrumenting
 * gRPC's bytecode while holding its one shared classloader lock -- freezing every
 * thread in the test JVM, not just the one that called it (this also caught
 * unrelated background work, e.g. SalogRepository.updateCurrentUser's fire-and-forget
 * Firestore sync coroutine). Real network/Firestore access was never going to work
 * inside a local, JVM-only unit test sandbox.
 *
 * The fix: make getInstance() fail FAST instead of hanging, before the real method
 * body ever touches gRPC. Every call site in this app already wraps
 * FirebaseFirestore.getInstance() in a try/catch (or a `by lazy` / custom getter that
 * itself catches and returns null) to handle the real-world case where Firebase isn't
 * configured yet -- so throwing the exact exception type the real SDK throws when
 * FirebaseApp isn't initialized slots into that existing, already-tested error
 * handling with zero production code changes. Registered for every Robolectric test
 * via app/src/test/resources/robolectric.properties.
 */
@Implements(FirebaseFirestore::class)
class ShadowFirebaseFirestore {
    companion object {
        @JvmStatic
        @Implementation
        fun getInstance(): FirebaseFirestore {
            throw IllegalStateException(
                "Firestore is shadowed out in Robolectric unit tests (see ShadowFirebaseFirestore) -- " +
                "the real client hangs under Robolectric's classloader instrumenting gRPC's bytecode."
            )
        }
    }
}
