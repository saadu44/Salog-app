package com.example.data.local

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.TypeConverters
import com.example.data.model.*

@Database(
    entities = [
        User::class,
        Post::class,
        Comment::class,
        Product::class,
        Order::class,
        DeliveryAddress::class,
        ChatMessage::class,
        Conversation::class,
        NotificationItem::class,
        SalogPage::class,
        SalogGroup::class,
        LiveStream::class
    ],
    version = 20, // bumped: Product gained giglBoxDescription/giglBoxLengthCm/HeightCm/WidthCm (destructive migration below just rebuilds the local cache, which is always re-fetched from Firestore anyway)
    exportSchema = false
)
@TypeConverters(Converters::class)
abstract class AppDatabase : RoomDatabase() {
    abstract fun userDao(): UserDao
    abstract fun postDao(): PostDao
    abstract fun commentDao(): CommentDao
    abstract fun productDao(): ProductDao
    abstract fun orderDao(): OrderDao
    abstract fun addressDao(): AddressDao
    abstract fun chatDao(): ChatDao
    abstract fun notificationDao(): NotificationDao
    abstract fun communityDao(): CommunityDao

    companion object {
        @Volatile
        private var INSTANCE: AppDatabase? = null

        /** Chat messages learn to quote another message (reply) and to be taken back (deleted). Nothing is lost. */
        private val MIGRATION_6_7 = object : androidx.room.migration.Migration(6, 7) {
            override fun migrate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE chat_messages ADD COLUMN replyToId TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE chat_messages ADD COLUMN replyToName TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE chat_messages ADD COLUMN replyToText TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE chat_messages ADD COLUMN isDeleted INTEGER NOT NULL DEFAULT 0")
            }
        }

        /** Products learn per-state delivery prices. Nothing is lost. */
        private val MIGRATION_7_8 = object : androidx.room.migration.Migration(7, 8) {
            override fun migrate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE products ADD COLUMN deliveryZonesJson TEXT NOT NULL DEFAULT ''")
            }
        }

        /** Comments learn replies and likes. Nothing is lost. */
        private val MIGRATION_8_9 = object : androidx.room.migration.Migration(8, 9) {
            override fun migrate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE comments ADD COLUMN parentId TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE comments ADD COLUMN replyToId TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE comments ADD COLUMN replyToName TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE comments ADD COLUMN likesCount INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE comments ADD COLUMN repliesCount INTEGER NOT NULL DEFAULT 0")
            }
        }

        /** Products can have a video; a video post can point to its product. Nothing is lost. */
        private val MIGRATION_9_10 = object : androidx.room.migration.Migration(9, 10) {
            override fun migrate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE products ADD COLUMN videoUrl TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE posts ADD COLUMN productId TEXT NOT NULL DEFAULT ''")
            }
        }

        /** Products can offer Size/Color/etc. options with separate stock per combination; an order
         * remembers which combination was bought. Nothing is lost - every existing row just gets "". */
        private val MIGRATION_13_14 = object : androidx.room.migration.Migration(13, 14) {
            override fun migrate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE products ADD COLUMN variantsJson TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE orders ADD COLUMN variant TEXT NOT NULL DEFAULT ''")
            }
        }

        /** A seller can now pause a listing (hidden from buyers, cannot be bought) without deleting
         * it. Nothing is lost - every existing row just gets 1 (active), matching what every listing
         * already was before this switch existed. */
        private val MIGRATION_15_16 = object : androidx.room.migration.Migration(15, 16) {
            override fun migrate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE products ADD COLUMN isActive INTEGER NOT NULL DEFAULT 1")
            }
        }

        /** A seller can save their GIG Logistics pickup branch (set once, in Wallet). Nothing is
         * lost - every existing row just gets "" for all three, same as a seller who hasn't set one yet. */
        private val MIGRATION_16_17 = object : androidx.room.migration.Migration(16, 17) {
            override fun migrate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE users ADD COLUMN giglStationId TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE users ADD COLUMN giglStationName TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE users ADD COLUMN giglStateName TEXT NOT NULL DEFAULT ''")
            }
        }

        fun getDatabase(context: Context): AppDatabase {
            return INSTANCE ?: synchronized(this) {
                if (INSTANCE != null) return INSTANCE!!
                val appContext = context.applicationContext ?: context
                val db = try {
                    val instance = Room.databaseBuilder(
                        appContext,
                        AppDatabase::class.java,
                        "salog_database"
                    )
                        .addMigrations(MIGRATION_6_7, MIGRATION_7_8, MIGRATION_8_9, MIGRATION_9_10, MIGRATION_13_14, MIGRATION_15_16, MIGRATION_16_17)
                        .fallbackToDestructiveMigration(true)
                        .fallbackToDestructiveMigrationOnDowngrade(true)
                        .build()
                    // Proactively verify the database can open and write without throwing schema/corruption exceptions
                    instance.openHelper.writableDatabase
                    instance
                } catch (e: Throwable) {
                    android.util.Log.e("AppDatabase", "Persistent database failed to open or migrate: ${e.message}. Deleting file and recreating.", e)
                    try {
                        appContext.deleteDatabase("salog_database")
                        val cleanInstance = Room.databaseBuilder(
                            appContext,
                            AppDatabase::class.java,
                            "salog_database"
                        )
                            .fallbackToDestructiveMigration(true)
                            .fallbackToDestructiveMigrationOnDowngrade(true)
                            .build()
                        cleanInstance.openHelper.writableDatabase
                        cleanInstance
                    } catch (e2: Throwable) {
                        android.util.Log.e("AppDatabase", "Falling back to in-memory database: ${e2.message}", e2)
                        Room.inMemoryDatabaseBuilder(
                            appContext,
                            AppDatabase::class.java
                        )
                            .fallbackToDestructiveMigration(true)
                            .fallbackToDestructiveMigrationOnDowngrade(true)
                            .build()
                    }
                }
                INSTANCE = db
                db
            }
        }
    }
}
