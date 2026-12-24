package com.example.ui.auth

import android.content.Context
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Forum
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.ui.theme.ColorTheme
import com.example.util.tr
import kotlinx.coroutines.launch

/** Whether this phone has already been shown the first pages (25 Dec 2026). Once, ever: a signed-in person never sees them. */
object OnboardingStore {
    private const val PREFS = "salog_onboarding"
    fun seen(context: Context): Boolean = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("seen", false)
    fun markSeen(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("seen", true).apply()
    }
}

private class Page(val icon: ImageVector, val title: String, val body: String)

private val PAGES = listOf(
    Page(Icons.Filled.Groups, "Welcome to Salog", "See what your friends, pages and groups are sharing. Post photos, videos and news of your own."),
    Page(Icons.Filled.VerifiedUser, "Buy and sell with peace of mind", "With Salog Buyer Protection, your money is held safely until you confirm you received your order."),
    Page(Icons.Filled.Forum, "Chat and agree on a price", "Message sellers and friends, send voice notes, and make a price offer right in the chat."),
)

/**
 * The first pages someone sees after installing Salog (25 Dec 2026): three short pages of what the app is for, in its one
 * colour (white, near-black words, the brand's purple for the way on). "Get started" opens sign-up; "I already have an
 * account", the log-in; "Skip" goes straight to the log-in too.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun OnboardingScreen(
    onGetStarted: () -> Unit,
    onHaveAccount: () -> Unit,
    startPage: Int = 0
) {
    val pager = rememberPagerState(initialPage = startPage.coerceIn(0, PAGES.lastIndex)) { PAGES.size }
    val scope = rememberCoroutineScope()
    val last = pager.currentPage == PAGES.lastIndex
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.surface)
            .statusBarsPadding()
            .navigationBarsPadding()
            .testTag("onboarding")
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier.padding(start = 12.dp).size(32.dp).clip(RoundedCornerShape(9.dp)).background(ColorTheme.brand),
                contentAlignment = Alignment.Center
            ) { Text(tr("S"), color = ColorTheme.onPrimary, fontWeight = FontWeight.Black, fontSize = 17.sp) }
            Spacer(Modifier.width(10.dp))
            Text(tr("Salog"), style = MaterialTheme.typography.titleLarge, color = ColorTheme.textPrimary, modifier = Modifier.weight(1f))
            if (!last) TextButton(onClick = onHaveAccount, modifier = Modifier.testTag("onboarding_skip")) {
                Text(tr("Skip"), color = ColorTheme.textSecondary, fontWeight = FontWeight.SemiBold)
            }
        }

        HorizontalPager(state = pager, modifier = Modifier.weight(1f).fillMaxWidth()) { i ->
            val page = PAGES[i]
            Column(
                modifier = Modifier.fillMaxSize().padding(horizontal = 32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center
            ) {
                Box(
                    modifier = Modifier.size(132.dp).clip(CircleShape).background(ColorTheme.brandSoft),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(page.icon, contentDescription = null, tint = ColorTheme.brand, modifier = Modifier.size(64.dp))
                }
                Spacer(Modifier.height(36.dp))
                Text(
                    tr(page.title),
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                    color = ColorTheme.textPrimary,
                    textAlign = TextAlign.Center
                )
                Spacer(Modifier.height(12.dp))
                Text(
                    tr(page.body),
                    style = MaterialTheme.typography.bodyLarge,
                    color = ColorTheme.textSecondary,
                    textAlign = TextAlign.Center
                )
            }
        }

        // where one is in the three, the chosen dot drawn longer
        Row(
            modifier = Modifier.fillMaxWidth().padding(vertical = 16.dp),
            horizontalArrangement = Arrangement.Center
        ) {
            PAGES.indices.forEach { i ->
                val on = pager.currentPage == i
                val width by animateDpAsState(if (on) 22.dp else 8.dp, label = "dot_w")
                val color by animateColorAsState(if (on) ColorTheme.brand else ColorTheme.borderStrong, label = "dot_c")
                Box(Modifier.padding(horizontal = 4.dp).height(8.dp).width(width).clip(CircleShape).background(color))
            }
        }

        Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 12.dp)) {
            Button(
                onClick = { if (last) onGetStarted() else scope.launch { pager.animateScrollToPage(pager.currentPage + 1) } },
                modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).testTag("onboarding_next"),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = ColorTheme.brand, contentColor = ColorTheme.onPrimary)
            ) {
                Text(if (last) tr("Get started") else tr("Next"), fontWeight = FontWeight.Bold, fontSize = 16.sp)
            }
            TextButton(onClick = onHaveAccount, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("onboarding_have_account")) {
                Text(tr("I already have an account"), color = ColorTheme.brand, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}
