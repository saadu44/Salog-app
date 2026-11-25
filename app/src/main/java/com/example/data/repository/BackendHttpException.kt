package com.example.data.repository

/**
 * The Salog server answered, and the answer was not a success. Carries the HTTP status as well as
 * the server's own message.
 *
 * It is still an IllegalStateException with exactly the message callRenderBackend() has always put
 * in one, so every caller that only shows .message - nearly all of them - behaves as before, and so
 * do the two places that check "is IllegalStateException". What it adds is a way to tell what KIND
 * of "no" it was: the server looked at what was asked and turned it down ([isRefusal]), as opposed
 * to not being able to deal with the request at all (a 5xx, too many requests, a session that has
 * expired). Asking again later can fix the second kind; it can never fix the first.
 *
 * Added for AuthViewModel.claimMissingUsername() (see UsernameCandidates.claimFirstGranted): it must
 * move on to the next @username only when the server REFUSED the one before, never because a
 * request happened to fail.
 */
class BackendHttpException(val status: Int, message: String) : IllegalStateException(message) {
    /** 400: what was asked for is not acceptable. 409: it clashes with something that already exists. */
    val isRefusal: Boolean get() = status == 400 || status == 409
}
