//! Keeps `metadata_song_tags_applied` filled, so queries can filter on a song's Apple Music
//! metadata, and crawls whole albums in the background so the rest of an album a user
//! touched is queryable too.
//!
//! The stored rows are what metadata queries filter on and what a song's Metadata Tags show
//! (`GET /songs/metadata-tags`), so the two always agree. A sorted or grouped list draws its
//! rows from them too, artwork included ([`song_rows_for_list`]), so it shows a thousand
//! songs without asking Apple for each. They are not authoritative: every other screen
//! keeps asking Apple Music for titles, and a stale row only makes a query miss a song, a
//! pill lag behind Apple, or a sorted row show an old title.
//!
//! How much gets stored depends on what the user did with a song:
//!
//! - shown in any list, or read by the tag editor: that song
//!   ([`spawn_store_song_metadata`], from the default tag routes)
//! - added to someone's library: that song, as soon as the library syncs (`PATCH /songs`)
//! - in a sorted or grouped list: that song, waited for when there are only a few
//!   ([`store_metadata_before_sorting`])
//! - opened in the player: that song, and its album is queued ([`record_song_opened`])
//! - in someone's library: that song, and its album is queued (the crawl's library walk)
//!
//! Albums are the unit of crawling. An album is crawled once and marked `done`. It is only
//! crawled again when one of its songs is opened and turns out to have no row, which means
//! the album changed since.
//!
//! The album queue lives in the database, so it survives the server going down. The crawl
//! job, behind [`METADATA_CRAWL_ENABLED`], wakes as soon as an album is queued, and on
//! startup or after any failed pass hands back albums a dead pass left `in_flight` before it
//! claims more.

use std::collections::HashMap;
use std::env;
use std::sync::Arc;
use std::time::Duration;

use sea_orm::DatabaseConnection;
use tokio::sync::Notify;
use tokio::time::{MissedTickBehavior, interval};

use crate::db::entity::metadata_song_tags_applied;
use crate::db::metadata_tags::{
    SongRow, claim_pending_albums, finish_albums, get_library_songs_without_metadata,
    get_song_metadata, get_song_rows, get_songs_without_artwork, get_songs_without_metadata,
    get_stored_album_id, mark_without_artwork, queue_albums, release_albums, requeue_done_albums,
    reset_in_flight_albums, store_song_metadata,
};
use crate::err::CadenzaError;
use crate::services::song_metadata::{
    MAX_ALBUM_IDS_PER_REQUEST, SongMetadata, SongMetadataService,
};

/// Prefix on every line the crawl and the background stores log, so their output greps out
/// of the rest of the server's.
const LOG_TAG: &str = "[metadata-tags]";

/// Song ids per Apple catalog songs request, Apple's own cap.
const SONG_IDS_PER_REQUEST: usize = 300;

/// The most songs with no row a sorted list waits on Apple for: one request.
const MAX_SONGS_TO_WAIT_FOR: usize = SONG_IDS_PER_REQUEST;

/// Albums one pass crawls when `METADATA_CRAWL_ALBUM_BATCH_SIZE` is unset.
const DEFAULT_ALBUM_BATCH_SIZE: usize = 20;

/// Library songs one pass stores when `METADATA_CRAWL_LIBRARY_BATCH_SIZE` is unset. One
/// Apple request's worth.
const DEFAULT_LIBRARY_BATCH_SIZE: usize = 300;

/// The most library songs one pass may take.
const MAX_LIBRARY_BATCH_SIZE: usize = 1_500;

/// The feature flag for the crawl, its library walk and album crawl both. Set to false to
/// stop the job from starting at all; listed and opened songs are still stored without it,
/// but their albums stay queued until it is back on.
pub const METADATA_CRAWL_ENABLED: bool = true;

/// Seconds between passes when `METADATA_CRAWL_INTERVAL_SECS` is unset. Queued albums do
/// not wait for this; it is the fallback that retries failures and runs the library walk.
const DEFAULT_CRAWL_INTERVAL_SECS: u64 = 60;

/// Pause between back to back passes while there is still work queued, so draining a long
/// queue stays a trickle of Apple requests rather than a burst.
const DRAIN_PAUSE: Duration = Duration::from_secs(1);

/// Pause after a failed pass before the next one, so a database or Apple outage is retried
/// once a few seconds rather than in a tight loop.
const FAILURE_PAUSE: Duration = Duration::from_secs(10);

/// How long the crawl stands down after Apple says it is rate limited, in place of its usual
/// interval.
const RATE_LIMIT_BACKOFF: Duration = Duration::from_secs(300);

/// Tries an album gets before it is marked `failed` and left alone.
const MAX_ALBUM_ATTEMPTS: i32 = 5;

/// Stores a row for each of `song_ids` that has none yet, and returns the songs Apple knew.
///
/// Ids that already have a row cost one indexed read and nothing else. The rest are read
/// from Apple, 300 to a request. An id Apple does not know gets a `found` false row, so it
/// is never asked about again.
pub async fn ensure_song_metadata_stored(
    db: &DatabaseConnection,
    song_meta_service: &SongMetadataService,
    song_ids: &[String],
) -> Result<Vec<SongMetadata>, CadenzaError> {
    let missing = get_songs_without_metadata(db, song_ids).await?;

    let mut stored = Vec::new();
    for chunk in missing.chunks(SONG_IDS_PER_REQUEST) {
        let fetched = song_meta_service.get_songs_metadata(chunk).await?;
        stored.extend(store_fetched_song_metadata(db, chunk, fetched).await?);
    }

    Ok(stored)
}

/// Stores what one Apple lookup of `requested` returned: a row for every song in `fetched`,
/// and a `found` false row for every requested id it left out. Returns the found songs.
///
/// This is how a caller that already asked Apple, like default tag generation, stores what
/// it got without asking again.
pub async fn store_fetched_song_metadata(
    db: &DatabaseConnection,
    requested: &[String],
    mut fetched: HashMap<String, SongMetadata>,
) -> Result<Vec<SongMetadata>, CadenzaError> {
    let mut found = Vec::new();
    let mut not_found = Vec::new();
    for song_id in requested {
        match fetched.remove(song_id) {
            Some(song) => found.push(song),
            None => not_found.push(song_id.clone()),
        }
    }

    store_song_metadata(db, &found, &not_found).await?;
    Ok(found)
}

/// What a sorted or grouped song list does before it sorts: stores the songs in `song_ids`
/// that have no row yet, so the sort reads a row for each rather than putting them last.
///
/// It only waits when that is one Apple request's worth of songs, which is quick. Any more,
/// like a large library sorted for the first time, are stored on their own task and the
/// list sorts now: those songs come back in the response's `missing_metadata`, read as
/// having no metadata, and sort properly from the next read on. Most of a library is stored
/// long before this, when it syncs (`PATCH /songs`) and by the crawl's library walk.
///
/// A failure (Apple down, or rate limiting us) is logged and dropped, and the next sorted
/// read tries those songs again.
pub async fn store_metadata_before_sorting(
    db: &DatabaseConnection,
    song_meta_service: &SongMetadataService,
    song_ids: &[String],
) {
    let missing = match get_songs_without_metadata(db, song_ids).await {
        Ok(missing) => missing,
        Err(err) => {
            eprintln!("{LOG_TAG} could not read which sorted songs have metadata: {err}");
            return;
        }
    };
    if missing.is_empty() {
        return;
    }
    if missing.len() > MAX_SONGS_TO_WAIT_FOR {
        spawn_store_song_metadata(db.clone(), song_meta_service.clone(), missing);
        return;
    }
    if let Err(err) = ensure_song_metadata_stored(db, song_meta_service, &missing).await {
        eprintln!("{LOG_TAG} could not store metadata for a sorted list: {err}");
    }
}

/// The rows a sorted or grouped list draws its songs from, keyed by song id, so the phone
/// shows them without asking Apple for each. A song with no stored title is left out, and
/// the phone looks it up itself.
///
/// Catalog rows stored before artwork was kept get theirs on their own task, so the next
/// read has it. The phone fills those rows' artwork from Apple meanwhile.
pub async fn song_rows_for_list(
    db: &DatabaseConnection,
    song_meta_service: &SongMetadataService,
    song_ids: &[String],
) -> Result<HashMap<String, SongRow>, CadenzaError> {
    let rows = get_song_rows(db, song_ids).await?;
    let without_artwork: Vec<String> = song_ids
        .iter()
        .filter(|song_id| {
            rows.get(*song_id)
                .is_some_and(|row| row.artwork_url.is_none())
        })
        .cloned()
        .collect();
    spawn_store_missing_artwork(db.clone(), song_meta_service.clone(), without_artwork);
    Ok(rows)
}

/// Asks Apple again for catalog songs stored before artwork was kept, on its own task, and
/// stores their artwork with the rest of what Apple says. A song Apple sends back without
/// artwork, or no longer sends back, is marked as having none, so it is not asked about
/// again. A failure is logged and dropped; the next list those songs are in tries again.
fn spawn_store_missing_artwork(
    db: DatabaseConnection,
    song_meta_service: SongMetadataService,
    song_ids: Vec<String>,
) {
    if song_ids.is_empty() {
        return;
    }

    song_meta_service.background_tasks().spawn(async move {
        if let Err(err) = store_missing_artwork(&db, &song_meta_service, &song_ids).await {
            eprintln!("{LOG_TAG} could not store artwork for listed songs: {err}");
        }
    });
}

async fn store_missing_artwork(
    db: &DatabaseConnection,
    song_meta_service: &SongMetadataService,
    song_ids: &[String],
) -> Result<(), CadenzaError> {
    let missing = get_songs_without_artwork(db, song_ids).await?;
    for chunk in missing.chunks(SONG_IDS_PER_REQUEST) {
        let mut fetched = song_meta_service.get_songs_metadata(chunk).await?;
        let found: Vec<SongMetadata> = chunk
            .iter()
            .filter_map(|song_id| fetched.remove(song_id))
            .collect();
        // only what Apple still knows is written: a song it dropped keeps its row
        store_song_metadata(db, &found, &[]).await?;
        let none: Vec<String> = chunk
            .iter()
            .filter(|song_id| {
                !found
                    .iter()
                    .any(|song| &song.id == *song_id && song.artwork_url.is_some())
            })
            .cloned()
            .collect();
        mark_without_artwork(db, &none).await?;
    }
    Ok(())
}

/// Runs [`ensure_song_metadata_stored`] on its own task, so a list read does not wait on
/// Apple for a side effect. A failure is logged and dropped: the songs stay without a row
/// and the next read of them tries again.
pub fn spawn_store_song_metadata(
    db: DatabaseConnection,
    song_meta_service: SongMetadataService,
    song_ids: Vec<String>,
) {
    if song_ids.is_empty() {
        return;
    }

    song_meta_service.background_tasks().spawn(async move {
        if let Err(err) = ensure_song_metadata_stored(&db, &song_meta_service, &song_ids).await {
            eprintln!("{LOG_TAG} could not store metadata for listed songs: {err}");
        }
    });
}

/// A song's stored metadata row, for showing its metadata tags. A song with no row yet is
/// stored first, so the first look at a song is not empty. `None` when it still has none,
/// which is only when storing it failed; that failure is logged rather than returned, since
/// the caller can show the song without metadata.
pub async fn get_song_metadata_for_display(
    db: &DatabaseConnection,
    song_meta_service: &SongMetadataService,
    song_id: &str,
) -> Result<Option<metadata_song_tags_applied::Model>, CadenzaError> {
    let song_ids = [song_id.to_owned()];
    if let Err(err) = ensure_song_metadata_stored(db, song_meta_service, &song_ids).await {
        eprintln!("{LOG_TAG} could not store metadata for a song being shown: {err}");
    }
    get_song_metadata(db, song_id).await
}

/// What opening a song in the player does: stores the song if it has no row, queues its
/// album, and wakes the crawl so the rest of the album is stored right away.
///
/// When the song already had a row, its album is queued only if it never was, so opening a
/// song on a crawled album costs two indexed reads. When it had no row but its album was
/// already crawled, the album changed since, and it goes back in the queue.
pub async fn record_song_opened(
    db: &DatabaseConnection,
    song_meta_service: &SongMetadataService,
    crawler: &MetadataCrawler,
    song_id: &str,
) -> Result<(), CadenzaError> {
    let song_ids = [song_id.to_owned()];
    let newly_stored = ensure_song_metadata_stored(db, song_meta_service, &song_ids).await?;

    let album_ids: Vec<String> = match newly_stored.first() {
        Some(song) => song.album_id.iter().cloned().collect(),
        None => get_stored_album_id(db, song_id)
            .await?
            .into_iter()
            .collect(),
    };
    if album_ids.is_empty() {
        return Ok(());
    }

    queue_albums(db, &album_ids).await?;
    if !newly_stored.is_empty() {
        requeue_done_albums(db, &album_ids).await?;
    }
    crawler.wake();

    Ok(())
}

/// A handle on the crawl job, kept in `AppState`, that a request can wake as soon as it
/// queues an album rather than leave the album for the next interval.
///
/// Waking a crawl that is busy is not lost: the crawl runs one more pass when it finishes.
#[derive(Clone, Default)]
pub struct MetadataCrawler {
    wake: Arc<Notify>,
}

impl MetadataCrawler {
    pub fn new() -> Self {
        Self::default()
    }

    /// Asks the crawl for a pass now.
    pub fn wake(&self) {
        self.wake.notify_one();
    }
}
/// What the crawl was told to do, read at startup.
pub struct MetadataCrawlConfig {
    pub album_batch_size: usize,
    pub library_batch_size: usize,
    pub interval: Duration,
}

impl MetadataCrawlConfig {
    /// The crawl's settings, or `None` when [`METADATA_CRAWL_ENABLED`] switches it off.
    ///
    /// The sizes and interval come from the environment and fall back to their defaults
    /// when absent or unparseable, so a typo slows the crawl down rather than failing
    /// startup.
    pub fn from_env() -> Option<Self> {
        if !METADATA_CRAWL_ENABLED {
            return None;
        }

        let album_batch_size = env::var("METADATA_CRAWL_ALBUM_BATCH_SIZE").ok();
        let library_batch_size = env::var("METADATA_CRAWL_LIBRARY_BATCH_SIZE").ok();
        let interval_secs = env::var("METADATA_CRAWL_INTERVAL_SECS").ok();

        Some(Self::from_values(
            album_batch_size.as_deref(),
            library_batch_size.as_deref(),
            interval_secs.as_deref(),
        ))
    }

    /// [`MetadataCrawlConfig::from_env`] with the values already read, so the clamping can
    /// be tested without writing to the process environment.
    fn from_values(
        album_batch_size: Option<&str>,
        library_batch_size: Option<&str>,
        interval_secs: Option<&str>,
    ) -> Self {
        let album_batch_size = album_batch_size
            .and_then(|value| value.trim().parse::<usize>().ok())
            .unwrap_or(DEFAULT_ALBUM_BATCH_SIZE)
            .clamp(1, MAX_ALBUM_IDS_PER_REQUEST);

        // zero is allowed and turns the library walk off, leaving only the album queue
        let library_batch_size = library_batch_size
            .and_then(|value| value.trim().parse::<usize>().ok())
            .unwrap_or(DEFAULT_LIBRARY_BATCH_SIZE)
            .min(MAX_LIBRARY_BATCH_SIZE);

        let interval_secs = interval_secs
            .and_then(|value| value.trim().parse::<u64>().ok())
            .filter(|secs| *secs > 0)
            .unwrap_or(DEFAULT_CRAWL_INTERVAL_SECS);

        MetadataCrawlConfig {
            album_batch_size,
            library_batch_size,
            interval: Duration::from_secs(interval_secs),
        }
    }
}

/// What one pass of the crawl covered.
#[derive(Debug, Default, PartialEq)]
pub struct CrawlPass {
    /// Library songs that got a row.
    pub library_songs: usize,
    /// Albums crawled and marked `done`.
    pub albums: usize,
    /// Songs stored off those albums.
    pub album_songs: usize,
}

impl CrawlPass {
    /// Whether the pass found anything to do, in which case there may be more queued and the
    /// crawl goes again straight away.
    fn did_work(&self) -> bool {
        self.library_songs > 0 || self.albums > 0
    }
}

/// One pass of the crawl. With `walk_library`, first stores library songs that have no row
/// and queues their albums, newest additions first. Then crawls the oldest queued albums and
/// stores every song on them.
///
/// The two steps fail apart. A library walk that fails is logged and the albums are crawled
/// anyway, so a batch of library songs Apple keeps refusing cannot hold up the albums of
/// songs people opened. Only a rate limit skips the albums, since they would hit it too.
pub async fn crawl_metadata(
    db: &DatabaseConnection,
    song_meta_service: &SongMetadataService,
    config: &MetadataCrawlConfig,
    walk_library: bool,
) -> Result<CrawlPass, CadenzaError> {
    let mut pass = CrawlPass::default();

    if walk_library && config.library_batch_size > 0 {
        match walk_library_once(db, song_meta_service, config.library_batch_size).await {
            Ok(library_songs) => pass.library_songs = library_songs,
            Err(err @ CadenzaError::SongMetadataRateLimited) => return Err(err),
            Err(err) => eprintln!("{LOG_TAG} library walk failed, crawling albums anyway: {err}"),
        }
    }

    let claimed = claim_pending_albums(db, config.album_batch_size as u64).await?;
    if claimed.is_empty() {
        return Ok(pass);
    }

    match crawl_albums(db, song_meta_service, &claimed).await {
        Ok(album_songs) => {
            finish_albums(db, &claimed).await?;
            pass.albums = claimed.len();
            pass.album_songs = album_songs;
            Ok(pass)
        }
        Err(err) => {
            // a rate limit is no fault of these albums, so it does not count against them.
            // if handing them back fails too, the crawl hands back everything in flight
            // before its next pass
            let count_attempt = !matches!(err, CadenzaError::SongMetadataRateLimited);
            if let Err(release_err) =
                release_albums(db, &claimed, count_attempt, MAX_ALBUM_ATTEMPTS).await
            {
                eprintln!("{LOG_TAG} could not release claimed albums: {release_err}");
            }
            Err(err)
        }
    }
}

/// Stores up to `batch_size` library songs that have no row, newest additions first, and
/// queues their albums. Returns how many songs it covered.
async fn walk_library_once(
    db: &DatabaseConnection,
    song_meta_service: &SongMetadataService,
    batch_size: usize,
) -> Result<usize, CadenzaError> {
    let library_song_ids = get_library_songs_without_metadata(db, batch_size as u64).await?;
    let stored = ensure_song_metadata_stored(db, song_meta_service, &library_song_ids).await?;
    let album_ids: Vec<String> = stored
        .iter()
        .filter_map(|song| song.album_id.clone())
        .collect();
    queue_albums(db, &album_ids).await?;
    Ok(library_song_ids.len())
}

/// Reads every song on the claimed albums and stores them all. An album Apple no longer
/// returns has nothing to store and still counts as crawled. Returns how many songs were
/// stored.
async fn crawl_albums(
    db: &DatabaseConnection,
    song_meta_service: &SongMetadataService,
    album_ids: &[String],
) -> Result<usize, CadenzaError> {
    let albums = song_meta_service.get_albums_tracks(album_ids).await?;
    let songs: Vec<SongMetadata> = albums.into_values().flatten().collect();

    store_song_metadata(db, &songs, &[]).await?;
    Ok(songs.len())
}

/// How one pass went, as far as the loop in [`spawn_metadata_crawl`] cares.
enum PassOutcome {
    /// Did something, so there may be more queued.
    Worked,
    /// Found nothing to do.
    Idle,
    /// Apple is rate limiting.
    RateLimited,
    /// Failed or panicked. Albums it claimed may still be `in_flight`.
    Failed,
}

/// Runs one pass on its own task, so a panic inside it is caught here rather than ending
/// the crawl for the life of the server.
async fn run_pass(
    db: &DatabaseConnection,
    song_meta_service: &SongMetadataService,
    config: &Arc<MetadataCrawlConfig>,
    walk_library: bool,
) -> PassOutcome {
    let pass = {
        let (db, song_meta_service, config) =
            (db.clone(), song_meta_service.clone(), config.clone());
        song_meta_service.background_tasks().spawn(async move {
            crate::telemetry::background(
                "metadata_crawl",
                crawl_metadata(&db, &song_meta_service, &config, walk_library),
            )
            .await
        })
    };

    match pass.await {
        Ok(Some(Ok(pass))) if pass.did_work() => {
            println!(
                "{LOG_TAG} stored {} library songs, and {} songs off {} albums",
                pass.library_songs, pass.album_songs, pass.albums
            );
            PassOutcome::Worked
        }
        Ok(Some(Ok(_))) | Ok(None) => PassOutcome::Idle,
        Ok(Some(Err(CadenzaError::SongMetadataRateLimited))) => PassOutcome::RateLimited,
        Ok(Some(Err(err))) => {
            eprintln!("{LOG_TAG} pass failed: {err}");
            PassOutcome::Failed
        }
        Err(join_err) => {
            eprintln!("{LOG_TAG} pass panicked: {join_err}");
            PassOutcome::Failed
        }
    }
}

/// Runs the crawl for as long as the server lives.
///
/// A pass runs at startup, on every interval, and whenever [`MetadataCrawler::wake`] is
/// called. After a pass that did something it goes again, a second later, until a pass
/// finds nothing, so a queued album is stored within seconds rather than at the next tick.
///
/// Only the first pass after an interval tick walks the library. Its query scans
/// `user_songs` for songs with no row, which costs more as libraries grow, and a wake comes
/// with every song opened in the player. Wakes, and the passes that drain the queue after
/// any pass, only crawl albums, so the walk runs at most once an interval: up to
/// `METADATA_CRAWL_LIBRARY_BATCH_SIZE` library songs a minute by default.
///
/// Recovering is built in:
///
/// - Albums are only ever `in_flight` while this loop is in a pass. Before the first pass,
///   and before any pass that follows a failure, a panic, or a rate limit, it hands every
///   `in_flight` album back to `pending`. That covers a server that died mid pass, and a pass whose own
///   release failed because the database was down. If the handback itself fails it is tried
///   again before the next pass.
/// - A pass that panics is caught by [`run_pass`]; the loop carries on.
/// - A failed pass waits [`FAILURE_PAUSE`], and a rate limited one [`RATE_LIMIT_BACKOFF`],
///   before trying again. Either way, the albums it claimed are handed back first. Queued
///   albums are not lost while it waits: they stay `pending` in the database.
///
/// The handback assumes this is the only server crawling. A second one would hand back the
/// first one's live claims, which costs a duplicate crawl of those albums and nothing else.
pub fn spawn_metadata_crawl(
    db: DatabaseConnection,
    song_meta_service: SongMetadataService,
    config: MetadataCrawlConfig,
    crawler: MetadataCrawler,
) {
    let config = Arc::new(config);

    let work = song_meta_service.background_tasks();
    work.clone().spawn(async move {
        let mut ticker = interval(config.interval);
        ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut hand_back_in_flight = true;

        loop {
            // a tick walks the library on its first pass; a wake only crawls albums
            let mut walk_library = tokio::select! {
                biased;
                _ = work.cancelled() => return,
                _ = ticker.tick() => true,
                _ = crawler.wake.notified() => false,
            };

            loop {
                if work.is_stopping() {
                    return;
                }
                if hand_back_in_flight {
                    match reset_in_flight_albums(&db).await {
                        Ok(count) => {
                            hand_back_in_flight = false;
                            if count > 0 {
                                println!("{LOG_TAG} handed back {count} albums left in flight");
                            }
                        }
                        Err(err) => {
                            eprintln!("{LOG_TAG} could not hand back albums in flight: {err}");
                            if !work.pause(FAILURE_PAUSE).await {
                                return;
                            }
                            break;
                        }
                    }
                }

                if work.is_stopping() {
                    return;
                }
                let outcome = run_pass(&db, &song_meta_service, &config, walk_library).await;
                walk_library = false;

                match outcome {
                    PassOutcome::Worked => {
                        if !work.pause(DRAIN_PAUSE).await {
                            return;
                        }
                    }
                    PassOutcome::Idle => break,
                    PassOutcome::RateLimited => {
                        hand_back_in_flight = true;
                        eprintln!(
                            "{LOG_TAG} apple music is rate limiting. standing down for {}s",
                            RATE_LIMIT_BACKOFF.as_secs()
                        );
                        if !work.pause(RATE_LIMIT_BACKOFF).await {
                            return;
                        }
                        break;
                    }
                    PassOutcome::Failed => {
                        hand_back_in_flight = true;
                        if !work.pause(FAILURE_PAUSE).await {
                            return;
                        }
                        break;
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crawl_falls_back_to_its_defaults() {
        let config = MetadataCrawlConfig::from_values(Some("x"), None, Some("-3"));
        assert_eq!(config.album_batch_size, DEFAULT_ALBUM_BATCH_SIZE);
        assert_eq!(config.library_batch_size, DEFAULT_LIBRARY_BATCH_SIZE);
        assert_eq!(
            config.interval,
            Duration::from_secs(DEFAULT_CRAWL_INTERVAL_SECS)
        );
    }

    #[test]
    fn crawl_album_batch_stays_inside_one_apple_request() {
        let config = MetadataCrawlConfig::from_values(Some("5000"), None, None);
        assert_eq!(config.album_batch_size, MAX_ALBUM_IDS_PER_REQUEST);

        let config = MetadataCrawlConfig::from_values(Some("0"), None, None);
        assert_eq!(config.album_batch_size, 1);
    }

    #[test]
    fn crawl_library_batch_can_be_turned_off_and_is_capped() {
        let config = MetadataCrawlConfig::from_values(None, Some("0"), None);
        assert_eq!(config.library_batch_size, 0);

        let config = MetadataCrawlConfig::from_values(None, Some("999999"), None);
        assert_eq!(config.library_batch_size, MAX_LIBRARY_BATCH_SIZE);
    }

    #[test]
    fn crawl_interval_rejects_zero() {
        let config = MetadataCrawlConfig::from_values(None, None, Some("0"));
        assert_eq!(
            config.interval,
            Duration::from_secs(DEFAULT_CRAWL_INTERVAL_SECS)
        );
    }

    #[test]
    fn a_pass_that_stored_anything_counts_as_work() {
        assert!(!CrawlPass::default().did_work());
        assert!(
            CrawlPass {
                albums: 1,
                ..Default::default()
            }
            .did_work()
        );
        assert!(
            CrawlPass {
                library_songs: 1,
                ..Default::default()
            }
            .did_work()
        );
    }

    /// A wake while the crawl is busy is kept, so the crawl runs one more pass afterwards
    /// rather than leaving a freshly queued album for the next interval.
    #[tokio::test]
    async fn a_wake_with_nobody_waiting_is_not_lost() {
        let crawler = MetadataCrawler::new();
        crawler.wake();
        tokio::time::timeout(Duration::from_secs(1), crawler.wake.notified())
            .await
            .expect("the wake was kept");
    }
}
