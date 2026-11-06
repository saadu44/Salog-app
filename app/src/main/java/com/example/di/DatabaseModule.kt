package com.example.di

import com.example.data.local.AppDatabase
import org.koin.android.ext.koin.androidContext
import org.koin.dsl.module

/**
 * Koin module providing local Room database instances, DAOs, and the 
 */
val databaseModule = module {

    // Singleton Room AppDatabase
    single<AppDatabase> {
        AppDatabase.getDatabase(androidContext())
    }

    // Individual DAOs for granular dependency injection
    single { get<AppDatabase>().postDao() }
    single { get<AppDatabase>().productDao() }
    single { get<AppDatabase>().userDao() }
    single { get<AppDatabase>().orderDao() }
    single { get<AppDatabase>().commentDao() }
    single { get<AppDatabase>().addressDao() }
    single { get<AppDatabase>().chatDao() }
    single { get<AppDatabase>().notificationDao() }
    single { get<AppDatabase>().communityDao() }

    // FirestoreSyncHelper for real-time Cloud Firestore synchronization of posts, orders, products, and comments
    single<com.example.data.sync.FirestoreSyncHelper> {
        com.example.data.sync.FirestoreSyncHelper(
            postDao = get(),
            orderDao = get(),
            productDao = get(),
            commentDao = get()
        )
    }

    // FirestoreChatManager for real-time Cloud Firestore messaging and negotiations
    single<com.example.data.sync.FirestoreChatManager> {
        com.example.data.sync.FirestoreChatManager(
            chatDao = get()
        )
    }
}
