//! Calls the python model for embeddings and similarity, and runs the feed.
//!
//! The model never sees the database. This process loads the rows, sends the
//! text the model needs, and writes the vectors it gets back.

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use chrono::{DateTime, TimeDelta, Utc};
use reqwest::Client;
use sea_orm::DatabaseConnection;
use sea_orm::prelude::Uuid;
use serde::{Deserialize, Serialize};

use crate::db::friend_relations;
use crate::db::shared_playlists::{member_role, playlist_cards};
use crate::db::social::{
    self, CommentsCursor, FeedCandidate, FeedExclude, InterestDelta, LoadedOrderError, NewPostTag,
    PostTag, PostTagPatch, PublicProfile, SocialPost, TopicPostsCursor, UpsertedInterest,
};
use crate::err::CadenzaError;

const DEFAULT_MODEL_URL: &str = "http://localhost:3001";
const MODEL_HOST: &str = "127.0.0.1";
const MODEL_PORT: &str = "3001";
const MODEL_HTTP_TIMEOUT: Duration = Duration::from_secs(60);
#[cfg(unix)]
const MODEL_SHUTDOWN_GRACE: Duration = Duration::from_secs(6);
/// Last accepted like or unlike per user and post. A click older than that is ignored.
const LIKE_MEMORY: usize = 2000;
/// Users whose interest vector is kept in memory. The least recently read entry is dropped.
const USER_VECTOR_CACHE: usize = 2000;
/// How long a user's latest `view_order` stays cached. A write starts this again.
const FEED_ORDER_TTL: TimeDelta = TimeDelta::minutes(10);
/// Insert attempts after a stale `view_order` cache loses the unique index.
const FEED_ORDER_ATTEMPTS: usize = 4;

/// Where `GET /social/feed` takes its starting spotlight chance.
pub enum InitialSpotlightChance {
    /// The 3 newest viewed posts: 0.2 per leading non-spotlight, stop at a
    /// spotlight, cap 0.6. A spotlight viewed more than two days ago is 0.6.
    History,
    /// A caller-supplied chance in `0..=1`.
    Fixed(f64),
}

/// One `GET /social/feed` page.
pub struct FeedPage {
    pub posts: Vec<SocialPost>,
    /// True when fewer than five of this user's spotlight posts are unviewed.
    /// `loaded` still counts as unviewed.
    pub not_enough_spotlights: bool,
    /// Chance after the last ranked post. The next page sends this back.
    pub spotlight_chance: f64,
}

/// The python model process started by [`spawn_ml_service`]. Dropping it kills
/// the child.
pub struct MlService {
    child: Child,
}

impl Drop for MlService {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            let _ = self.child.kill();
            let _ = self.child.try_wait();
        }
    }
}

impl MlService {
    /// Give the worker time to flush telemetry and then reap it.
    pub async fn shutdown(&mut self) -> std::io::Result<()> {
        if self.child.try_wait()?.is_some() {
            return Ok(());
        }
        #[cfg(unix)]
        {
            // SAFETY: This PID belongs to our own child and cannot be reused
            // before the child is reaped.
            let signalled =
                unsafe { libc::kill(self.child.id() as libc::pid_t, libc::SIGTERM) } == 0;
            if signalled {
                if let Ok(result) = tokio::time::timeout(MODEL_SHUTDOWN_GRACE, self.wait()).await {
                    return result;
                }
            }
        }
        self.child.kill()?;
        self.wait().await
    }

    async fn wait(&mut self) -> std::io::Result<()> {
        while self.child.try_wait()?.is_none() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        Ok(())
    }
}

/// Starts `ml-service` on `127.0.0.1:3001`. The model loads after spawn, so
/// embedding and similarity calls can 502 until the port is open.
pub fn spawn_ml_service() -> MlService {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("ml-service");
    let python = ml_python(&dir);
    println!(
        "[ml-service] starting on {MODEL_HOST}:{MODEL_PORT} with {}",
        python.display()
    );
    let mut child = Command::new(&python)
        .current_dir(&dir)
        .env("PYTHONUNBUFFERED", "1")
        .args([
            "-m",
            "uvicorn",
            "main:app",
            "--host",
            MODEL_HOST,
            "--port",
            MODEL_PORT,
            "--workers",
            "1",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap_or_else(|err| panic!("failed to start ml-service at {}: {err}", python.display()));
    prefix_child_lines("[ml-service]", child.stdout.take(), child.stderr.take());
    MlService { child }
}

/// Copies each child line onto this process's stdout or stderr with `prefix`.
fn prefix_child_lines(
    prefix: &'static str,
    stdout: Option<ChildStdout>,
    stderr: Option<ChildStderr>,
) {
    if let Some(stdout) = stdout {
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                println!("{prefix} {line}");
            }
        });
    }
    if let Some(stderr) = stderr {
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines() {
                let Ok(line) = line else { break };
                eprintln!("{prefix} {line}");
            }
        });
    }
}

fn ml_python(dir: &Path) -> PathBuf {
    let venv = dir.join(".venv");
    let python = if cfg!(windows) {
        venv.join("Scripts").join("python.exe")
    } else {
        venv.join("bin").join("python")
    };
    if !python.exists() {
        panic!(
            "ml-service venv missing at {}; run `uv sync` in backend-api/ml-service",
            python.display()
        );
    }
    python
}

/// HTTP client for the sentence-transformer process, plus the in-memory like clock
/// and user-vector cache.
/// What a new post is about, if anything.
#[derive(Clone, Copy, Debug)]
pub enum NewPostTopic<'a> {
    None,
    /// An Apple Music song or artist, with the names MusicKit gave, for the
    /// embedding.
    Apple {
        mk_id: &'a str,
        song_title: Option<&'a str>,
        artist_name: Option<&'a str>,
    },
    SharedPlaylist(i64),
}

#[derive(Clone)]
pub struct SocialFeedService {
    base_url: String,
    http: Client,
    likes: Arc<Mutex<LikeMemory>>,
    comment_likes: Arc<Mutex<LikeMemory>>,
    vectors: Arc<Mutex<UserVectorCache>>,
    /// `user_id` -> (latest `view_order`, when that number was stored).
    view_orders: Arc<Mutex<ViewOrderCache>>,
}

impl SocialFeedService {
    /// Reads `SOCIAL_FEED_URL`, defaulting to `http://localhost:3001`.
    pub fn new() -> Self {
        let base_url = std::env::var("SOCIAL_FEED_URL")
            .unwrap_or_else(|_| DEFAULT_MODEL_URL.to_owned())
            .trim_end_matches('/')
            .to_owned();
        Self {
            base_url,
            http: Client::builder()
                .timeout(MODEL_HTTP_TIMEOUT)
                .build()
                .expect("failed to build http client for SocialFeedService"),
            likes: Arc::new(Mutex::new(LikeMemory::default())),
            comment_likes: Arc::new(Mutex::new(LikeMemory::default())),
            vectors: Arc::new(Mutex::new(UserVectorCache::default())),
            view_orders: Arc::new(Mutex::new(ViewOrderCache::default())),
        }
    }

    /// Embeds `content`, stores the post, and returns its id.
    ///
    /// A topic prefixes the embedding with what it is about: the song or
    /// artist names from the request, or the shared playlist's name. Stored
    /// `content` is the user's text. Only a member can attach a shared
    /// playlist; anyone else gets `NotFound`, so an id does not leak. The
    /// author is marked `viewed` on the new post with their next `view_order`.
    pub async fn create_post(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        content: &str,
        topic: NewPostTopic<'_>,
        tags: &[NewPostTag],
    ) -> Result<(i64, Vec<PostTag>), CadenzaError> {
        let prefix = match topic {
            NewPostTopic::None => None,
            NewPostTopic::Apple {
                song_title,
                artist_name,
                ..
            } => topic_embedding_prefix(song_title, artist_name),
            NewPostTopic::SharedPlaylist(playlist_id) => {
                if member_role(db, playlist_id, user_id).await?.is_none() {
                    return Err(CadenzaError::NotFound);
                }
                playlist_cards(db, &[playlist_id])
                    .await?
                    .remove(&playlist_id)
                    .map(|card| format!("About the playlist {}: ", card.name))
            }
        };
        let to_embed = match prefix {
            Some(prefix) => format!("{prefix}{content}"),
            None => content.to_owned(),
        };
        let embedding = self.embed_post(&to_embed).await?;
        let mut with_bday = Vec::with_capacity(embedding.len() + 1);
        with_bday.push(social::days_since_posts_epoch(Utc::now()) as f64);
        with_bday.extend_from_slice(&embedding);
        let (topic_mk_id, shared_playlist_id) = match topic {
            NewPostTopic::None => (None, None),
            NewPostTopic::Apple { mk_id, .. } => (Some(mk_id), None),
            NewPostTopic::SharedPlaylist(id) => (None, Some(id)),
        };
        for _ in 0..FEED_ORDER_ATTEMPTS {
            let latest = self.latest_view_order(db, user_id).await?;
            match social::insert_post_with_tags(
                db,
                user_id,
                content,
                &embedding,
                &with_bday,
                topic_mk_id,
                shared_playlist_id,
                tags,
                latest,
            )
            .await
            {
                Ok((post_id, tags, order)) => {
                    self.view_orders.lock().expect("view order cache").set(
                        user_id,
                        order,
                        Utc::now(),
                    );
                    return Ok((post_id, tags));
                }
                Err(LoadedOrderError::Taken) => {
                    self.view_orders
                        .lock()
                        .expect("view order cache")
                        .invalidate(user_id);
                }
                Err(LoadedOrderError::Other(err)) => return Err(err),
            }
        }
        Err(CadenzaError::DatabaseError(
            "view order was updated by another server".into(),
        ))
    }

    /// Replaces the author's post text. When the post has a topic, the
    /// embedding is prefixed with the song or artist names from the request,
    /// the same way as [`Self::create_post`]. Stored `content` is the user's
    /// text. Names on a topic-less post are ignored. The age component of
    /// `embedding_w_bday` stays the original `created_at`. `client_time` is
    /// compared with the stored `edited_at`; an older one is ignored, before
    /// the embed and again in the write. A kept edit stamps `edited_at` with
    /// the database clock. `NotFound` when the post is missing or owned by
    /// someone else.
    pub async fn update_post(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        post_id: i64,
        content: &str,
        client_time: DateTime<Utc>,
        topic_song_title: Option<&str>,
        topic_artist_name: Option<&str>,
        tags: &PostTagPatch,
    ) -> Result<Vec<PostTag>, CadenzaError> {
        let Some(clock) = social::author_post_clock(db, user_id, post_id).await? else {
            return Err(CadenzaError::NotFound);
        };
        if !social::edit_replaces(clock.edited_at, client_time) {
            return social::post_tags(db, post_id).await;
        }
        let to_embed = match clock
            .topic_mk_id
            .as_deref()
            .and_then(|_| topic_embedding_prefix(topic_song_title, topic_artist_name))
        {
            Some(prefix) => format!("{prefix}{content}"),
            None => content.to_owned(),
        };
        let embedding = self.embed_post(&to_embed).await?;
        let mut with_bday = Vec::with_capacity(embedding.len() + 1);
        with_bday.push(social::days_since_posts_epoch(clock.created_at) as f64);
        with_bday.extend_from_slice(&embedding);
        social::update_post_text(
            db,
            user_id,
            post_id,
            content,
            &embedding,
            &with_bday,
            client_time,
            tags,
        )
        .await
    }

    /// Deletes the author's post. `NotFound` when it is missing or owned by
    /// someone else. Related likes, comments, and view rows cascade.
    pub async fn delete_post(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        post_id: i64,
    ) -> Result<(), CadenzaError> {
        social::delete_post(db, user_id, post_id).await
    }

    /// Ranked posts for `user_id`. A spotlight may be inserted after one.
    /// The posts returned are marked `loaded`. `view_order` is left unset.
    ///
    /// `initial` is `History` to derive the starting chance from the newest
    /// viewed posts, or `Fixed` to use the given chance in `0..=1`.
    pub async fn get_feed(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        exclude: FeedExclude,
        initial: InitialSpotlightChance,
    ) -> Result<FeedPage, CadenzaError> {
        let now = Utc::now();
        let cached = self
            .vectors
            .lock()
            .expect("user vector cache")
            .get(user_id, now);
        let vector = if let Some(vector) = cached {
            vector
        } else {
            let vector = social::user_vector(db, user_id).await?;
            self.vectors.lock().expect("user vector cache").insert(
                user_id,
                vector.clone(),
                Utc::now(),
            );
            vector
        };

        let (similar, hot) = tokio::try_join!(
            social::similar_and_recent_posts(db, user_id, exclude, vector.as_deref()),
            social::hot_posts(db, user_id, exclude),
        )?;

        let mut posts = social::merge_feed_candidates(similar.into_iter().chain(hot));
        let ranked_ids: Vec<i64> = if posts.is_empty() {
            Vec::new()
        } else {
            let similarities = match vector.as_deref() {
                Some(vector) => self.similarities(vector, &posts).await?,
                None => HashMap::new(),
            };
            let scored_at = Utc::now();
            let scores: HashMap<i64, f64> = posts
                .iter()
                .map(|post| {
                    (
                        post.post_id,
                        social::score_post(
                            post.likes,
                            social::age_days(post.created_at, scored_at),
                            similarities.get(&post.post_id).copied().unwrap_or(0.0),
                        ),
                    )
                })
                .collect();
            posts.sort_by(|a, b| {
                let score =
                    |post: &FeedCandidate| scores.get(&post.post_id).copied().unwrap_or(0.0);
                score(b)
                    .partial_cmp(&score(a))
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            posts
                .iter()
                .take(social::FEED_SIZE as usize)
                .map(|post| post.post_id)
                .collect()
        };

        let (spotlights, start) = match initial {
            InitialSpotlightChance::History => {
                let (spotlights, recent) = tokio::try_join!(
                    social::spotlight_posts(db, user_id, exclude, social::SPOTLIGHT_QUEUE),
                    social::recent_viewed_posts(db, user_id, social::INITIAL_VIEW_COUNT),
                )?;
                (spotlights, social::initial_spotlight_chance(&recent, now))
            }
            InitialSpotlightChance::Fixed(chance) => (
                social::spotlight_posts(db, user_id, exclude, social::SPOTLIGHT_QUEUE).await?,
                chance,
            ),
        };
        let mut rng = UnitRng::seeded(now);
        let (mut page_ids, spotlight_chance) =
            social::mix_feed(&ranked_ids, &spotlights.post_ids, start, || rng.next_unit());
        page_ids.truncate(social::FEED_SIZE as usize);

        let page = social::get_posts(db, user_id, &page_ids).await?;
        let returned_ids: Vec<i64> = page.iter().map(|post| post.post_id).collect();
        self.mark_page_loaded(db, user_id, &returned_ids).await?;
        Ok(FeedPage {
            posts: page,
            not_enough_spotlights: spotlights.not_enough,
            spotlight_chance,
        })
    }

    /// Marks `post_ids` `loaded`. Does not set `view_order`. Never downgrades
    /// `viewed`.
    async fn mark_page_loaded(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        post_ids: &[i64],
    ) -> Result<(), CadenzaError> {
        social::mark_posts_loaded(db, user_id, post_ids).await
    }

    /// Cached latest `view_order`, or the database maximum when the cache is
    /// missing or older than ten minutes. Reading it does not extend the TTL.
    async fn latest_view_order(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
    ) -> Result<i32, CadenzaError> {
        let now = Utc::now();
        if let Some(order) = self
            .view_orders
            .lock()
            .expect("view order cache")
            .get(user_id, now)
        {
            return Ok(order);
        }
        let order = social::max_view_order(db, user_id).await?;
        self.view_orders
            .lock()
            .expect("view order cache")
            .set(user_id, order, Utc::now());
        Ok(order)
    }

    /// One page of posts whose topic is `topic_mk_id`, most liked first.
    /// A post with no author is left out. `cursor` is `None` for the first page.
    pub async fn topic_posts(
        &self,
        db: &DatabaseConnection,
        viewer_id: Uuid,
        topic_mk_id: &str,
        cursor: Option<TopicPostsCursor>,
    ) -> Result<social::TopicPostPage, CadenzaError> {
        social::get_topic_posts(db, viewer_id, topic_mk_id, cursor).await
    }

    /// Profile header plus that author's posts, newest first.
    pub async fn user_posts(
        &self,
        db: &DatabaseConnection,
        viewer_id: Uuid,
        author_id: Uuid,
    ) -> Result<(PublicProfile, Vec<SocialPost>), CadenzaError> {
        let (
            posts,
            profile,
            friend_request_sent,
            friend_request_received,
            is_friend,
            favorites,
            blocked,
        ) = tokio::try_join!(
            social::get_author_posts(db, viewer_id, author_id),
            social::find_public_profile(db, author_id),
            social::friend_request_sent(db, viewer_id, author_id),
            social::friend_request_sent(db, author_id, viewer_id),
            social::is_friend(db, viewer_id, author_id),
            friend_relations::favorite_ids(db, viewer_id),
            friend_relations::has_blocked(db, viewer_id, author_id),
        )?;
        let mut profile = profile.unwrap_or_else(|| PublicProfile {
            user_id: author_id,
            username: posts
                .first()
                .and_then(|post| post.author_username.clone())
                .unwrap_or_else(|| "unknown".to_owned()),
            bio: String::new(),
            friend_count: 0,
            friend_request_sent: false,
            friend_request_received: false,
            is_friend: false,
            is_favorite: false,
            blocked: false,
        });
        profile.friend_request_sent = friend_request_sent;
        profile.friend_request_received = friend_request_received;
        profile.is_friend = is_friend;
        profile.is_favorite = is_friend && favorites.contains(&author_id);
        profile.blocked = blocked;
        Ok((profile, posts))
    }

    /// Moves each named interest by its delta, embedding any name that has no
    /// vector yet.
    pub async fn update_interests(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        deltas: &[InterestDelta],
    ) -> Result<(), CadenzaError> {
        if deltas.is_empty() {
            return Ok(());
        }
        let rows = social::upsert_interests(db, deltas).await?;
        let missing: Vec<UpsertedInterest> = rows
            .iter()
            .filter(|row| !row.embedding_exists)
            .cloned()
            .collect();
        if !missing.is_empty() {
            let embeddings = self.embed_interests(&missing).await?;
            let ids: Vec<i64> = missing.iter().map(|row| row.interest_id).collect();
            social::set_interest_embeddings(db, &ids, &embeddings).await?;
        }

        let id_by_key: HashMap<(String, String), i64> = rows
            .into_iter()
            .map(|row| ((row.name, row.interest_type), row.interest_id))
            .collect();
        let mut interest_ids = Vec::with_capacity(deltas.len());
        let mut amounts = Vec::with_capacity(deltas.len());
        for delta in deltas {
            let key = (delta.name.clone(), delta.interest_type.clone());
            let Some(id) = id_by_key.get(&key) else {
                return Err(CadenzaError::DatabaseError(
                    "interest upsert did not return a row".into(),
                ));
            };
            interest_ids.push(*id);
            amounts.push(delta.delta);
        }
        social::add_interest_scores(db, user_id, &interest_ids, &amounts).await
    }

    pub async fn decay_interests(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
    ) -> Result<(), CadenzaError> {
        social::decay_interests(db, user_id).await
    }

    /// Likes `post_id` unless `timestamp` is older than the last click this
    /// process accepted for the pair. Returns whether a new like was stored.
    pub async fn like_post(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        post_id: i64,
        timestamp: i64,
    ) -> Result<bool, CadenzaError> {
        if !self
            .likes
            .lock()
            .expect("like memory")
            .accept(user_id, post_id, timestamp)
        {
            return Ok(false);
        }
        match social::like_post(db, user_id, post_id).await {
            Ok(inserted) => Ok(inserted),
            Err(err) => {
                self.likes
                    .lock()
                    .expect("like memory")
                    .forget(user_id, post_id, timestamp);
                Err(err)
            }
        }
    }

    /// Removes a like. Same timestamp rule as [`Self::like_post`].
    pub async fn unlike_post(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        post_id: i64,
        timestamp: i64,
    ) -> Result<(), CadenzaError> {
        if !self
            .likes
            .lock()
            .expect("like memory")
            .accept(user_id, post_id, timestamp)
        {
            return Ok(());
        }
        if let Err(err) = social::unlike_post(db, user_id, post_id).await {
            self.likes
                .lock()
                .expect("like memory")
                .forget(user_id, post_id, timestamp);
            return Err(err);
        }
        Ok(())
    }

    /// Sets `viewed`. Every id takes the next `view_order`, in `post_ids`
    /// order. A row that already had a number gets a new, higher one.
    pub async fn mark_posts_viewed(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        post_ids: &[i64],
    ) -> Result<(), CadenzaError> {
        if post_ids.is_empty() {
            return Ok(());
        }
        for _ in 0..FEED_ORDER_ATTEMPTS {
            let latest = self.latest_view_order(db, user_id).await?;
            match social::mark_posts_viewed(db, user_id, post_ids, latest).await {
                Ok(None) => return Ok(()),
                Ok(Some(newest)) => {
                    self.view_orders.lock().expect("view order cache").set(
                        user_id,
                        newest,
                        Utc::now(),
                    );
                    return Ok(());
                }
                Err(LoadedOrderError::Taken) => {
                    self.view_orders
                        .lock()
                        .expect("view order cache")
                        .invalidate(user_id);
                }
                Err(LoadedOrderError::Other(err)) => return Err(err),
            }
        }
        Err(CadenzaError::DatabaseError(
            "view order was updated by another server".into(),
        ))
    }

    /// One page of comments on `post_id`, most liked first.
    /// `cursor` is `None` for the first page.
    pub async fn get_post_comments(
        &self,
        db: &DatabaseConnection,
        viewer_id: Uuid,
        post_id: i64,
        cursor: Option<CommentsCursor>,
    ) -> Result<social::CommentPage, CadenzaError> {
        social::get_post_comments(db, viewer_id, post_id, cursor).await
    }

    /// Stores a comment on `post_id` and returns its id. `NotFound` when the
    /// post is gone. The post's author is notified, unless they wrote it.
    pub async fn create_comment(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        post_id: i64,
        content: &str,
    ) -> Result<social::InsertedComment, CadenzaError> {
        social::insert_comment(db, user_id, post_id, content).await
    }

    /// Replaces the author's comment text. `client_time` is compared with the
    /// stored `edited_at`; an older one leaves the comment alone. A kept edit
    /// stamps `edited_at` with the database clock. `NotFound` when the comment
    /// is missing or owned by someone else.
    pub async fn update_comment(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        comment_id: i64,
        content: &str,
        client_time: DateTime<Utc>,
    ) -> Result<(), CadenzaError> {
        social::update_comment_text(db, user_id, comment_id, content, client_time).await
    }

    /// Deletes the author's comment. `NotFound` when it is missing or owned by
    /// someone else. `posts.comments` drops in the same transaction.
    pub async fn delete_comment(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        comment_id: i64,
    ) -> Result<(), CadenzaError> {
        social::delete_comment(db, user_id, comment_id).await
    }

    /// Likes `comment_id` unless `timestamp` is older than the last click this
    /// process accepted for the pair.
    pub async fn like_comment(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        comment_id: i64,
        timestamp: i64,
    ) -> Result<(), CadenzaError> {
        if !self
            .comment_likes
            .lock()
            .expect("comment like memory")
            .accept(user_id, comment_id, timestamp)
        {
            return Ok(());
        }
        if let Err(err) = social::like_comment(db, user_id, comment_id).await {
            self.comment_likes
                .lock()
                .expect("comment like memory")
                .forget(user_id, comment_id, timestamp);
            return Err(err);
        }
        Ok(())
    }

    /// Removes a comment like. Same timestamp rule as [`Self::like_comment`].
    pub async fn unlike_comment(
        &self,
        db: &DatabaseConnection,
        user_id: Uuid,
        comment_id: i64,
        timestamp: i64,
    ) -> Result<(), CadenzaError> {
        if !self
            .comment_likes
            .lock()
            .expect("comment like memory")
            .accept(user_id, comment_id, timestamp)
        {
            return Ok(());
        }
        if let Err(err) = social::unlike_comment(db, user_id, comment_id).await {
            self.comment_likes
                .lock()
                .expect("comment like memory")
                .forget(user_id, comment_id, timestamp);
            return Err(err);
        }
        Ok(())
    }

    async fn embed_post(&self, content: &str) -> Result<Vec<f64>, CadenzaError> {
        let response: EmbedResponse = self
            .post_json(
                "/embedding",
                &EmbedBody {
                    content: Some(content.to_owned()),
                    interests: Vec::new(),
                },
            )
            .await?;
        response
            .embedding
            .ok_or_else(|| CadenzaError::SocialFeedErr("embedding response had no vector".into()))
    }

    async fn embed_interests(
        &self,
        interests: &[UpsertedInterest],
    ) -> Result<Vec<Vec<f64>>, CadenzaError> {
        let response: EmbedResponse = self
            .post_json(
                "/embedding",
                &EmbedBody {
                    content: None,
                    interests: interests
                        .iter()
                        .map(|interest| InterestText {
                            name: interest.name.clone(),
                            itype: interest.interest_type.clone(),
                        })
                        .collect(),
                },
            )
            .await?;
        if response.interest_embeddings.len() != interests.len() {
            return Err(CadenzaError::SocialFeedErr(
                "interest embedding count did not match".into(),
            ));
        }
        Ok(response.interest_embeddings)
    }

    /// Run the ordinary Rust-to-worker path without stored or user data.
    pub(crate) async fn verify_telemetry(&self) -> Result<(), CadenzaError> {
        self.similarities(&[], &[]).await.map(|_| ())
    }

    async fn similarities(
        &self,
        user_vector: &[f64],
        posts: &[FeedCandidate],
    ) -> Result<HashMap<i64, f64>, CadenzaError> {
        let response: SimilarityResponse = self
            .post_json(
                "/posts/similarities",
                &SimilarityBody {
                    user_vector: user_vector.to_vec(),
                    posts: posts
                        .iter()
                        .map(|post| SimilarityPost {
                            post_id: post.post_id,
                            embedding: post.embedding.clone(),
                        })
                        .collect(),
                },
            )
            .await?;
        Ok(response
            .similarities
            .into_iter()
            .map(|row| (row.post_id, row.similarity))
            .collect())
    }

    #[tracing::instrument(target = "cadenza_trace", skip_all, fields(cadenza.category = "ml-service", http.response.status_code = tracing::field::Empty))]
    async fn post_json<B, T>(&self, path: &str, body: &B) -> Result<T, CadenzaError>
    where
        B: Serialize,
        T: for<'de> Deserialize<'de>,
    {
        let result = async {
            let url = format!("{}{}", self.base_url, path);
            let mut request = self.http.post(url).json(body);
            if let Some(parent) = crate::telemetry::traceparent() {
                request = request.header("traceparent", parent);
            }
            let response = request
                .send()
                .await
                .map_err(|err| CadenzaError::SocialFeedErr(err.to_string()))?;
            let status = response.status();
            tracing::Span::current().record("http.response.status_code", status.as_u16() as u64);
            if status == reqwest::StatusCode::SERVICE_UNAVAILABLE {
                return Err(CadenzaError::ServiceUnavailable);
            }
            let bytes = response
                .bytes()
                .await
                .map_err(|err| CadenzaError::SocialFeedErr(err.to_string()))?;
            if !status.is_success() {
                return Err(CadenzaError::SocialFeedErr(format!(
                    "{status}: {}",
                    String::from_utf8_lossy(&bytes)
                )));
            }
            serde_json::from_slice(&bytes)
                .map_err(|err| CadenzaError::SocialFeedErr(err.to_string()))
        }
        .await;
        crate::telemetry::finish(result.is_err());
        result
    }
}

/// Prefix for the embedding when a post has a topic. Names come from the
/// create-post body, not Apple. `None` when there is not enough to format.
fn topic_embedding_prefix(song_title: Option<&str>, artist_name: Option<&str>) -> Option<String> {
    match (song_title, artist_name) {
        (Some(song), Some(artist)) => Some(format!("About the song {song} by {artist}: ")),
        (None, Some(artist)) => Some(format!("About the music artist {artist}: ")),
        _ => None,
    }
}

/// A stored vector is reused until it is over 10 minutes old.
fn user_vector_is_fresh(calculated_at: DateTime<Utc>, now: DateTime<Utc>) -> bool {
    now.signed_duration_since(calculated_at) <= chrono::Duration::minutes(10)
}

#[derive(Default)]
struct UserVectorCache {
    /// `user_id -> (vector, calculated_at, last_touch)`.
    entries: HashMap<Uuid, (Option<Vec<f64>>, DateTime<Utc>, u64)>,
    tick: u64,
}

impl UserVectorCache {
    /// The vector from the last calculation, when that calculation is still fresh.
    /// `Some(None)` is a fresh calculation that produced no vector.
    fn get(&mut self, user_id: Uuid, now: DateTime<Utc>) -> Option<Option<Vec<f64>>> {
        let fresh = self
            .entries
            .get(&user_id)
            .is_some_and(|(_, calculated_at, _)| user_vector_is_fresh(*calculated_at, now));
        if !fresh {
            return None;
        }
        self.touch(user_id);
        self.entries
            .get(&user_id)
            .map(|(vector, _, _)| vector.clone())
    }

    fn insert(&mut self, user_id: Uuid, vector: Option<Vec<f64>>, calculated_at: DateTime<Utc>) {
        self.tick += 1;
        let tick = self.tick;
        self.entries.insert(user_id, (vector, calculated_at, tick));
        self.evict();
    }

    fn touch(&mut self, user_id: Uuid) {
        self.tick += 1;
        let tick = self.tick;
        if let Some(entry) = self.entries.get_mut(&user_id) {
            entry.2 = tick;
        }
    }

    fn evict(&mut self) {
        if self.entries.len() <= USER_VECTOR_CACHE {
            return;
        }
        if let Some(oldest) = self
            .entries
            .iter()
            .min_by_key(|(_, (_, _, touch))| *touch)
            .map(|(user_id, _)| *user_id)
        {
            self.entries.remove(&oldest);
        }
    }
}

/// `user_id` -> (latest `view_order`, when that number was stored).
#[derive(Default)]
struct ViewOrderCache {
    entries: HashMap<Uuid, (i32, DateTime<Utc>)>,
}

impl ViewOrderCache {
    /// The stored number when it is younger than [`FEED_ORDER_TTL`].
    fn get(&mut self, user_id: Uuid, now: DateTime<Utc>) -> Option<i32> {
        let Some((order, stored_at)) = self.entries.get(&user_id).copied() else {
            return None;
        };
        if now.signed_duration_since(stored_at) >= FEED_ORDER_TTL {
            self.entries.remove(&user_id);
            return None;
        }
        Some(order)
    }

    /// Stores `order` and starts its ten minutes over.
    fn set(&mut self, user_id: Uuid, order: i32, now: DateTime<Utc>) {
        self.entries
            .retain(|_, (_, stored_at)| now.signed_duration_since(*stored_at) < FEED_ORDER_TTL);
        self.entries.insert(user_id, (order, now));
    }

    fn invalidate(&mut self, user_id: Uuid) {
        self.entries.remove(&user_id);
    }
}

/// Coin flips for [`social::mix_feed`]. Values land in `0..1`.
struct UnitRng {
    state: u64,
}

impl UnitRng {
    fn seeded(now: DateTime<Utc>) -> Self {
        let nanos = now.timestamp_nanos_opt().unwrap_or(1) as u64;
        Self { state: nanos | 1 }
    }

    fn next_unit(&mut self) -> f64 {
        let mut x = self.state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        if x == 0 {
            x = 0x9E37_79B9_7F4A_7C15;
        }
        self.state = x;
        (x >> 11) as f64 / ((1u64 << 53) as f64)
    }
}

#[derive(Default)]
struct LikeMemory {
    /// `(user, post) -> (timestamp_ms, last_touch)`.
    entries: HashMap<(Uuid, i64), (i64, u64)>,
    tick: u64,
}

impl LikeMemory {
    /// Returns false when `timestamp` is older than the one already stored.
    fn accept(&mut self, user_id: Uuid, post_id: i64, timestamp: i64) -> bool {
        let key = (user_id, post_id);
        if let Some((previous, _)) = self.entries.get(&key)
            && timestamp < *previous
        {
            return false;
        }
        self.tick += 1;
        let tick = self.tick;
        self.entries.insert(key, (timestamp, tick));
        if self.entries.len() > LIKE_MEMORY {
            if let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, (_, touch))| *touch)
                .map(|(key, _)| *key)
            {
                self.entries.remove(&oldest);
            }
        }
        true
    }

    fn forget(&mut self, user_id: Uuid, post_id: i64, timestamp: i64) {
        let key = (user_id, post_id);
        if self
            .entries
            .get(&key)
            .is_some_and(|(stored, _)| *stored == timestamp)
        {
            self.entries.remove(&key);
        }
    }
}

#[derive(Serialize)]
struct EmbedBody {
    content: Option<String>,
    interests: Vec<InterestText>,
}

#[derive(Serialize)]
struct InterestText {
    name: String,
    itype: String,
}

#[derive(Deserialize)]
struct EmbedResponse {
    embedding: Option<Vec<f64>>,
    #[serde(default)]
    interest_embeddings: Vec<Vec<f64>>,
}

#[derive(Serialize)]
struct SimilarityBody {
    user_vector: Vec<f64>,
    posts: Vec<SimilarityPost>,
}

#[derive(Serialize)]
struct SimilarityPost {
    post_id: i64,
    embedding: Vec<f64>,
}

#[derive(Deserialize)]
struct SimilarityResponse {
    similarities: Vec<PostSimilarity>,
}

#[derive(Deserialize)]
struct PostSimilarity {
    post_id: i64,
    similarity: f64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn view_order_cache_expires_and_a_write_resets_the_ttl() {
        let mut cache = ViewOrderCache::default();
        let user = Uuid::nil();
        let start = DateTime::from_timestamp(1_700_000_000, 0).unwrap();
        assert_eq!(cache.get(user, start), None);

        cache.set(user, 4, start);
        assert_eq!(
            cache.get(user, start + TimeDelta::minutes(10) - TimeDelta::seconds(1)),
            Some(4)
        );
        assert_eq!(cache.get(user, start + TimeDelta::minutes(10)), None);

        cache.set(user, 4, start);
        let written = start + TimeDelta::minutes(9);
        cache.set(user, 5, written);
        assert_eq!(cache.get(user, written + TimeDelta::minutes(9)), Some(5));
        assert_eq!(cache.get(user, written + TimeDelta::minutes(10)), None);

        cache.set(user, 5, written);
        cache.invalidate(user);
        assert_eq!(cache.get(user, written), None);
    }

    #[test]
    fn topic_prefix_uses_song_and_artist_or_just_the_artist() {
        assert_eq!(
            topic_embedding_prefix(Some("As It Was"), Some("Harry Styles")).as_deref(),
            Some("About the song As It Was by Harry Styles: ")
        );
        assert_eq!(
            topic_embedding_prefix(None, Some("Harry Styles")).as_deref(),
            Some("About the music artist Harry Styles: ")
        );
        assert_eq!(topic_embedding_prefix(Some("As It Was"), None), None);
        assert_eq!(topic_embedding_prefix(None, None), None);
    }

    #[test]
    fn an_older_click_is_ignored_and_a_newer_one_replaces_it() {
        let mut memory = LikeMemory::default();
        let user = Uuid::nil();
        assert!(memory.accept(user, 1, 20));
        assert!(!memory.accept(user, 1, 10));
        assert!(memory.accept(user, 1, 30));
    }

    #[test]
    fn a_vector_is_reused_until_it_is_over_ten_minutes_old() {
        let mut cache = UserVectorCache::default();
        let user = Uuid::nil();
        let now = Utc::now();
        cache.insert(user, Some(vec![1.0, 0.0]), now);

        assert_eq!(
            cache.get(user, now + chrono::Duration::minutes(10)),
            Some(Some(vec![1.0, 0.0]))
        );
        assert_eq!(
            cache.get(
                user,
                now + chrono::Duration::minutes(10) + chrono::Duration::seconds(1)
            ),
            None
        );
    }

    #[test]
    fn a_user_with_no_vector_stays_cached() {
        let mut cache = UserVectorCache::default();
        let user = Uuid::nil();
        let now = Utc::now();
        cache.insert(user, None, now);
        assert_eq!(cache.get(user, now), Some(None));
    }

    #[test]
    fn the_least_recently_read_vector_is_dropped() {
        let mut cache = UserVectorCache::default();
        let now = Utc::now();
        for i in 0..USER_VECTOR_CACHE {
            cache.insert(Uuid::from_u128(i as u128), Some(vec![1.0]), now);
        }
        let oldest = Uuid::from_u128(0);
        assert!(cache.get(oldest, now).is_some());
        cache.insert(
            Uuid::from_u128(USER_VECTOR_CACHE as u128),
            Some(vec![2.0]),
            now,
        );
        assert!(cache.get(Uuid::from_u128(1), now).is_none());
        assert!(cache.get(oldest, now).is_some());
    }

    #[test]
    fn forget_drops_only_the_timestamp_it_stored() {
        let mut memory = LikeMemory::default();
        let user = Uuid::nil();
        assert!(memory.accept(user, 1, 20));
        memory.forget(user, 1, 10);
        assert!(memory.entries.contains_key(&(user, 1)));
        memory.forget(user, 1, 20);
        assert!(memory.entries.is_empty());
    }
}

#[cfg(all(test, unix))]
mod lifecycle_tests {
    use super::*;

    #[tokio::test]
    async fn lifecycle_child_shutdown_reaps_the_owned_process() {
        let mut child = Command::new("sh")
            .args([
                "-c",
                "trap 'exit 42' TERM; echo ready; while :; do sleep 0.05; done",
            ])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut ready = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut ready)
            .unwrap();
        assert_eq!(ready.trim(), "ready");
        let mut service = MlService { child };
        tokio::time::timeout(Duration::from_secs(2), service.shutdown())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(service.child.try_wait().unwrap().unwrap().code(), Some(42));
    }
}
