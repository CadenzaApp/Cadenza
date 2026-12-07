package expo.modules.applemusickit.AppleMusicKitModule

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.apple.android.sdk.authentication.AuthenticationFactory
import com.apple.android.sdk.authentication.AuthenticationManager
import com.apple.android.sdk.authentication.TokenProvider
import com.apple.android.music.playback.controller.MediaPlayerController
import com.apple.android.music.playback.controller.MediaPlayerControllerFactory
import com.apple.android.music.playback.queue.CatalogPlaybackQueueItemProvider
import com.apple.android.music.playback.queue.PlaybackQueueInsertionType
import com.apple.android.music.playback.model.MediaContainerType
import com.apple.android.music.playback.model.MediaItemType
import com.apple.android.music.playback.model.MediaPlayerException
import com.apple.android.music.playback.model.PlaybackQueueMoveTargetType
import com.apple.android.music.playback.model.PlaybackRepeatMode
import com.apple.android.music.playback.model.PlaybackShuffleMode
import com.apple.android.music.playback.model.PlaybackState
import com.apple.android.music.playback.model.PlayerMediaItem
import com.apple.android.music.playback.model.PlayerQueueItem
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

class AppleMusicKitModule : Module() {

    private val TAG = "AppleMusicKit"
    private val favoriteRatingBody = """{"type":"rating","attributes":{"value":1}}"""

    private var pendingPromise: Promise? = null
    private var authManager: AuthenticationManager? = null

    @Volatile
    private var developerToken: String? = null

    @Volatile
    private var userToken: String? = null

    @Volatile
    private var storefrontId: String? = null

    private var playerController: MediaPlayerController? = null

    // the controller cannot empty its queue, so after `stop` the snapshot
    // hides the item it keeps until a new queue is prepared. true from the
    // start too: `preparePlayer` builds the controller before anything of
    // ours is queued
    private var stopped = true

    // Loaded once, by whichever thread asks first. `lazy` is synchronized, so
    // a command on the main thread waits for a `preparePlayer` still loading.
    // A failure is not retried: the only cause is a device the SDK cannot run on.
    private val nativeLibrariesLoaded: Boolean by lazy {
        // Disable JavaCPP's memory guard. It compares the whole process RSS
        // to 2x the Java heap limit and throws OutOfMemoryError past it,
        // e.g. on skip. It reads these once, when org.bytedeco.javacpp.Pointer
        // initializes, and loading appleMusicSDK does that from JNI_OnLoad.
        // So they must be set before loadLibrary, or they are ignored.
        System.setProperty("org.bytedeco.javacpp.maxphysicalbytes", "0")
        System.setProperty("org.bytedeco.javacpp.maxbytes", "0")

        try {
            System.loadLibrary("c++_shared")
            System.loadLibrary("appleMusicSDK")
            Log.i(TAG, "Native C++ libraries loaded successfully.")
            true
        } catch (e: Throwable) {
            Log.e(TAG, "Failed to load native Apple Music libraries.", e)
            false
        }
    }

    // Expo's default async queue is one thread. A read that ran there held
    // every other Apple Music read until the response was downloaded and
    // parsed. These run on their own pool, so two callers proceed together.
    private val apiScope = CoroutineScope(
        SupervisorJob() + Dispatchers.IO.limitedParallelism(8)
    )

    // One client keeps the connection to api.music.apple.com. Closing it
    // after each call, which HttpURLConnection.disconnect did, paid for a
    // new handshake every time. OkHttp returns the socket to this pool.
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build()

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    // Tells JS the moment the player moves, so a snapshot is read then
    // instead of at the next poll, up to 750 ms later. That poll is what kept
    // the play button spinning after the music had started. The body is
    // empty: JS reads the snapshot itself, through its usual checks.
    private val playerListener = object : MediaPlayerController.Listener {
        private fun changed() =
            this@AppleMusicKitModule.sendEvent(PLAYBACK_STATE_EVENT, emptyMap<String, Any?>())

        override fun onPlaybackStateChanged(
            controller: MediaPlayerController,
            previousState: Int,
            currentState: Int
        ) = changed()

        override fun onBufferingStateChanged(
            controller: MediaPlayerController,
            buffering: Boolean
        ) = changed()

        override fun onCurrentItemChanged(
            controller: MediaPlayerController,
            previousItem: PlayerQueueItem?,
            currentItem: PlayerQueueItem?
        ) = changed()

        override fun onPlaybackError(
            controller: MediaPlayerController,
            error: MediaPlayerException
        ) = changed()

        override fun onPlayerStateRestored(controller: MediaPlayerController) {}
        override fun onPlaybackStateUpdated(controller: MediaPlayerController) {}
        override fun onItemEnded(
            controller: MediaPlayerController,
            item: PlayerQueueItem,
            endPosition: Long
        ) {}
        override fun onMetadataUpdated(controller: MediaPlayerController, item: PlayerQueueItem) {}
        override fun onPlaybackQueueChanged(
            controller: MediaPlayerController,
            items: MutableList<PlayerQueueItem>
        ) {}
        override fun onPlaybackQueueItemsAdded(
            controller: MediaPlayerController,
            insertionType: Int,
            containerType: Int,
            itemType: Int
        ) {}
        override fun onPlaybackRepeatModeChanged(controller: MediaPlayerController, mode: Int) {}
        override fun onPlaybackShuffleModeChanged(controller: MediaPlayerController, mode: Int) {}
    }

    private fun getOrCreatePlayerController(): MediaPlayerController? {
        if (playerController != null) return playerController

        Log.i(TAG, "Initializing MediaPlayerController...")

        val context = appContext.reactContext ?: run {
            Log.e(TAG, "React Context is null!")
            return null
        }

        // the SDK needs its native libraries before the controller exists
        if (!nativeLibrariesLoaded) return null

        val tokenProvider = object : TokenProvider {
            override fun getDeveloperToken(): String {
                try {
                    val token = this@AppleMusicKitModule.developerToken?.trim() ?: ""
                    if (token.isEmpty()) {
                        Log.w(TAG, "SDK requested Developer Token, but it is empty!")
                    }
                    return token
                } catch (e: Exception) {
                    Log.e(TAG, "Error providing Developer Token", e)
                    return ""
                }
            }

            override fun getUserToken(): String {
                try {
                    val token = this@AppleMusicKitModule.userToken?.trim() ?: ""
                    if (token.isEmpty()) {
                        Log.w(TAG, "SDK requested User Token, but it is empty!")
                    }
                    return token
                } catch (e: Exception) {
                    Log.e(TAG, "Error providing User Token", e)
                    return ""
                }
            }
        }

        try {
            playerController = MediaPlayerControllerFactory.createLocalController(context, tokenProvider)
            playerController?.addListener(playerListener)
            Log.i(TAG, "MediaPlayerController successfully created!")
        } catch (e: Throwable) {
            Log.e(TAG, "Failed to create player controller", e)
        }

        return playerController
    }

    private fun formatPlayerMediaItem(item: PlayerMediaItem): Map<String, Any> {
        val result = mutableMapOf<String, Any>(
            "id" to (item.subscriptionStoreId ?: ""),
            "catalogId" to (item.subscriptionStoreId ?: ""),
            "resourceKind" to "song",
            "source" to "catalog",
            "playbackType" to "song",
            "title" to (item.title ?: "Unknown Title"),
            "artistName" to (item.artistName ?: "Unknown Artist")
        )

        item.getArtworkUrl(200, 200)?.takeIf { it.isNotBlank() }?.let {
            result["artworkUrl"] = it
        }
        item.getArtworkUrl(1200, 1200)?.takeIf { it.isNotBlank() }?.let {
            result["artworkUrlLarge"] = it
        }
        item.albumTitle?.takeIf { it.isNotBlank() }?.let { result["albumName"] = it }
        item.albumSubscriptionStoreId?.takeIf { it.isNotBlank() }?.let { result["albumID"] = it }
        item.url?.takeIf { it.isNotBlank() }?.let { result["shareUrl"] = it }
        if (item.duration > 0) result["songDuration"] = item.duration / 1000.0

        return result
    }

    private fun playbackSnapshot(controller: MediaPlayerController): Map<String, Any> {
        val progressMs = controller.currentPosition
        val durationMs = controller.duration
        val snapshot = mutableMapOf<String, Any>(
            "isPlaying" to (controller.playbackState == PlaybackState.PLAYING),
            "isLoading" to controller.isBuffering,
            "progress" to if (progressMs >= 0) progressMs / 1000.0 else 0.0
        )

        if (durationMs > 0) snapshot["duration"] = durationMs / 1000.0
        if (!stopped) {
            controller.currentItem?.item?.let {
                snapshot["currentTrack"] = formatPlayerMediaItem(it)
            }
        }
        snapshot["shuffleMode"] = when (controller.shuffleMode) {
            PlaybackShuffleMode.SHUFFLE_MODE_SONGS -> "songs"
            else -> "off"
        }
        snapshot["repeatMode"] = when (controller.repeatMode) {
            PlaybackRepeatMode.REPEAT_MODE_ONE -> "one"
            PlaybackRepeatMode.REPEAT_MODE_ALL -> "all"
            else -> "off"
        }

        return snapshot
    }

    override fun definition() = ModuleDefinition {
        Name("AppleMusicKit")
        Events(PLAYBACK_STATE_EVENT)
        OnDestroy {
            try {
                playerController?.removeListener(playerListener)
                playerController?.pause()
                playerController?.javaClass?.getMethod("release")?.invoke(playerController)
            } catch (e: Exception) {
                Log.w(TAG, "Player release skipped or failed during destroy", e)
            } finally {
                playerController = null
            }
        }

        AsyncFunction("authorize") { devToken: String, promise: Promise ->
            val activity = appContext.currentActivity
            if (activity == null) {
                promise.reject("ERR_NO_ACTIVITY", "No foreground activity available", null)
                return@AsyncFunction
            }
            if (pendingPromise != null) {
                promise.reject("ERR_AUTH_IN_PROGRESS", "Apple Music authorization is already in progress", null)
                return@AsyncFunction
            }
            developerToken = devToken
            pendingPromise = promise
            authManager = AuthenticationFactory.createAuthenticationManager(activity)

            try {
                if (!hasUsableAppleMusic(activity)) throw ActivityNotFoundException()
                // Opens Apple Music's sign in straight from this activity with the
                // link Apple's SDK builds, skipping the SDK's own in-between
                // activity. Apple Music returns by sending its task to the back, so
                // if the user left it mid sign in they land on the home screen.
                // Reopening Cadenza from its icon then clears every activity above
                // MainActivity (singleTask), and the in-between one died there with
                // the token. Started from here, the result waits on MainActivity.
                val uri = Uri.Builder()
                    .scheme("musicsdk")
                    .authority("applemusic")
                    .path("authenticate-v1")
                    .appendQueryParameter("appPackage", activity.packageName)
                    .appendQueryParameter("devToken", devToken)
                    .build()
                activity.startActivityForResult(Intent(Intent.ACTION_VIEW, uri), APPLE_MUSIC_REQUEST_CODE)
            } catch (e: ActivityNotFoundException) {
                // the sign in screen belongs to the Apple Music app, so there
                // is nothing to open without it. a status, not a rejection,
                // so JS shows the reason the same way iOS does
                pendingPromise = null
                authManager = null
                promise.resolve(
                    mapOf(
                        "status" to "failed",
                        "error" to "Install or update the Apple Music app to connect your account."
                    )
                )
            } catch (e: Exception) {
                pendingPromise = null
                authManager = null
                promise.resolve(
                    mapOf("status" to "failed", "error" to (e.message ?: "Could not open Apple Music sign in."))
                )
            }
        }

        // Getting a token on Android always opens the Apple Music app's own
        // screen, so there is no silent refresh. JS falls back to reconnect.
        AsyncFunction("refreshUserToken") { _: String ->
            mapOf("status" to "unknown", "error" to "Android cannot refresh the Apple Music token silently.")
        }

        // the Android SDK has no subscription check. an empty map is "unknown",
        // which JS treats as able to play once connected
        AsyncFunction("getSubscription") {
            emptyMap<String, Boolean>()
        }

        AsyncFunction("setTokens") { devToken: String, usrToken: String? ->
            developerToken = devToken
            userToken = usrToken
            storefrontId = null
            Log.i(TAG, "Tokens restored/cleared from JS.")
        }

        OnActivityResult { _, payload ->
            if (payload.requestCode != APPLE_MUSIC_REQUEST_CODE) return@OnActivityResult
            val promise = pendingPromise
            val manager = authManager
            pendingPromise = null
            authManager = null

            if (promise == null || manager == null) return@OnActivityResult

            if (payload.resultCode == Activity.RESULT_CANCELED) {
                promise.resolve(mapOf("status" to "canceled", "error" to "User canceled the authentication flow"))
                return@OnActivityResult
            }

            try {
                val result = manager.handleTokenResult(payload.data)
                if (result.isError) {
                    promise.resolve(
                        mapOf(
                            "status" to "failed",
                            "error" to (result.error?.toString() ?: "Unknown error")
                        )
                    )
                } else {
                    userToken = result.musicUserToken
                    Log.i(TAG, "Authorization Successful. User Token length: ${userToken?.length}")
                    promise.resolve(mapOf("status" to "authorized", "userToken" to result.musicUserToken))
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to process Apple Music auth result", e)
                promise.resolve(
                    mapOf("status" to "failed", "error" to "Apple Music couldn't connect. Please try again.")
                )
            }
        }

        // the queue commands below prepare with play-when-ready on, so they
        // start playing themselves and need no `play` after them
        Constant("queueStartsPlayback") { true }

        // Builds the controller ahead of the first play, which otherwise pays
        // for it. Call it only once the tokens are set, since the controller
        // depends on them. The libraries load on this pool rather than the
        // main thread; only the controller is built there. Resolves whether
        // the player exists.
        AsyncFunction("preparePlayer") { promise: Promise ->
            if (!nativeLibrariesLoaded) {
                promise.resolve(false)
                return@AsyncFunction
            }
            Handler(Looper.getMainLooper()).post {
                promise.resolve(getOrCreatePlayerController() != null)
            }
        }.runOnQueue(apiScope)

        AsyncFunction("play") { promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                val controller = getOrCreatePlayerController()
                if (controller == null) {
                    promise.reject("ERR_PLAYER_UNAVAILABLE", "Apple Music player is unavailable", null)
                } else {
                    controller.play()
                    promise.resolve(null)
                }
            }
        }

        AsyncFunction("pause") { promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                val controller = getOrCreatePlayerController()
                if (controller == null) {
                    promise.reject("ERR_PLAYER_UNAVAILABLE", "Apple Music player is unavailable", null)
                } else {
                    controller.pause()
                    promise.resolve(null)
                }
            }
        }

        // stops, and hides the kept item from the snapshot. nothing to stop
        // on a player that was never created
        AsyncFunction("stop") { promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                playerController?.stop()
                stopped = true
                promise.resolve(null)
            }
        }

        AsyncFunction("togglePlayerState") { promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                val controller = getOrCreatePlayerController()
                if (controller == null) {
                    promise.reject("ERR_PLAYER_UNAVAILABLE", "Apple Music player is unavailable", null)
                } else if (controller.playbackState == PlaybackState.PLAYING) {
                    controller.pause()
                } else {
                    controller.play()
                }
                if (controller != null) promise.resolve(null)
            }
        }

        AsyncFunction("getPlaybackSnapshot") { promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                // Snapshot polling starts when the root playback provider
                // mounts, potentially before Apple Music tokens are restored.
                // A read must not initialize the token-dependent controller.
                val controller = playerController
                if (controller == null) {
                    promise.resolve(
                        mapOf(
                            "isPlaying" to false,
                            "isLoading" to false,
                            "progress" to 0.0
                        )
                    )
                } else {
                    promise.resolve(playbackSnapshot(controller))
                }
            }
        }

        AsyncFunction("skipToNextEntry") { promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                val controller = getOrCreatePlayerController()
                if (controller == null) promise.reject("ERR_PLAYER_UNAVAILABLE", "Apple Music player is unavailable", null)
                else { controller.skipToNextItem(); promise.resolve(null) }
            }
        }

        AsyncFunction("skipToPreviousEntry") { promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                val controller = getOrCreatePlayerController()
                if (controller == null) promise.reject("ERR_PLAYER_UNAVAILABLE", "Apple Music player is unavailable", null)
                else { controller.skipToPreviousItem(); promise.resolve(null) }
            }
        }

        AsyncFunction("restartCurrentEntry") { promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                val controller = getOrCreatePlayerController()
                if (controller == null) promise.reject("ERR_PLAYER_UNAVAILABLE", "Apple Music player is unavailable", null)
                else { controller.seekToPosition(0); promise.resolve(null) }
            }
        }

        AsyncFunction("seekToTime") { time: Double, promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                val controller = getOrCreatePlayerController()
                if (controller == null) promise.reject("ERR_PLAYER_UNAVAILABLE", "Apple Music player is unavailable", null)
                else { controller.seekToPosition((time * 1000).toLong()); promise.resolve(null) }
            }
        }

        AsyncFunction("setPlaybackQueue") { id: String, type: String, promise: Promise ->
            Log.i(TAG, "Command: setPlaybackQueue(id=$id, type=$type)")

            val builder = CatalogPlaybackQueueItemProvider.Builder()
            when (type.lowercase()) {
                "album" -> builder.containers(MediaContainerType.ALBUM, id)
                "playlist" -> builder.containers(MediaContainerType.PLAYLIST, id)
                "song", "librarysong" -> builder.items(MediaItemType.SONG, id)
                else -> {
                    promise.reject("INVALID_TYPE", "Unsupported queue type: $type", null)
                    return@AsyncFunction
                }
            }
            val provider = builder.build()

            Handler(Looper.getMainLooper()).post {
                try {
                    val controller = getOrCreatePlayerController()
                    if (controller == null) {
                        promise.reject("ERR_PLAYER_UNAVAILABLE", "Apple Music player is unavailable", null)
                        return@post
                    }
                    Log.i(TAG, "Preparing provider on Main Thread...")
                    stopped = false
                    controller.prepare(provider, true)
                    promise.resolve(null)
                } catch (e: Exception) {
                    Log.e(TAG, "Error during prepare()", e)
                    promise.reject("PREPARE_ERROR", e.message, e)
                }
            }
        }

        AsyncFunction("setSongPlaybackQueue") {
            ids: List<String>, _types: List<String>, startIndex: Int, promise: Promise ->
            val songIds = ids.toTypedArray()
            if (songIds.isEmpty()) {
                promise.reject("ERR_NOT_FOUND", "No queue songs were supplied", null)
                return@AsyncFunction
            }
            val boundedIndex = startIndex.coerceIn(0, songIds.lastIndex)
            val provider = CatalogPlaybackQueueItemProvider.Builder()
                .items(MediaItemType.SONG, *songIds)
                .startItemIndex(boundedIndex)
                .build()

            Handler(Looper.getMainLooper()).post {
                try {
                    val controller = getOrCreatePlayerController()
                    if (controller == null) {
                        promise.reject("ERR_PLAYER_UNAVAILABLE", "Apple Music player is unavailable", null)
                    } else {
                        stopped = false
                        controller.prepare(provider, true)
                        promise.resolve(null)
                    }
                } catch (e: Exception) {
                    promise.reject("PREPARE_ERROR", e.message, e)
                }
            }
        }

        AsyncFunction("appendSongPlaybackQueue") {
            ids: List<String>, _types: List<String>, promise: Promise ->
            val songIds = ids.toTypedArray()
            if (songIds.isEmpty()) {
                promise.resolve(null)
                return@AsyncFunction
            }
            val provider = CatalogPlaybackQueueItemProvider.Builder()
                .items(MediaItemType.SONG, *songIds)
                .build()

            Handler(Looper.getMainLooper()).post {
                try {
                    val controller = getOrCreatePlayerController()
                    if (controller == null) {
                        promise.reject("ERR_PLAYER_UNAVAILABLE", "Apple Music player is unavailable", null)
                    } else {
                        controller.addQueueItems(
                            provider,
                            PlaybackQueueInsertionType.INSERTION_TYPE_AT_END
                        )
                        promise.resolve(null)
                    }
                } catch (e: Exception) {
                    promise.reject("QUEUE_APPEND_ERROR", e.message, e)
                }
            }
        }

        AsyncFunction("getSongInfo") { ids: List<String> ->
            if (ids.isEmpty()) return@AsyncFunction emptyList<Map<String, Any>>()

            val libraryIds = ids.filter { it.startsWith("i.") }
            val catalogIds = ids.filter { !it.startsWith("i.") }

            val fetchedResults = mutableListOf<Map<String, Any>>()

            // Fetch Library Songs
            if (libraryIds.isNotEmpty()) {
                val idsParam = libraryIds.joinToString(",") { encode(it) }
                val response = makeApiRequest("/v1/me/library/songs?ids=$idsParam&include=albums,artists", allowNotFound = true)
                val data = objectList(response["data"])
                fetchedResults.addAll(data.map { formatMediaItem(it) })
            }

            // Fetch Catalog Songs
            if (catalogIds.isNotEmpty()) {
                val idsParam = catalogIds.joinToString(",") { encode(it) }
                val response = makeApiRequest("/v1/catalog/${currentStorefrontId()}/songs?ids=$idsParam&include=albums,artists", allowNotFound = true)
                val data = objectList(response["data"])
                fetchedResults.addAll(data.map { formatMediaItem(it) })
            }

            // Restore original order
            // associateBy creates a Map<String, Map<String, Any>> keyed by the song's "id"
            val resultsMap = mutableMapOf<String, Map<String, Any>>()
            fetchedResults.forEach { result ->
                listOf(result["id"], result["catalogId"], result["libraryId"])
                    .filterIsInstance<String>()
                    .forEach { resultsMap[it] = result }
            }

            // mapNotNull preserves order of `ids` and filters out nulls
            return@AsyncFunction ids.mapNotNull { resultsMap[it] }
        }.runOnQueue(apiScope)

        AsyncFunction("getSongFavoriteStatus") { id: String ->
            return@AsyncFunction getSongFavoriteStatus(id)
        }.runOnQueue(apiScope)

        AsyncFunction("setSongFavoriteStatus") { id: String, isFavorite: Boolean ->
            val catalogId = resolveCatalogSongId(id)
            val encodedId = URLEncoder.encode(catalogId, "UTF-8")
            makeApiRequest(
                "/v1/me/ratings/songs/$encodedId",
                if (isFavorite) "PUT" else "DELETE",
                if (isFavorite) favoriteRatingBody else null
            )
            return@AsyncFunction mapOf("isFavorite" to isFavorite)
        }.runOnQueue(apiScope)

        AsyncFunction("getCollectionFavoriteStatus") { kind: String, id: String ->
            val catalogId = resolveCatalogId(id, kind)
            val encodedId = URLEncoder.encode(catalogId, "UTF-8")
            val response = makeApiRequest("/v1/catalog/${currentStorefrontId()}/$kind/$encodedId?extend=inFavorites")
            val resource = (response["data"] as? List<*>)?.firstOrNull() as? Map<*, *>
            val attributes = resource?.get("attributes") as? Map<*, *>
            return@AsyncFunction mapOf("isFavorite" to (attributes?.get("inFavorites") as? Boolean ?: false))
        }.runOnQueue(apiScope)

        AsyncFunction("setCollectionFavoriteStatus") { kind: String, id: String, isFavorite: Boolean ->
            val catalogId = resolveCatalogId(id, kind)
            val encodedId = URLEncoder.encode(catalogId, "UTF-8")
            makeApiRequest(
                "/v1/me/ratings/$kind/$encodedId",
                if (isFavorite) "PUT" else "DELETE",
                if (isFavorite) favoriteRatingBody else null
            )
            return@AsyncFunction mapOf("isFavorite" to isFavorite)
        }.runOnQueue(apiScope)

        AsyncFunction("getCollectionInfo") { kind: String, ids: List<String> ->
            if (ids.isEmpty()) return@AsyncFunction emptyList<Map<String, Any>>()

            val libraryIds = ids.filter { it.contains(".") }
            val catalogIds = ids.filter { !it.contains(".") }
            val fetchedResults = mutableListOf<Map<String, Any>>()

            if (libraryIds.isNotEmpty()) {
                val idsParam = libraryIds.joinToString(",") { encode(it) }
                val response = makeApiRequest("/v1/me/library/$kind?ids=$idsParam", allowNotFound = true)
                fetchedResults.addAll(objectList(response["data"]).map { formatMediaItem(it) })
            }

            if (catalogIds.isNotEmpty()) {
                val idsParam = catalogIds.joinToString(",") { encode(it) }
                val response = makeApiRequest("/v1/catalog/${currentStorefrontId()}/$kind?ids=$idsParam", allowNotFound = true)
                fetchedResults.addAll(objectList(response["data"]).map { formatMediaItem(it) })
            }

            val resultsMap = mutableMapOf<String, Map<String, Any>>()
            fetchedResults.forEach { result ->
                listOf(result["id"], result["catalogId"], result["libraryId"])
                    .filterIsInstance<String>()
                    .forEach { resultsMap[it] = result }
            }
            return@AsyncFunction ids.mapNotNull { resultsMap[it] }
        }.runOnQueue(apiScope)

        AsyncFunction("catalogSearch") { query: String, types: List<String>, requestedLimit: Int, requestedOffset: Int ->
            val encodedQuery = encode(query)
            val typesStr = types.joinToString(",")
            val options = mapOf(
                "limit" to requestedLimit.coerceIn(1, 25),
                "offset" to requestedOffset.coerceAtLeast(0)
            )
            val response = makeApiRequest(
                "/v1/catalog/${currentStorefrontId()}/search?term=$encodedQuery&types=$typesStr&${pageQuery(options)}"
            )
            val resultsObj = response["results"] as? Map<*, *>
            val songsObj = resultsObj?.get("songs") as? Map<*, *>
            val albumsObj = resultsObj?.get("albums") as? Map<*, *>
            val artistsObj = resultsObj?.get("artists") as? Map<*, *>
            val result = mutableMapOf<String, Any>(
                "songs" to objectList(songsObj?.get("data")).map { formatMediaItem(it) },
                "albums" to objectList(albumsObj?.get("data")).map { formatMediaItem(it) },
                "artists" to objectList(artistsObj?.get("data")).map { formatArtist(it) },
                "hasNextSongs" to !songsObj?.get("next")?.toString().isNullOrBlank(),
                "hasNextAlbums" to !albumsObj?.get("next")?.toString().isNullOrBlank(),
                "hasNextArtists" to !artistsObj?.get("next")?.toString().isNullOrBlank()
            )
            nextOffset(songsObj?.get("next")?.toString())?.let {
                result["nextSongsOffset"] = it
            }
            return@AsyncFunction result
        }.runOnQueue(apiScope)

        AsyncFunction("getUserPlaylists") { options: Map<String, Int> ->
            return@AsyncFunction collectionResult(
                makeApiRequest("/v1/me/library/playlists?${pageQuery(options)}")
            )
        }.runOnQueue(apiScope)
        AsyncFunction("getLibrarySongs") { options: Map<String, Any?> ->
            val pageOptions = mapOf(
                "limit" to ((options["limit"] as? Number)?.toInt() ?: 50),
                "offset" to ((options["offset"] as? Number)?.toInt() ?: 0)
            )
            return@AsyncFunction collectionResult(
                makeApiRequest("/v1/me/library/songs?${pageQuery(pageOptions)}&include=albums")
            )
        }.runOnQueue(apiScope)
        // Same endpoint iOS uses, so both platforms page identically. The
        // payload nests one level deeper than the plain library reads.
        AsyncFunction("searchLibrarySongs") { term: String, options: Map<String, Any?> ->
            val pageOptions = mapOf(
                "limit" to ((options["limit"] as? Number)?.toInt() ?: 50),
                "offset" to ((options["offset"] as? Number)?.toInt() ?: 0)
            )
            val response = makeApiRequest(
                "/v1/me/library/search?term=${encode(term)}&types=library-songs&${pageQuery(pageOptions)}"
            )
            return@AsyncFunction collectionResult(
                librarySearchPage(response, "library-songs")
            )
        }.runOnQueue(apiScope)

        // A playlist with no tracks answers 404, not an empty page, so it is
        // read as empty rather than reported as a failure.
        AsyncFunction("getPlaylistSongs") { playlistId: String, options: Map<String, Int> ->
            return@AsyncFunction collectionResult(
                makeApiRequest(
                    "/v1/me/library/playlists/${encode(playlistId)}/tracks?${pageQuery(options)}&include=albums",
                    allowNotFound = true
                )
            )
        }.runOnQueue(apiScope)
        AsyncFunction("getLibraryAlbums") { options: Map<String, Int> ->
            return@AsyncFunction collectionResult(
                makeApiRequest("/v1/me/library/albums?include=catalog&extend=inFavorites&${pageQuery(options)}")
            )
        }.runOnQueue(apiScope)
        // include=catalog so a library artist arrives already carrying the
        // catalog ID the artist screen needs, rather than costing a second
        // request per row before it can be opened.
        AsyncFunction("getLibraryArtists") { options: Map<String, Int> ->
            return@AsyncFunction artistCollectionResult(
                makeApiRequest("/v1/me/library/artists?include=catalog&${pageQuery(options)}")
            )
        }.runOnQueue(apiScope)
        // The library search payload nests one level deeper than a plain
        // library read, the same way searchLibrarySongs has to unwrap it.
        AsyncFunction("searchLibraryArtists") { term: String, options: Map<String, Int> ->
            val response = makeApiRequest(
                "/v1/me/library/search?term=${encode(term)}&types=library-artists" +
                    "&include[library-artists]=catalog&${pageQuery(options)}"
            )
            return@AsyncFunction artistCollectionResult(
                librarySearchPage(response, "library-artists")
            )
        }.runOnQueue(apiScope)
        // Albums or playlists in the user's library matching a term. One
        // function for both, since only the library search type differs.
        AsyncFunction("searchLibraryCollections") {
            term: String, kind: String, options: Map<String, Int> ->
            val type = when (kind) {
                "album" -> "library-albums"
                "playlist" -> "library-playlists"
                else -> throw Exception("Unknown collection kind: $kind")
            }
            val include = if (kind == "album") {
                "&include[library-albums]=catalog&extend[library-albums]=inFavorites"
            } else ""
            val response = makeApiRequest(
                "/v1/me/library/search?term=${encode(term)}&types=$type$include&${pageQuery(options)}"
            )
            return@AsyncFunction collectionResult(librarySearchPage(response, type))
        }.runOnQueue(apiScope)
        AsyncFunction("getRecentlyAdded") { options: Map<String, Int> ->
            // Apple's own recently added feed: albums, playlists, and loose
            // songs in one list, already grouped the way Music groups them.
            return@AsyncFunction collectionResult(
                makeApiRequest("/v1/me/library/recently-added?${pageQuery(options)}")
            )
        }.runOnQueue(apiScope)
        AsyncFunction("getRecommendations") {
            return@AsyncFunction recommendationSpotlights()
        }.runOnQueue(apiScope)
        AsyncFunction("getAlbumSongs") { albumId: String, options: Map<String, Int> ->
            // Library album ids carry a prefix; a bare one came from the
            // catalog, which is what a song's albumID is, and lives elsewhere.
            val path = if (albumId.contains(".")) {
                "/v1/me/library/albums/${encode(albumId)}/tracks?${pageQuery(options)}&include=albums"
            } else {
                "/v1/catalog/${currentStorefrontId()}/albums/${encode(albumId)}/tracks?${pageQuery(options)}&include=albums"
            }
            return@AsyncFunction collectionResult(makeApiRequest(path))
        }.runOnQueue(apiScope)

        AsyncFunction("insertSongsNextInQueue") {
            ids: List<String>, _types: List<String>, promise: Promise ->
            val songIds = ids.toTypedArray()
            if (songIds.isEmpty()) {
                promise.resolve(null)
                return@AsyncFunction
            }
            val provider = CatalogPlaybackQueueItemProvider.Builder()
                .items(MediaItemType.SONG, *songIds)
                .build()

            Handler(Looper.getMainLooper()).post {
                withController(promise) { controller ->
                    controller.addQueueItems(
                        provider,
                        PlaybackQueueInsertionType.INSERTION_TYPE_AFTER_CURRENT_ITEM
                    )
                }
            }
        }

        AsyncFunction("moveQueueItem") { fromIndex: Int, toIndex: Int, promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                withController(promise) { controller ->
                    val items = controller.queueItems
                    if (fromIndex !in items.indices || toIndex !in items.indices ||
                        fromIndex == toIndex
                    ) {
                        return@withController
                    }

                    // The SDK moves relative to another entry rather than to an
                    // index, so which side of the target depends on direction.
                    val target = if (fromIndex < toIndex) {
                        PlaybackQueueMoveTargetType.MOVE_AFTER_TARGET
                    } else {
                        PlaybackQueueMoveTargetType.MOVE_BEFORE_TARGET
                    }
                    controller.moveQueueItemWithId(
                        items[fromIndex].playbackQueueId,
                        items[toIndex].playbackQueueId,
                        target
                    )
                }
            }
        }

        AsyncFunction("removeQueueItem") { index: Int, promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                withController(promise) { controller ->
                    val items = controller.queueItems
                    if (index in items.indices) {
                        controller.removeQueueItemWithId(items[index].playbackQueueId)
                    }
                }
            }
        }

        AsyncFunction("playQueueItem") { index: Int, promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                withController(promise) { controller ->
                    val items = controller.queueItems
                    if (index !in items.indices) return@withController

                    val current = controller.playbackQueueIndex
                    if (index == current) return@withController

                    // Skipping forward drops what was skipped over, which is
                    // what iOS does and what the JS queue mirror expects.
                    if (index > current && current >= 0) {
                        for (position in (current + 1) until index) {
                            controller.removeQueueItemWithId(
                                items[position].playbackQueueId
                            )
                        }
                    }
                    controller.skipToQueueItemWithId(items[index].playbackQueueId)
                }
            }
        }

        AsyncFunction("setShuffleMode") { mode: String, promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                withController(promise) { controller ->
                    if (!controller.canSetShuffleMode()) {
                        throw Exception("Apple Music cannot shuffle this queue.")
                    }
                    controller.setShuffleMode(
                        if (mode == "songs") PlaybackShuffleMode.SHUFFLE_MODE_SONGS
                        else PlaybackShuffleMode.SHUFFLE_MODE_OFF
                    )
                }
            }
        }

        AsyncFunction("setRepeatMode") { mode: String, promise: Promise ->
            Handler(Looper.getMainLooper()).post {
                withController(promise) { controller ->
                    if (!controller.canSetRepeatMode()) {
                        throw Exception("Apple Music cannot repeat this queue.")
                    }
                    controller.setRepeatMode(
                        when (mode) {
                            "one" -> PlaybackRepeatMode.REPEAT_MODE_ONE
                            "all" -> PlaybackRepeatMode.REPEAT_MODE_ALL
                            else -> PlaybackRepeatMode.REPEAT_MODE_OFF
                        }
                    )
                }
            }
        }

        AsyncFunction("addSongsToPlaylist") { playlistId: String, ids: List<String> ->
            val trackData = playlistTrackData(ids)
            if (trackData.isNotEmpty()) {
                makeApiRequest(
                    "/v1/me/library/playlists/${encode(playlistId)}/tracks",
                    "POST",
                    JSONObject(mapOf("data" to JSONArray(trackData))).toString()
                )
            }
            return@AsyncFunction null
        }.runOnQueue(apiScope)

        AsyncFunction("createPlaylist") { name: String, ids: List<String> ->
            val payload = JSONObject()
            payload.put("attributes", JSONObject(mapOf("name" to name)))
            val trackData = playlistTrackData(ids)
            if (trackData.isNotEmpty()) {
                payload.put(
                    "relationships",
                    JSONObject(
                        mapOf(
                            "tracks" to JSONObject(
                                mapOf("data" to JSONArray(trackData))
                            )
                        )
                    )
                )
            }

            val response = makeApiRequest(
                "/v1/me/library/playlists", "POST", payload.toString()
            )
            val playlist = objectList(response["data"]).firstOrNull()
                ?: throw Exception("Apple Music did not return the new playlist.")
            return@AsyncFunction formatMediaItem(playlist)
        }.runOnQueue(apiScope)

        AsyncFunction("getSongArtists") { songId: String ->
            val catalogId = resolveCatalogSongId(songId)
            val response = makeApiRequest(
                "/v1/catalog/${currentStorefrontId()}/songs/${encode(catalogId)}?include=artists"
            )
            val song = objectList(response["data"]).firstOrNull()
            val relationships = song?.get("relationships") as? Map<*, *>
            val artists = relationships?.get("artists") as? Map<*, *>
            return@AsyncFunction objectList(artists?.get("data")).mapNotNull {
                it["id"]?.toString()
            }
        }.runOnQueue(apiScope)

        AsyncFunction("getArtist") { artistId: String ->
            val response = makeApiRequest(
                "/v1/catalog/${currentStorefrontId()}/artists/${encode(artistId)}" +
                    "?views=top-songs,full-albums,similar-artists"
            )
            val artist = objectList(response["data"]).firstOrNull()
                ?: throw Exception("No Apple Music artist with ID $artistId.")
            val attributes = artist["attributes"] as? Map<*, *>
            val views = artist["views"] as? Map<*, *>

            val result = mutableMapOf<String, Any>(
                "id" to (artist["id"]?.toString() ?: artistId),
                "name" to (attributes?.get("name") ?: "Unknown Artist"),
                "topSongs" to viewResources(views?.get("top-songs")),
                "albums" to viewResources(views?.get("full-albums")),
                "similarArtists" to viewArtists(views?.get("similar-artists"))
            )
            attributes?.get("genreNames")?.let { result["genres"] = it }
            editorialNote(attributes)?.let { result["editorialNote"] = it }
            attributes?.get("url")?.toString()?.takeIf { it.isNotBlank() }?.let {
                result["shareUrl"] = it
            }
            val artwork = attributes?.get("artwork") as? Map<*, *>
            artwork?.get("url")?.toString()?.let {
                // The artist screen runs this full bleed behind its header, so
                // it is asked for at hero size rather than tile size. The small
                // one is what it shows until that arrives.
                result["artworkUrl"] = it.replace("{w}", "1200").replace("{h}", "1200")
                result["artworkUrlSmall"] = it.replace("{w}", "300").replace("{h}", "300")
            }
            artworkColorHex(artwork)?.let { result["artworkColor"] = it }
            return@AsyncFunction result
        }.runOnQueue(apiScope)
    }

    /**
     * Runs a queue command against the player, rejecting rather than silently
     * doing nothing when there is no player yet. Every one of these commands
     * has to be posted to the main looper, so they all look the same.
     */
    private fun withController(promise: Promise, body: (MediaPlayerController) -> Unit) {
        val controller = getOrCreatePlayerController()
        if (controller == null) {
            promise.reject("ERR_PLAYER_UNAVAILABLE", "Apple Music player is unavailable", null)
            return
        }
        try {
            body(controller)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("ERR_QUEUE_COMMAND", e.message, e)
        }
    }

    /**
     * Playlist writes address catalog songs, so a library-only id has to be
     * resolved first or Apple rejects the whole request.
     */
    private fun playlistTrackData(ids: List<String>): List<JSONObject> =
        ids.map { id ->
            JSONObject(mapOf("id" to resolveCatalogSongId(id), "type" to "songs"))
        }

    /** Apple's short blurb, tags stripped. `short` when present, otherwise `standard`. */
    private fun editorialNote(attributes: Map<*, *>?): String? {
        val notes = attributes?.get("editorialNotes") as? Map<*, *> ?: return null
        val raw = notes["short"]?.toString()?.takeIf { it.isNotBlank() }
            ?: notes["standard"]?.toString()?.takeIf { it.isNotBlank() }
            ?: return null
        val text = raw
            .replace(Regex("<[^>]+>"), " ")
            .replace("&amp;", "&")
            .replace("&nbsp;", " ")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&apos;", "'")
            .replace(Regex("\\s+"), " ")
            .trim()
        return text.takeIf { it.isNotEmpty() }
    }

    private fun viewResources(view: Any?): List<Map<String, Any>> {
        val data = (view as? Map<*, *>)?.get("data")
        return objectList(data).map { formatMediaItem(it) }
    }

    /** The artist counterpart to [viewResources], for a view like `similar-artists`. */
    private fun viewArtists(view: Any?): List<Map<String, Any>> {
        val data = (view as? Map<*, *>)?.get("data")
        return objectList(data).map { formatArtist(it) }
    }

    private fun resolveCatalogSongId(id: String): String {
        if (!id.startsWith("i.")) return id

        val encodedId = URLEncoder.encode(id, "UTF-8")
        val response = makeApiRequest("/v1/me/library/songs/$encodedId")
        val song = (response["data"] as? List<*>)?.firstOrNull() as? Map<*, *>
        val attributes = song?.get("attributes") as? Map<*, *>
        val playParams = attributes?.get("playParams") as? Map<*, *>
        return playParams?.get("catalogId")?.toString()
            ?: throw Exception("No catalog ID is available for library song $id.")
    }

    /**
     * The same resolution as [resolveCatalogSongId], generalized to any
     * ratable resource type. A purely personal album/playlist never published
     * to the catalog has no catalog ID, so this can legitimately fail for one.
     */
    private fun resolveCatalogId(id: String, resourceKind: String): String {
        if (!id.contains(".")) return id

        val encodedId = URLEncoder.encode(id, "UTF-8")
        val include = if (resourceKind == "albums") "?include=catalog" else ""
        val response = makeApiRequest("/v1/me/library/$resourceKind/$encodedId$include")
        val resource = (response["data"] as? List<*>)?.firstOrNull() as? Map<*, *>
        val attributes = resource?.get("attributes") as? Map<*, *>
        val playParams = attributes?.get("playParams") as? Map<*, *>
        val relationships = resource?.get("relationships") as? Map<*, *>
        val catalog = relationships?.get("catalog") as? Map<*, *>
        val catalogItem = (catalog?.get("data") as? List<*>)?.firstOrNull() as? Map<*, *>
        return (playParams?.get("catalogId") ?: catalogItem?.get("id"))?.toString()
            ?: throw Exception("No catalog ID is available for library $resourceKind $id.")
    }

    private fun getSongFavoriteStatus(id: String): Map<String, Any> {
        val catalogId = resolveCatalogSongId(id)
        val encodedId = URLEncoder.encode(catalogId, "UTF-8")
        val response = makeApiRequest("/v1/catalog/${currentStorefrontId()}/songs/$encodedId?extend=inFavorites")
        val song = (response["data"] as? List<*>)?.firstOrNull() as? Map<*, *>
        val attributes = song?.get("attributes") as? Map<*, *>
        return mapOf("isFavorite" to (attributes?.get("inFavorites") as? Boolean ?: false))
    }

    /**
     * Up to five songs and artists from `/v1/me/recommendations`. An album or
     * playlist becomes one random song from its first track page, or, one
     * time in three, that song's artist. Stations are skipped. It returns as
     * soon as it has five, so later rows cost no catalog reads. Track fetches
     * stop after a dozen so a long list does not stampede Apple.
     */
    private fun recommendationSpotlights(): List<Map<String, String>> {
        val response = makeApiRequest("/v1/me/recommendations")
        val out = mutableListOf<Map<String, String>>()
        val seen = mutableSetOf<String>()
        var fetches = 0
        for (group in objectList(response["data"])) {
            val relationships = group["relationships"] as? Map<*, *>
            val contents = relationships?.get("contents") as? Map<*, *>
            for (item in objectList(contents?.get("data"))) {
                if (out.size >= MAX_RECOMMENDATIONS) return out
                val id = item["id"]?.toString()?.takeIf { it.isNotBlank() } ?: continue
                when (val type = item["type"]?.toString()) {
                    "songs" -> appendRecommendation(
                        out, seen, "song", id,
                        resourceName(item) ?: catalogResourceName("songs", id),
                    )
                    "artists" -> appendRecommendation(
                        out, seen, "artist", id,
                        resourceName(item) ?: catalogResourceName("artists", id),
                    )
                    "albums", "playlists" -> {
                        if (fetches >= 12 || type == null) continue
                        fetches += 1
                        randomCatalogTrack(type, id)?.let { track ->
                            val artist = if (kotlin.random.Random.nextInt(3) == 0) {
                                catalogArtist(track.first)
                            } else {
                                null
                            }
                            if (artist != null) {
                                appendRecommendation(out, seen, "artist", artist.first, artist.second)
                            } else {
                                appendRecommendation(out, seen, "song", track.first, track.second)
                            }
                        }
                    }
                }
            }
        }
        return out
    }

    private fun appendRecommendation(
        out: MutableList<Map<String, String>>,
        seen: MutableSet<String>,
        type: String,
        id: String,
        name: String?,
    ) {
        if (seen.add("$type:$id")) {
            val row = mutableMapOf("type" to type, "id" to id)
            if (!name.isNullOrBlank()) row["name"] = name
            out.add(row)
        }
    }

    /** "Title by Artist" for a song, or the name alone. Null without attributes. */
    private fun resourceName(item: Map<String, Any>): String? {
        val attributes = item["attributes"] as? Map<*, *> ?: return null
        val name = attributes["name"]?.toString()?.takeIf { it.isNotBlank() } ?: return null
        val artist = attributes["artistName"]?.toString()?.takeIf { it.isNotBlank() }
        return if (artist != null) "$name by $artist" else name
    }

    /** One catalog read for a song or artist whose recommendation row had no name. */
    private fun catalogResourceName(kind: String, id: String): String? {
        val response = try {
            makeApiRequest(
                "/v1/catalog/${currentStorefrontId()}/$kind/${encode(id)}",
                allowNotFound = true,
            )
        } catch (_: Exception) {
            return null
        }
        val item = objectList(response["data"]).firstOrNull() ?: return null
        return resourceName(item)
    }

    /** One song from the first page of a catalog album or playlist. */
    private fun randomCatalogTrack(resource: String, id: String): Pair<String, String?>? {
        val response = try {
            makeApiRequest(
                "/v1/catalog/${currentStorefrontId()}/$resource/${encode(id)}/tracks?limit=25",
                allowNotFound = true,
            )
        } catch (_: Exception) {
            return null
        }
        if (response.isEmpty()) return null
        val songs = objectList(response["data"]).filter { track ->
            val type = track["type"]?.toString()
            type == null || type == "songs"
        }
        if (songs.isEmpty()) return null
        val track = songs[kotlin.random.Random.nextInt(songs.size)]
        val songId = track["id"]?.toString()?.takeIf { it.isNotBlank() } ?: return null
        return songId to resourceName(track)
    }

    /** The first artist on a catalog song. Null when Apple does not name one. */
    private fun catalogArtist(songId: String): Pair<String, String?>? {
        val response = try {
            makeApiRequest(
                "/v1/catalog/${currentStorefrontId()}/songs/${encode(songId)}?include=artists",
                allowNotFound = true,
            )
        } catch (_: Exception) {
            return null
        }
        val song = objectList(response["data"]).firstOrNull() ?: return null
        val included = objectList(response["included"])
        return artistOf(song, included)
    }

    /** The song's first artist. The name is inlined, or found in `included`. */
    private fun artistOf(
        song: Map<String, Any>,
        included: List<Map<String, Any>>,
    ): Pair<String, String?>? {
        val relationships = song["relationships"] as? Map<*, *>
        val artists = relationships?.get("artists") as? Map<*, *>
        val data = (artists?.get("data") as? List<*>)?.firstOrNull() as? Map<*, *> ?: return null
        val id = data["id"]?.toString()?.takeIf { it.isNotBlank() } ?: return null
        val inlined = (data["attributes"] as? Map<*, *>)?.get("name")?.toString()
            ?.takeIf { it.isNotBlank() }
        if (inlined != null) return id to inlined
        val match = included.firstOrNull {
            it["id"]?.toString() == id && it["type"]?.toString() == "artists"
        }
        return id to match?.let { resourceName(it) }
    }

    /** The user's storefront, or with no user token, the device's region. */
    private fun currentStorefrontId(): String {
        storefrontId?.let { return it }
        if (userToken.isNullOrBlank()) {
            val region = regionStorefrontId()
            storefrontId = region
            return region
        }
        val response = makeApiRequest("/v1/me/storefront")
        val storefront = (response["data"] as? List<*>)
            ?.firstOrNull()
            .let { it as? Map<*, *> }
            ?.get("id")
            ?.toString()
            ?.takeIf { it.isNotBlank() }
            ?: throw Exception("Apple Music did not return a storefront for the current user.")
        storefrontId = storefront
        return storefront
    }

    /**
     * The device region's storefront if Apple has one, else the US store. A
     * region that is not two letters (like "419") or that Apple answers 404
     * for falls back; any other failure throws, so it is not cached.
     */
    private fun regionStorefrontId(): String {
        val region = java.util.Locale.getDefault().country.lowercase()
        if (region.length != 2 || !region.all { it in 'a'..'z' }) return FALLBACK_STOREFRONT
        val response = makeApiRequest("/v1/storefronts/$region", allowNotFound = true)
        return if (response.isEmpty()) FALLBACK_STOREFRONT else region
    }

    private fun pageQuery(options: Map<String, Int>): String {
        val limit = (options["limit"] ?: 50).coerceIn(1, 100)
        val offset = (options["offset"] ?: 0).coerceAtLeast(0)
        return "limit=$limit&offset=$offset"
    }

    private fun collectionResult(response: Map<String, Any>): Map<String, Any> {
        val data = objectList(response["data"])
        val result = mutableMapOf<String, Any>(
            "items" to data.map { formatMediaItem(it) },
            "hasNextPage" to !response["next"]?.toString().isNullOrBlank()
        )
        nextOffset(response["next"]?.toString())?.let { result["nextOffset"] = it }
        return result
    }

    /**
     * Unwraps one type's page out of a `/v1/me/library/search` payload, which
     * nests one level deeper than a plain library read.
     */
    private fun librarySearchPage(
        response: Map<String, Any>,
        type: String
    ): Map<String, Any> {
        val results = response["results"] as? Map<*, *>
        return (results?.get(type) as? Map<*, *>)
            ?.entries
            ?.mapNotNull { (key, value) ->
                val stringKey = key as? String ?: return@mapNotNull null
                value?.let { stringKey to it }
            }
            ?.toMap()
            ?: emptyMap()
    }

    /** The artist counterpart to [collectionResult]. Same paging, different rows. */
    private fun artistCollectionResult(response: Map<String, Any>): Map<String, Any> {
        val data = objectList(response["data"])
        val result = mutableMapOf<String, Any>(
            "items" to data.map { formatArtist(it) },
            "hasNextPage" to !response["next"]?.toString().isNullOrBlank()
        )
        nextOffset(response["next"]?.toString())?.let { result["nextOffset"] = it }
        return result
    }

    /**
     * One artist from the API, catalog or library. A library artist carries its
     * catalog equivalent under the `catalog` relationship when Apple knows of
     * one; `id` prefers that catalog ID so the artist screen can open directly.
     */
    private fun formatArtist(item: Map<String, Any>): Map<String, Any> {
        val attributes = item["attributes"] as? Map<*, *> ?: emptyMap<String, Any>()
        val type = (item["type"]?.toString() ?: "artists").lowercase()
        val source = if (type.startsWith("library-")) "library" else "catalog"
        val rawId = item["id"]?.toString() ?: ""

        val relationships = item["relationships"] as? Map<*, *>
        val catalogData = (relationships?.get("catalog") as? Map<*, *>)?.get("data") as? List<*>
        val catalogItem = catalogData?.firstOrNull() as? Map<*, *>
        val catalogId = if (source == "library") catalogItem?.get("id")?.toString() else rawId

        val result = mutableMapOf<String, Any>(
            "id" to (catalogId ?: rawId),
            "name" to (attributes["name"]?.toString() ?: "Unknown Artist"),
            "source" to source
        )
        catalogId?.let { result["catalogId"] = it }
        if (source == "library") result["libraryId"] = rawId

        // Library artists have no artwork of their own; the catalog artist the
        // relationship points at usually does.
        val artworkSource = (catalogItem?.get("attributes") as? Map<*, *>) ?: attributes
        val artwork = artworkSource["artwork"] as? Map<*, *>
        artwork?.get("url")?.toString()?.let {
            result["artworkUrl"] = it.replace("{w}", "200").replace("{h}", "200")
        }
        artworkColorHex(artwork)?.let { result["artworkColor"] = it }
        return result
    }

    /**
     * Apple's own representative color for an artwork, as `#rrggbb`. It ships
     * as a bare hex string under `bgColor`, and library artwork usually has
     * none, in which case the client computes an average itself.
     */
    private fun artworkColorHex(artwork: Map<*, *>?): String? {
        val raw = artwork?.get("bgColor")?.toString() ?: return null
        val trimmed = raw.removePrefix("#")
        if (trimmed.length != 6 && trimmed.length != 8) return null
        return "#" + trimmed.substring(0, 6)
    }

    private fun nextOffset(next: String?): Int? {
        if (next == null) return null
        return next.substringAfter('?', "")
            .split("&")
            .firstOrNull { it.startsWith("offset=") }
            ?.substringAfter("offset=")
            ?.toIntOrNull()
    }

    private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8")

    private fun objectList(value: Any?): List<Map<String, Any>> =
        (value as? List<*>)?.mapNotNull { rawValue ->
            val rawMap = rawValue as? Map<*, *> ?: return@mapNotNull null
            rawMap.entries.mapNotNull { (key, entryValue) ->
                val stringKey = key as? String ?: return@mapNotNull null
                entryValue?.let { stringKey to it }
            }.toMap()
        } ?: emptyList()

    private fun makeApiRequest(
        path: String,
        method: String = "GET",
        body: String? = null,
        allowNotFound: Boolean = false
    ): Map<String, Any> {
        val devToken = developerToken?.takeIf { it.isNotBlank() }
            ?: throw MusicKitException("ERR_MISSING_TOKEN", "Missing Apple Music developer token.")
        // the catalog answers to the developer token alone, which is what lets
        // someone without Apple Music search and hear previews. everything
        // under /v1/me is theirs and needs the user token
        val musicUserToken = userToken?.takeIf { it.isNotBlank() }
        if (musicUserToken == null && !isDeveloperTokenPath(path)) {
            throw MusicKitException("ERR_MISSING_USER_TOKEN", "Missing Apple Music user token.")
        }
        val requestBody = body?.toRequestBody(jsonMediaType)
        val request = Request.Builder()
            .url("https://api.music.apple.com$path")
            .header("Authorization", "Bearer $devToken")
            .apply {
                if (musicUserToken != null) header("Music-User-Token", musicUserToken)
            }
            .method(
                method,
                when (method) {
                    "GET", "HEAD" -> null
                    else -> requestBody
                }
            )
            .build()

        // Closing the response returns the connection to httpClient's pool.
        return httpClient.newCall(request).execute().use { response ->
            val responseText = response.body?.string().orEmpty()
            if (response.isSuccessful) {
                if (responseText.isBlank()) return@use emptyMap()
                return@use jsonObjectToMap(JSONObject(responseText))
            }
            // Apple answers 404 for a collection it holds no members for.
            // For a caller that opted in, that is an empty collection
            // rather than a failed read.
            if (allowNotFound && response.code == 404) return@use emptyMap()
            val errorMsg = responseText.ifBlank { "Unknown Error" }
            Log.e(TAG, "API Error: ${response.code} - $errorMsg")
            // 401 is a bad developer token, which only a new build fixes.
            // 403 is a bad music-user token, which JS reads as "reconnect".
            // same codes as iOS
            if (response.code == 401) {
                throw MusicKitException(
                    "ERR_APPLE_MUSIC_DEVELOPER_TOKEN",
                    "Apple Music rejected the developer token (401): $errorMsg"
                )
            }
            if (response.code == 403) {
                throw MusicKitException(
                    "ERR_APPLE_MUSIC_AUTH",
                    "Apple Music rejected the credentials (403): $errorMsg"
                )
            }
            throw MusicKitException(
                "ERR_APPLE_MUSIC_API",
                "Apple Music API error (${response.code}): $errorMsg"
            )
        }
    }

    private fun formatMediaItem(item: Map<String, Any>): Map<String, Any> {
        val attributes = item["attributes"] as? Map<*, *>
        val playParams = attributes?.get("playParams") as? Map<*, *>
        val type = item["type"]?.toString()?.lowercase() ?: "songs"
        val source = if (type.startsWith("library-")) "library" else "catalog"
        val resourceKind = when {
            type.contains("playlist") -> "playlist"
            type.contains("album") -> "album"
            else -> "song"
        }
        val relationships = item["relationships"] as? Map<*, *>
        val catalog = relationships?.get("catalog") as? Map<*, *>
        val catalogItem = (catalog?.get("data") as? List<*>)?.firstOrNull() as? Map<*, *>
        val catalogAttributes = catalogItem?.get("attributes") as? Map<*, *>
        val relatedAlbumId = if (resourceKind == "album") catalogItem?.get("id") else null
        val catalogId = (playParams?.get("catalogId") ?: playParams?.get("globalId") ?: relatedAlbumId)?.toString()
        val resourceId = item["id"]?.toString() ?: ""
        val playableId = catalogId ?: (item["id"]?.toString() ?: "")
        val playbackType = when (resourceKind) {
            "album" -> "album"
            "playlist" -> "playlist"
            else -> if (source == "library" && catalogId == null) "librarySong" else "song"
        }

        val result = mutableMapOf<String, Any>(
            "id" to playableId,
            "resourceKind" to resourceKind,
            "source" to source,
            "playbackType" to playbackType,
            "title" to (attributes?.get("name") ?: "Unknown Title"),
            "artistName" to (attributes?.get("artistName") ?: attributes?.get("curatorName") ?: "Unknown Artist")
        )
        if (source == "library") result["libraryId"] = resourceId
        if (catalogId != null) result["catalogId"] = catalogId
        else if (source == "catalog") result["catalogId"] = resourceId
        ((attributes?.get("inFavorites") ?: catalogAttributes?.get("inFavorites")) as? Boolean)?.let {
            result["isFavorite"] = it
        }

        val artworkObj = attributes?.get("artwork") as? Map<*, *>
        val artworkUrlTemplate = artworkObj?.get("url")?.toString()
        result["artworkUrl"] = artworkUrlTemplate
            ?.replace("{w}", "200")
            ?.replace("{h}", "200")
            ?: ""
        result["artworkUrlLarge"] = artworkUrlTemplate
            ?.replace("{w}", "1200")
            ?.replace("{h}", "1200")
            ?: ""
        artworkColorHex(artworkObj)?.let { result["artworkColor"] = it }

        attributes?.get("albumName")?.let { result["albumName"] = it }
        if (attributes?.get("contentRating")?.toString() == "explicit") {
            result["isExplicit"] = true
        }
        attributes?.get("genreNames")?.let { result["genres"] = it }
        attributes?.get("url")?.toString()?.takeIf { it.isNotBlank() }?.let {
            result["shareUrl"] = it
        }

        val durationMs = (attributes?.get("durationInMillis") as? Number)?.toDouble()
        if (durationMs != null) {
            result["songDuration"] = durationMs / 1000.0
        }
        val previews = attributes?.get("previews") as? List<*>
        val previewUrl = (previews?.firstOrNull() as? Map<*, *>)?.get("url")?.toString()
        if (!previewUrl.isNullOrBlank()) {
            result["previewUrl"] = previewUrl
        }

        val releaseDateStr = (attributes?.get("releaseDate") ?: catalogAttributes?.get("releaseDate"))?.toString()
        if (releaseDateStr != null) {
            try {
                val format = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
                format.timeZone = java.util.TimeZone.getTimeZone("UTC")
                val date = format.parse(releaseDateStr)
                if (date != null) {
                    result["releaseDate"] = date.time
                }
            } catch (e: Exception) {
                Log.w("AppleMusicKit", "Failed to parse releaseDate: $releaseDateStr")
            }
        }

        val albumsData = (relationships?.get("albums") as? Map<*, *>)?.get("data") as? List<*>
        val firstAlbum = albumsData?.firstOrNull() as? Map<*, *>
        val albumId = firstAlbum?.get("id")?.toString()
        if (albumId != null) {
            result["albumID"] = albumId
        }

        val artistsData = (relationships?.get("artists") as? Map<*, *>)?.get("data") as? List<*>
        val firstArtist = artistsData?.firstOrNull() as? Map<*, *>
        firstArtist?.get("id")?.toString()?.let { result["artistId"] = it }

        return result
    }

    private fun jsonObjectToMap(jsonObj: JSONObject): Map<String, Any> {
        val map = mutableMapOf<String, Any>()
        val keys = jsonObj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val value = jsonObj.get(key)
            map[key] = when (value) {
                is JSONObject -> jsonObjectToMap(value)
                is JSONArray -> jsonArrayToList(value)
                else -> value
            }
        }
        return map
    }

    private fun jsonArrayToList(jsonArray: JSONArray): List<Any> {
        val list = mutableListOf<Any>()
        for (i in 0 until jsonArray.length()) {
            val value = jsonArray.get(i)
            list.add(
                when (value) {
                    is JSONObject -> jsonObjectToMap(value)
                    is JSONArray -> jsonArrayToList(value)
                    else -> value
                }
            )
        }
        return list
    }

    companion object {
        private const val APPLE_MUSIC_REQUEST_CODE = 0xA550

        /** Apple's SDK only opens sign in on Apple Music 680 or newer. */
        private fun hasUsableAppleMusic(context: Context): Boolean = try {
            val info = context.packageManager.getPackageInfo("com.apple.android.music", 0)
            val version = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
            version >= 680
        } catch (e: PackageManager.NameNotFoundException) {
            false
        }

        /** Sent when the player's state, buffering, or current item changes. */
        private const val PLAYBACK_STATE_EVENT = "onPlaybackStateChange"

        /** The store used when the device region has none. */
        private const val FALLBACK_STOREFRONT = "us"

        /** The most spotlights one recommendations read returns, same as iOS. */
        private const val MAX_RECOMMENDATIONS = 5

        /** Paths that need only the developer token, same rule as iOS. */
        private fun isDeveloperTokenPath(path: String) =
            path.startsWith("/v1/catalog/") || path.startsWith("/v1/storefronts/")
    }
}

/** An error JS can branch on: `code` is one of the `ERR_` names iOS throws too. */
private class MusicKitException(code: String, message: String) : CodedException(code, message, null)
