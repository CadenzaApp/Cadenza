use std::collections::{HashMap, HashSet};

use sea_orm::{
    ActiveEnum, ActiveModelTrait,
    ActiveValue::{NotSet, Set},
    ColumnTrait, ConnectionTrait, DatabaseConnection, DbBackend, EntityTrait, FromQueryResult,
    JoinType, ModelTrait, QueryFilter, QueryOrder, QuerySelect, RelationTrait, Select, SelectTwo,
    Statement, TransactionTrait,
    prelude::Uuid,
    sea_query::{Expr, ExprTrait, IntoCondition, LockType, OnConflict},
};
use serde::Serialize;

use crate::db::entity::sea_orm_active_enums::{TagGenStatus, TagType};
use crate::db::entity::*;
use crate::db::tag_activity::{
    count_tag_applied, count_tag_removed, count_tag_unapplied, count_tags_applied,
    count_tags_unapplied,
};
use crate::err::CadenzaError;
use crate::services::tag_generation::TagSpecs;
use crate::services::tag_normalizer::normalize_tag_name;
use crate::services::tag_values::canonicalize_tag_value;

pub async fn get_all_user_tags(
    db: &impl ConnectionTrait,
    user_id: Uuid,
) -> Result<Vec<tags::Model>, CadenzaError> {
    Ok(tags::Entity::find()
        .filter(tags::Column::UserId.eq(user_id))
        .all(db)
        .await?)
}

/// Returns up to `limit` default tags whose names contain `search`, ignoring
/// case. A blank search matches every default tag.
///
/// Ordered by popularity, meaning how many songs carry the tag in
/// `default_tags_applied`, most first. Name then tag id break ties, so the same
/// search always returns the same tags in the same order. The join is a left
/// join, so a default tag on no songs still comes back, last.
///
/// Uses `strpos` rather than `LIKE`, so `%` and `_` typed into a search box are
/// literal. Same reasoning as the query compiler in `queries.rs`.
pub async fn search_default_tags(
    db: &DatabaseConnection,
    search: &str,
    limit: u64,
) -> Result<Vec<tags::Model>, CadenzaError> {
    Ok(default_tag_search_query(search, limit).all(db).await?)
}

/// The statement behind [`search_default_tags`], split out so the tests can read
/// the SQL it actually builds.
fn default_tag_search_query(search: &str, limit: u64) -> Select<tags::Entity> {
    let mut query = tags::Entity::find().filter(tags::Column::UserId.is_null());

    let search = search.trim();
    if !search.is_empty() {
        query = query.filter(Expr::cust_with_values(
            "strpos(lower(tags.name), lower($1)) > 0",
            [search],
        ));
    }

    query
        // activity tags have no owner either, but they are not default tags.
        // Filtered after the search so the search text stays the first value.
        .filter(tags::Column::IsActivity.eq(false))
        .join_rev(
            JoinType::LeftJoin,
            default_tags_applied::Relation::Tags.def(),
        )
        // Grouping on the primary key lets postgres select the rest of the tag
        // columns alongside the count.
        .group_by(tags::Column::TagId)
        .order_by_desc(default_tags_applied::Column::SongId.count())
        .order_by_asc(tags::Column::Name)
        .order_by_asc(tags::Column::TagId)
        .limit(limit)
}

pub async fn get_user_tag(
    db: &impl ConnectionTrait,
    user_id: Uuid,
    tag_id: i64,
) -> Result<Option<tags::Model>, CadenzaError> {
    Ok(user_tag_select(user_id, tag_id).one(db).await?)
}

fn user_tag_select(user_id: Uuid, tag_id: i64) -> Select<tags::Entity> {
    tags::Entity::find_by_id(tag_id).filter(tags::Column::UserId.eq(user_id))
}

/// Fetches a tag belonging to the given user. Applying a tag needs its type in
/// order to validate the value, so this doubles as the ownership check.
async fn get_owned_tag(
    db: &impl ConnectionTrait,
    user_id: Uuid,
    tag_id: i64,
) -> Result<tags::Model, CadenzaError> {
    get_user_tag(db, user_id, tag_id)
        .await?
        .ok_or(CadenzaError::NotFound)
}

#[derive(FromQueryResult)]
struct TagCount {
    tag_id: i64,
    count: Option<i64>,
}

#[derive(Serialize)]
pub struct TagMetadata {
    count: usize,
    /// Up to [`TAG_COVER_COUNT`] album covers from the tag's songs, for the Search tab's tag
    /// tiles. Read from the stored song metadata, never from Apple, so it costs no Apple
    /// requests. Empty when none of the tag's songs has stored artwork yet.
    cover_urls: Vec<String>,
}

/// How many album covers a tag's metadata carries.
const TAG_COVER_COUNT: i64 = 4;

#[derive(FromQueryResult)]
struct TagCover {
    tag_id: i64,
    artwork_url: String,
}

/// Each of the user's tags with up to [`TAG_COVER_COUNT`] distinct album covers from its
/// songs, the most played across Cadenza first, so a tag shows the albums it is best known
/// for. One cover per artwork, so a tag on one album shows it once. Songs whose metadata has
/// no artwork (null, or `''` once Apple had none) are left out.
fn tag_covers_statement(user_id: Uuid) -> Statement {
    Statement::from_sql_and_values(
        DbBackend::Postgres,
        r#"
        SELECT tag_id, artwork_url FROM (
            SELECT tag_id, artwork_url,
                   ROW_NUMBER() OVER (
                       PARTITION BY tag_id ORDER BY plays DESC, artwork_url
                   ) AS cover_rank
            FROM (
                SELECT applied.tag_id, metadata.artwork_url,
                       MAX(metadata.total_plays) AS plays
                FROM user_tags_applied AS applied
                JOIN metadata_song_tags_applied AS metadata
                    ON metadata.song_id = applied.song_id
                WHERE applied.user_id = $1
                  AND metadata.artwork_url IS NOT NULL
                  AND metadata.artwork_url <> ''
                GROUP BY applied.tag_id, metadata.artwork_url
            ) AS covers
        ) AS ranked
        WHERE cover_rank <= $2
        ORDER BY tag_id, cover_rank
        "#,
        [user_id.into(), TAG_COVER_COUNT.into()],
    )
}

pub async fn get_user_tags_metadata(
    db: &DatabaseConnection,
    user_id: Uuid,
) -> Result<HashMap<i64, TagMetadata>, CadenzaError> {
    let tag_usage_counts = tags::Entity::find()
        .join_rev(
            JoinType::LeftJoin,
            user_tags_applied::Entity::belongs_to(tags::Entity)
                .from(user_tags_applied::Column::TagId)
                .to(tags::Column::TagId)
                .into(),
        )
        .select_only()
        .column(tags::Column::TagId)
        .column_as(user_tags_applied::Column::SongId.count(), "count")
        .filter(tags::Column::UserId.eq(user_id))
        .group_by(tags::Column::TagId)
        .into_model::<TagCount>()
        .all(db)
        .await?;
    let covers = TagCover::find_by_statement(tag_covers_statement(user_id))
        .all(db)
        .await?;

    let mut res = HashMap::new();
    for TagCount { tag_id, count } in tag_usage_counts {
        res.insert(
            tag_id,
            TagMetadata {
                count: count.unwrap_or(0) as usize,
                cover_urls: Vec::new(),
            },
        );
    }
    // already in rank order, and only for tags the user has applied, which are theirs
    for TagCover {
        tag_id,
        artwork_url,
    } in covers
    {
        if let Some(metadata) = res.get_mut(&tag_id) {
            metadata.cover_urls.push(artwork_url);
        }
    }

    Ok(res)
}

/// Returns each tag on the song paired with the value it was applied with.
/// The value is always `None` for basic tags.
pub async fn get_user_tags_on_song(
    db: &DatabaseConnection,
    user_id: Uuid,
    song_id: &str,
) -> Result<Vec<(tags::Model, Option<String>)>, CadenzaError> {
    let tags_with_applications = tags::Entity::find()
        .find_also_related(user_tags_applied::Entity)
        .filter(tags::Column::UserId.eq(user_id))
        .filter(user_tags_applied::Column::SongId.eq(song_id))
        .filter(user_tags_applied::Column::UserId.eq(user_id))
        .all(db)
        .await?;

    Ok(tags_with_applications
        .into_iter()
        .map(|(tag, applied)| (tag, applied.and_then(|applied| applied.value)))
        .collect())
}

/// Same as `get_user_tags_on_song`, for many songs at once, so each tag comes
/// back paired with the value it was applied with. Every requested song gets an
/// entry, so songs with no tags come back as an empty list.
pub async fn get_user_tags_on_songs(
    db: &DatabaseConnection,
    user_id: Uuid,
    song_ids: &[String],
) -> Result<HashMap<String, Vec<(tags::Model, Option<String>)>>, CadenzaError> {
    let mut tags_by_song: HashMap<String, Vec<(tags::Model, Option<String>)>> = song_ids
        .iter()
        .map(|song_id| (song_id.clone(), Vec::new()))
        .collect();

    if tags_by_song.is_empty() {
        return Ok(tags_by_song);
    }

    let applied = user_tags_applied::Entity::find()
        .filter(user_tags_applied::Column::UserId.eq(user_id))
        .filter(user_tags_applied::Column::SongId.is_in(song_ids.iter().map(String::as_str)))
        .find_also_related(tags::Entity)
        .filter(tags::Column::UserId.eq(user_id))
        .all(db)
        .await?;

    for (applied_tag, tag) in applied {
        let Some(tag) = tag else { continue };
        let user_tags_applied::Model { song_id, value, .. } = applied_tag;
        tags_by_song.entry(song_id).or_default().push((tag, value));
    }

    Ok(tags_by_song)
}

/// Returns the requested songs that have no `default_tags_generation` row at all,
/// preserving input order.
///
/// A song someone else is generating for right now has an `in_flight` row, and is left
/// out here just like a finished one, so two readers of the same new song do not both
/// pay the generator for it.
///
/// This asks `default_tags_generation` rather than `default_tags_applied`, so a song the
/// generator legitimately produced no tags for still counts as generated, and a song
/// whose only default tag was later taken off is not generated a second time.
pub async fn get_songs_without_generated_default_tags(
    db: &DatabaseConnection,
    song_ids: &[String],
) -> Result<Vec<String>, CadenzaError> {
    if song_ids.is_empty() {
        return Ok(Vec::new());
    }

    let already_claimed: HashSet<String> = default_tags_generation::Entity::find()
        .filter(default_tags_generation::Column::SongId.is_in(song_ids.iter().map(String::as_str)))
        .select_only()
        .column(default_tags_generation::Column::SongId)
        .into_tuple::<String>()
        .all(db)
        .await?
        .into_iter()
        .collect();

    Ok(song_ids
        .iter()
        .filter(|song_id| !already_claimed.contains(*song_id))
        .cloned()
        .collect())
}

/// Claims songs for default tag generation by writing an `in_flight` row for each,
/// so nothing else starts generating for them while this attempt runs.
///
/// A song that already has a row keeps the status it has, which means a concurrent
/// attempt that already finished is not dragged back to `in_flight`.
pub async fn start_default_tag_generation(
    db: &DatabaseConnection,
    song_ids: &[String],
) -> Result<(), CadenzaError> {
    if song_ids.is_empty() {
        return Ok(());
    }

    let rows = song_ids
        .iter()
        .map(|song_id| default_tags_generation::ActiveModel {
            song_id: Set(song_id.clone()),
            status: Set(TagGenStatus::InFlight),
        });

    default_tags_generation::Entity::insert_many(rows)
        .on_conflict(
            OnConflict::column(default_tags_generation::Column::SongId)
                .do_nothing()
                .to_owned(),
        )
        .exec_without_returning(db)
        .await?;

    Ok(())
}

/// Marks a claimed song's generation `done`, so it never runs for that song again.
/// A row means the attempt finished, not that it produced any tags.
pub async fn finish_default_tag_generation(
    db: &DatabaseConnection,
    song_ids: &[String],
) -> Result<(), CadenzaError> {
    if song_ids.is_empty() {
        return Ok(());
    }

    default_tags_generation::Entity::update_many()
        // as_enum so the bind is cast to tag_gen_status. col_expr does not apply the
        // column's save_as, and postgres will not take a bare text value for an enum
        .col_expr(
            default_tags_generation::Column::Status,
            ActiveEnum::as_enum(&TagGenStatus::Done),
        )
        .filter(default_tags_generation::Column::SongId.is_in(song_ids.iter().map(String::as_str)))
        .exec(db)
        .await?;

    Ok(())
}

/// Drops the claim on songs whose generation failed, so a later read tries them
/// again rather than leaving them behind an `in_flight` row forever.
///
/// Deletes by song id alone, so a finished row written by a concurrent attempt goes
/// with it. That costs one regeneration rather than risking a song with no tags.
pub async fn clear_default_tag_generation(
    db: &DatabaseConnection,
    song_ids: &[String],
) -> Result<(), CadenzaError> {
    if song_ids.is_empty() {
        return Ok(());
    }

    default_tags_generation::Entity::delete_many()
        .filter(default_tags_generation::Column::SongId.is_in(song_ids.iter().map(String::as_str)))
        .exec(db)
        .await?;

    Ok(())
}

/// Deletes every `in_flight` claim, so songs a stopped server claimed and never settled are
/// generated again. Run once at startup. Assumes one server generates; a second one starting
/// would drop the first one's live claims, which costs a duplicate generation and nothing else.
pub async fn clear_in_flight_default_tag_generation(
    db: &DatabaseConnection,
) -> Result<u64, CadenzaError> {
    let res = default_tags_generation::Entity::delete_many()
        .filter(default_tags_generation::Column::Status.eq(TagGenStatus::InFlight))
        .exec(db)
        .await?;
    Ok(res.rows_affected)
}

pub async fn get_songs_with_user_tag(
    db: &DatabaseConnection,
    user_id: Uuid,
    tag_id: i64,
) -> Result<Vec<String>, CadenzaError> {
    let song_ids: Vec<String> = user_tags_applied::Entity::find()
        .filter(user_tags_applied::Column::TagId.eq(tag_id))
        .filter(user_tags_applied::Column::UserId.eq(user_id))
        .select_only()
        .column(user_tags_applied::Column::SongId)
        .into_tuple()
        .all(db)
        .await?;

    Ok(song_ids)
}

pub async fn new_user_tag(
    db: DatabaseConnection,
    user_id: Uuid,
    name: String,
    color: String,
    tag_type: TagType,
) -> Result<i64, CadenzaError> {
    let txn = db.begin().await?;
    lock_user_tag_names(&txn, user_id).await?;
    let user_tags = get_all_user_tags(&txn, user_id).await?;
    if user_tags
        .iter()
        .any(|tag| normalize_tag_name(&tag.name) == normalize_tag_name(&name))
    {
        return Err(CadenzaError::TagNameAlreadyTaken);
    }

    let new_tag = tags::ActiveModel {
        tag_id: NotSet,
        user_id: Set(Some(user_id)),
        name: Set(name),
        color: Set(color),
        r#type: Set(tag_type),
        is_activity: Set(false),
    };
    let new_tag = new_tag.insert(&txn).await?;
    txn.commit().await?;

    Ok(new_tag.tag_id)
}

/// Changes the editable fields on one of the user's tags and returns it.
pub async fn update_user_tag(
    db: DatabaseConnection,
    user_id: Uuid,
    tag_id: i64,
    name: Option<String>,
    color: Option<String>,
) -> Result<tags::Model, CadenzaError> {
    let txn = db.begin().await?;
    if name.is_some() {
        lock_user_tag_names(&txn, user_id).await?;
    }
    let tag = if name.is_some() {
        // Lock this user's current tag namespace until the update commits. This
        // serializes concurrent renames without a schema migration, so a waiter
        // checks the names again after the first rename becomes visible.
        let user_tags = owned_tags_for_update_select(user_id).all(&txn).await?;
        let tag = user_tags
            .iter()
            .find(|tag| tag.tag_id == tag_id)
            .cloned()
            .ok_or(CadenzaError::NotFound)?;

        if matches_another_tag_name(
            tag_id,
            name.as_deref().unwrap_or_default(),
            user_tags
                .iter()
                .map(|other_tag| (other_tag.tag_id, other_tag.name.as_str())),
        ) {
            return Err(CadenzaError::TagNameAlreadyTaken);
        }
        tag
    } else {
        get_owned_tag(&txn, user_id, tag_id).await?
    };
    let mut tag: tags::ActiveModel = tag.into();

    if let Some(name) = name {
        tag.name = Set(name);
    }
    if let Some(color) = color {
        tag.color = Set(color);
    }

    let tag = tag.update(&txn).await?;
    txn.commit().await?;
    Ok(tag)
}

/**
 * Serializes user-tag name creation and renaming for one user. This closes the
 * insert/rename gap that row locks alone cannot cover, including a user with no
 * tag rows yet. It remains an application convention rather than a database
 * invariant, so a unique normalized-name constraint is still the durable fix.
 */
async fn lock_user_tag_names(db: &impl ConnectionTrait, user_id: Uuid) -> Result<(), CadenzaError> {
    db.execute_raw(lock_user_tag_names_statement(user_id))
        .await?;
    Ok(())
}

fn lock_user_tag_names_statement(user_id: Uuid) -> Statement {
    Statement::from_sql_and_values(
        DbBackend::Postgres,
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [user_id.to_string().into()],
    )
}

/** Locks a user's tags in stable order for a transaction that changes a name. */
fn owned_tags_for_update_select(user_id: Uuid) -> Select<tags::Entity> {
    tags::Entity::find()
        .filter(tags::Column::UserId.eq(user_id))
        .order_by_asc(tags::Column::TagId)
        .lock(LockType::Update)
}

/** Whether `name` has the normalized name of another tag owned by this user. */
fn matches_another_tag_name<'a>(
    tag_id: i64,
    name: &str,
    tags: impl IntoIterator<Item = (i64, &'a str)>,
) -> bool {
    let normalized_name = normalize_tag_name(name);
    tags.into_iter().any(|(other_tag_id, other_name)| {
        other_tag_id != tag_id && normalize_tag_name(other_name) == normalized_name
    })
}

pub async fn delete_user_tag(
    db: DatabaseConnection,
    user_id: Uuid,
    tag_id: i64,
) -> Result<(), CadenzaError> {
    let tag = tags::Entity::find_by_id(tag_id)
        .filter(tags::Column::UserId.eq(user_id))
        .one(&db)
        .await?;

    if let Some(tag) = tag {
        tag.delete(&db).await?;
    }

    Ok(())
}

/// Puts one of the user's tags on a song and counts an apply for its name, which
/// can make the name a default tag there (see [`count_tag_applied`]).
pub async fn apply_user_tag(
    db: DatabaseConnection,
    user_id: Uuid,
    song_id: String,
    tag_id: i64,
    value: Option<String>,
) -> Result<(), CadenzaError> {
    let tag = get_owned_tag(&db, user_id, tag_id).await?;
    let value = canonicalize_tag_value(&tag.r#type, value)?;
    let txn = db.begin().await?;

    let new_tag_relation = user_tags_applied::ActiveModel {
        user_id: Set(user_id),
        song_id: Set(song_id.clone()),
        tag_id: Set(tag_id),
        value: Set(value),
    };
    new_tag_relation.insert(&txn).await?;

    // the insert above would have failed if the tag was already on the song, so
    // this request is the one that put it there, and its name gets an apply
    let recorded = count_tag_applied(&txn, user_id, &song_id, &tag).await?;

    txn.commit().await?;

    // log the count only once it is committed
    recorded.log();
    Ok(())
}

/// Sets (or, with `None`, clears) the value of a tag already applied to a song.
pub async fn set_user_tag_value(
    db: DatabaseConnection,
    user_id: Uuid,
    song_id: String,
    tag_id: i64,
    value: Option<String>,
) -> Result<(), CadenzaError> {
    let tag = get_owned_tag(&db, user_id, tag_id).await?;
    let value = canonicalize_tag_value(&tag.r#type, value)?;

    let applied_tag = user_tags_applied::Entity::find()
        .filter(user_tags_applied::Column::SongId.eq(song_id))
        .filter(user_tags_applied::Column::UserId.eq(user_id))
        .filter(user_tags_applied::Column::TagId.eq(tag_id))
        .one(&db)
        .await?
        .ok_or(CadenzaError::NotFound)?;

    let mut applied_tag: user_tags_applied::ActiveModel = applied_tag.into();
    applied_tag.value = Set(value);
    applied_tag.update(&db).await?;

    Ok(())
}

/// Takes one of the user's tags off a song, and takes their apply of the tag's
/// name on the song back off its count (see [`count_tag_unapplied`]). No-ops if
/// the tag isn't on the song. `ActivityTagReadOnly` for an activity tag, whose
/// values only the api writes.
pub async fn unapply_user_tag(
    db: DatabaseConnection,
    user_id: Uuid,
    song_id: String,
    tag_id: i64,
) -> Result<(), CadenzaError> {
    let txn = db.begin().await?;

    // the tag on the song, along with the tag itself for its name
    let applied = user_tags_applied::Entity::find()
        .filter(user_tags_applied::Column::SongId.eq(song_id.as_str()))
        .filter(user_tags_applied::Column::UserId.eq(user_id))
        .filter(user_tags_applied::Column::TagId.eq(tag_id))
        .find_also_related(tags::Entity)
        .one(&txn)
        .await?;

    // activity tags are written by the api as the user listens, never by hand
    if let Some((_, Some(tag))) = &applied
        && tag.is_activity
    {
        return Err(CadenzaError::ActivityTagReadOnly);
    }

    // the count this request took off, if it is the one that removed the tag
    let mut recorded = None;
    if let Some((applied_tag, tag)) = applied {
        // a racing request may have removed it first, so only count if this delete did
        let deleted = applied_tag.delete(&txn).await?;
        if let (1.., Some(tag)) = (deleted.rows_affected, tag) {
            recorded = Some(count_tag_unapplied(&txn, user_id, &song_id, &tag.name).await?);
        }
    }

    txn.commit().await?;

    // log the count only once it is committed
    if let Some(recorded) = recorded {
        recorded.log();
    }
    Ok(())
}

/// Applies every requested user tag to every requested song in one transaction.
/// Existing relations are left alone, including any attribute values they hold.
pub async fn apply_user_tags_to_songs(
    db: &DatabaseConnection,
    user_id: Uuid,
    song_ids: &[String],
    tag_ids: &[i64],
) -> Result<(), CadenzaError> {
    if song_ids.is_empty() || tag_ids.is_empty() {
        return Ok(());
    }

    // Keep lock acquisition and generated SQL deterministic. Apart from making
    // this easier to inspect, a stable order lowers the chance that two large
    // overlapping edits deadlock each other.
    let mut song_ids: Vec<String> = song_ids
        .iter()
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    song_ids.sort_unstable();
    let mut tag_ids: Vec<i64> = tag_ids
        .iter()
        .copied()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    tag_ids.sort_unstable();
    let txn = db.begin().await?;
    let owned_tags = tags::Entity::find()
        .filter(tags::Column::UserId.eq(user_id))
        .filter(tags::Column::TagId.is_in(tag_ids.iter().copied()))
        .all(&txn)
        .await?;
    if owned_tags.len() != tag_ids.len() {
        return Err(CadenzaError::NotFound);
    }
    let tags_by_id: HashMap<i64, tags::Model> = owned_tags
        .into_iter()
        .map(|tag| (tag.tag_id, tag))
        .collect();
    let relations = song_ids.iter().flat_map(|song_id| {
        tag_ids.iter().map(|tag_id| user_tags_applied::ActiveModel {
            user_id: Set(user_id),
            song_id: Set(song_id.clone()),
            tag_id: Set(*tag_id),
            value: Set(None),
        })
    });
    // The unique relation is the source of truth. ON CONFLICT makes concurrent
    // requests idempotent, and RETURNING tells us exactly which applies this
    // transaction owns and should count.
    let inserted = user_tags_applied::Entity::insert_many(relations)
        .on_conflict(
            OnConflict::columns([
                user_tags_applied::Column::SongId,
                user_tags_applied::Column::UserId,
                user_tags_applied::Column::TagId,
            ])
            .do_nothing()
            .to_owned(),
        )
        .exec_with_returning(&txn)
        .await?;
    let activity_changes = inserted
        .into_iter()
        .map(|relation| {
            let tag = &tags_by_id[&relation.tag_id];
            (relation.song_id, tag.name.clone(), tag.color.clone())
        })
        .collect();
    let recorded = count_tags_applied(&txn, user_id, activity_changes).await?;

    txn.commit().await?;
    for activity in recorded {
        activity.log();
    }
    Ok(())
}

/// Removes every requested user tag from every requested song in one transaction.
/// Missing relations are no-ops.
pub async fn unapply_user_tags_from_songs(
    db: &DatabaseConnection,
    user_id: Uuid,
    song_ids: &[String],
    tag_ids: &[i64],
) -> Result<(), CadenzaError> {
    if song_ids.is_empty() || tag_ids.is_empty() {
        return Ok(());
    }

    let mut song_ids: Vec<String> = song_ids
        .iter()
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    song_ids.sort_unstable();
    let mut tag_ids: Vec<i64> = tag_ids
        .iter()
        .copied()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    tag_ids.sort_unstable();
    let txn = db.begin().await?;
    let owned_tags = tags::Entity::find()
        .filter(tags::Column::UserId.eq(user_id))
        .filter(tags::Column::TagId.is_in(tag_ids.iter().copied()))
        .all(&txn)
        .await?;
    if owned_tags.len() != tag_ids.len() {
        return Err(CadenzaError::NotFound);
    }
    let tags_by_id: HashMap<i64, tags::Model> = owned_tags
        .into_iter()
        .map(|tag| (tag.tag_id, tag))
        .collect();
    // DELETE ... RETURNING avoids the read/delete race and turns one query per
    // relation into one statement. Only rows removed by this transaction are
    // counted below.
    let removed = user_tags_applied::Entity::delete_many()
        .filter(user_tags_applied::Column::UserId.eq(user_id))
        .filter(user_tags_applied::Column::SongId.is_in(song_ids.iter().cloned()))
        .filter(user_tags_applied::Column::TagId.is_in(tag_ids.iter().copied()))
        .exec_with_returning(&txn)
        .await?;
    let activity_changes = removed
        .into_iter()
        .map(|relation| (relation.song_id, tags_by_id[&relation.tag_id].name.clone()))
        .collect();
    let recorded = count_tags_unapplied(&txn, user_id, activity_changes).await?;

    txn.commit().await?;
    for activity in recorded {
        activity.log();
    }
    Ok(())
}

/// Removes one of the song's suggested tags for this user: remembers it in
/// `default_tags_removed` and counts a remove for the tag's name (see
/// [`count_tag_removed`]).
///
/// The default tag itself stays on the song, for this user and everyone else.
/// Only the user's first removal of it counts, so nobody can run the count up.
/// `NotFound` if the tag is not one of the song's default tags.
pub async fn remove_default_tag_from_song(
    db: DatabaseConnection,
    user_id: Uuid,
    song_id: String,
    tag_id: i64,
) -> Result<(), CadenzaError> {
    let txn = db.begin().await?;

    // the tag has to be a default tag on the song, and it carries the name the
    // counts are keyed on
    let (_, tag) = default_tags_applied::Entity::find_by_id((song_id.clone(), tag_id))
        .find_also_related(tags::Entity)
        .filter(tags::Column::UserId.is_null())
        .filter(tags::Column::IsActivity.eq(false))
        .one(&txn)
        .await?
        .ok_or(CadenzaError::NotFound)?;
    let tag = tag.ok_or(CadenzaError::NotFound)?;

    let removal = default_tags_removed::ActiveModel {
        user_id: Set(user_id),
        tag_id: Set(tag_id),
        song_id: Set(song_id.clone()),
    };
    let removals = default_tags_removed::Entity::insert(removal)
        .on_conflict(
            OnConflict::columns([
                default_tags_removed::Column::UserId,
                default_tags_removed::Column::TagId,
                default_tags_removed::Column::SongId,
            ])
            .do_nothing()
            .to_owned(),
        )
        .exec_without_returning(&txn)
        .await?;

    // a removal the user had already made inserts nothing, so it stays counted
    // once
    let recorded = match removals {
        1.. => Some(count_tag_removed(&txn, user_id, &song_id, &tag.name).await?),
        0 => None,
    };

    txn.commit().await?;

    // log the count only once it is committed
    if let Some(recorded) = recorded {
        recorded.log();
    }
    Ok(())
}

/// Puts the default tag with the given name on the song, creating that default
/// tag with the given color if there isn't one. Only touches default tags, so
/// it is not copied to users. Songs that already have it are left alone.
pub async fn add_default_tag_to_song(
    db: &impl ConnectionTrait,
    song_id: &str,
    name: &str,
    color: &str,
) -> Result<(), CadenzaError> {
    // reuse the default tag with this name, the oldest if there are several
    let existing = tags::Entity::find()
        .filter(tags::Column::UserId.is_null())
        .filter(tags::Column::IsActivity.eq(false))
        .filter(tags::Column::Name.eq(name))
        .order_by_asc(tags::Column::TagId)
        .one(db)
        .await?;

    // or create it
    let tag_id = match existing {
        Some(tag) => tag.tag_id,
        None => {
            let created = tags::ActiveModel {
                tag_id: NotSet,
                user_id: Set(None),
                name: Set(name.to_owned()),
                color: Set(color.to_owned()),
                r#type: NotSet,
                is_activity: Set(false),
            }
            .insert(db)
            .await?;
            created.tag_id
        }
    };

    default_tags_applied::Entity::insert(default_tags_applied::ActiveModel {
        song_id: Set(song_id.to_owned()),
        tag_id: Set(tag_id),
    })
    .on_conflict(
        OnConflict::columns([
            default_tags_applied::Column::SongId,
            default_tags_applied::Column::TagId,
        ])
        .do_nothing()
        .to_owned(),
    )
    .exec_without_returning(db)
    .await?;

    Ok(())
}

/// The default tags on the given songs, paired with the tag itself, minus the
/// ones `user_id` removed.
///
/// The removals are a left join kept to this user plus an `IS NULL` check, so a
/// row that found no removal of theirs survives and one that found theirs is
/// dropped. Another user's removal never hides the tag.
fn default_tags_on_songs_query(
    user_id: Uuid,
    song_ids: &[String],
) -> SelectTwo<default_tags_applied::Entity, tags::Entity> {
    default_tags_applied::Entity::find()
        .filter(default_tags_applied::Column::SongId.is_in(song_ids))
        .join(
            JoinType::LeftJoin,
            default_tags_applied::Relation::DefaultTagsRemoved
                .def()
                .on_condition(move |_applied, removed| {
                    Expr::col((removed, default_tags_removed::Column::UserId))
                        .eq(user_id)
                        .into_condition()
                }),
        )
        .filter(default_tags_removed::Column::UserId.is_null())
        .find_also_related(tags::Entity)
        .filter(tags::Column::UserId.is_null())
        .filter(tags::Column::IsActivity.eq(false))
}

/// Returns the default tags on each given song as this user sees them, keyed by
/// song id. Default tags the user removed are left out, and so are songs with
/// none left.
///
/// Removals are per user, so this is not what the song has for everyone, and it is not
/// what decides whether a song still needs generating.
/// `get_songs_without_generated_default_tags` answers that.
pub async fn get_default_tags_on_songs(
    db: &impl ConnectionTrait,
    user_id: Uuid,
    song_ids: &[String],
) -> Result<HashMap<String, Vec<tags::Model>>, CadenzaError> {
    // no songs, so nothing to look up
    if song_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let applied = default_tags_on_songs_query(user_id, song_ids)
        .all(db)
        .await?;

    let mut res: HashMap<String, Vec<tags::Model>> = HashMap::new();
    for (applied, tag) in applied {
        if let Some(tag) = tag {
            res.entry(applied.song_id).or_default().push(tag);
        }
    }

    Ok(res)
}

/// The shared default tags on each of `song_ids`, as name and color, keyed by
/// song id. A song with none is left out. A user's removal does not hide a
/// tag. Activity tags are left out. Order within a song is whatever the
/// database returns.
pub async fn shared_default_tag_labels(
    db: &impl ConnectionTrait,
    song_ids: &[String],
) -> Result<HashMap<String, Vec<(String, String)>>, CadenzaError> {
    if song_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = default_tags_applied::Entity::find()
        .filter(default_tags_applied::Column::SongId.is_in(song_ids.iter().cloned()))
        .find_also_related(tags::Entity)
        .filter(tags::Column::UserId.is_null())
        .filter(tags::Column::IsActivity.eq(false))
        .all(db)
        .await?;
    let mut labels: HashMap<String, Vec<(String, String)>> = HashMap::new();
    for (applied, tag) in rows {
        if let Some(tag) = tag {
            labels
                .entry(applied.song_id)
                .or_default()
                .push((tag.name, tag.color));
        }
    }
    Ok(labels)
}

/// replaces the default tags on each given song with the given tags,
/// creating tags that don't exist yet. returns the applied tags per song id.
pub async fn set_default_tags_on_songs(
    db: &DatabaseConnection,
    song_to_tags: HashMap<String, Vec<TagSpecs>>,
) -> Result<HashMap<String, Vec<tags::Model>>, CadenzaError> {
    let song_ids: Vec<&String> = song_to_tags.keys().collect();
    let new_tags: HashMap<&str, &TagSpecs> = song_to_tags
        .values()
        .flatten()
        .map(|tag| (tag.name.as_str(), tag))
        .collect();

    let mut name_to_tag: HashMap<&str, tags::Model> = tags::Entity::find()
        .filter(tags::Column::UserId.is_null())
        .filter(tags::Column::IsActivity.eq(false))
        .filter(tags::Column::Name.is_in(new_tags.keys().copied()))
        .all(db)
        .await?
        .into_iter()
        .filter_map(|tag| Some((*new_tags.get_key_value(tag.name.as_str())?.0, tag)))
        .collect();

    for (name, new_tag) in new_tags {
        if name_to_tag.contains_key(name) {
            continue;
        }

        let created = tags::ActiveModel {
            tag_id: NotSet,
            user_id: Set(None),
            name: Set(new_tag.name.clone()),
            color: Set(new_tag.color.clone()),
            r#type: NotSet,
            is_activity: Set(false),
        }
        .insert(db)
        .await?;

        name_to_tag.insert(name, created);
    }

    default_tags_applied::Entity::delete_many()
        .filter(default_tags_applied::Column::SongId.is_in(song_ids))
        .exec(db)
        .await?;

    let res: HashMap<String, Vec<tags::Model>> = song_to_tags
        .iter()
        .map(|(song_id, tags)| {
            let tags = tags
                .iter()
                .filter_map(|tag| name_to_tag.get(tag.name.as_str()).cloned())
                .collect();
            (song_id.clone(), tags)
        })
        .collect();

    let new_relations = res.iter().flat_map(|(song_id, tags)| {
        tags.iter().map(|tag| default_tags_applied::ActiveModel {
            song_id: Set(song_id.clone()),
            tag_id: Set(tag.tag_id),
        })
    });

    default_tags_applied::Entity::insert_many(new_relations)
        .on_conflict(
            OnConflict::columns([
                default_tags_applied::Column::SongId,
                default_tags_applied::Column::TagId,
            ])
            .do_nothing()
            .to_owned(),
        )
        .exec_without_returning(db)
        .await?;

    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::QueryTrait;

    /// The user id and the cover count are bound, not pasted into the SQL, and the covers
    /// only come from this user's applications.
    #[test]
    fn tag_covers_bind_the_user_and_the_count() {
        let user_id = Uuid::new_v4();
        let statement = tag_covers_statement(user_id);
        assert!(statement.sql.contains("applied.user_id = $1"));
        assert!(statement.sql.contains("cover_rank <= $2"));
        assert!(!statement.sql.contains(&user_id.to_string()));
        let values = statement.values.expect("bound values").0;
        assert_eq!(values.len(), 2);
    }

    /// The removal join has to carry the user id, and the `IS NULL` is what drops
    /// the rows it matched. Without the user id on the join a removal would hide
    /// the tag from everyone; without the `IS NULL` it would hide it from nobody.
    #[test]
    fn default_tag_read_leaves_out_this_users_removals() {
        let statement = default_tags_on_songs_query(Uuid::nil(), &["song".to_owned()])
            .build(sea_orm::DatabaseBackend::Postgres);

        assert!(
            statement.sql.contains(concat!(
                r#"LEFT JOIN "default_tags_removed" ON "#,
                r#""default_tags_applied"."tag_id" = "default_tags_removed"."tag_id" AND "#,
                r#""default_tags_applied"."song_id" = "default_tags_removed"."song_id" AND "#,
                r#""default_tags_removed"."user_id" = $1"#,
            )),
            "{}",
            statement.sql
        );
        assert!(
            statement
                .sql
                .contains(r#""default_tags_removed"."user_id" IS NULL"#),
            "{}",
            statement.sql
        );
    }

    fn search_sql(search: &str) -> String {
        default_tag_search_query(search, 5)
            .build(sea_orm::DatabaseBackend::Postgres)
            .sql
    }

    /// `cust_with_values` has to bind the search rather than inline it, or a
    /// quote typed into the search box would break the statement. The `$1` in
    /// the snippet is local to it; the builder renumbers every value globally.
    #[test]
    fn default_tag_search_binds_the_search_text() {
        let statement =
            default_tag_search_query("o'brien", 5).build(sea_orm::DatabaseBackend::Postgres);

        assert!(
            statement
                .sql
                .contains("strpos(lower(tags.name), lower($1)) > 0"),
            "{}",
            statement.sql
        );
        assert!(!statement.sql.contains("o'brien"), "{}", statement.sql);
        assert_eq!(
            statement.values.as_ref().unwrap().0[0],
            sea_query::Value::from("o'brien")
        );
    }

    #[test]
    fn a_blank_search_drops_the_name_filter_entirely() {
        assert!(
            !search_sql("   ").contains("strpos"),
            "{}",
            search_sql("   ")
        );
        assert!(
            search_sql("rock").contains("strpos"),
            "{}",
            search_sql("rock")
        );
    }

    #[test]
    fn another_owned_tag_with_the_same_normalized_name_is_taken() {
        assert!(matches_another_tag_name(
            7,
            "  Alt   Rock ",
            [(7, "alt rock"), (8, "ALT ROCK"), (9, "jazz")],
        ));
        assert!(!matches_another_tag_name(
            7,
            "alt rock",
            [(7, "ALT ROCK"), (8, "jazz")],
        ));
    }

    #[test]
    fn rename_locks_all_of_the_users_tags_in_stable_order() {
        let sql = owned_tags_for_update_select(Uuid::nil())
            .build(sea_orm::DbBackend::Postgres)
            .to_string();

        assert!(
            sql.ends_with(
                r#"WHERE "tags"."user_id" = '00000000-0000-0000-0000-000000000000' ORDER BY "tags"."tag_id" ASC FOR UPDATE"#
            ),
            "{sql}"
        );
    }

    #[test]
    fn tag_name_writes_share_a_per_user_transaction_lock() {
        let statement = lock_user_tag_names_statement(Uuid::nil());

        assert_eq!(
            statement.sql,
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))"
        );
        assert_eq!(
            statement.values.unwrap().0,
            [sea_query::Value::from(Uuid::nil().to_string())]
        );
    }

    #[test]
    fn one_tag_read_is_scoped_to_its_owner() {
        let sql = user_tag_select(Uuid::nil(), 42)
            .build(sea_orm::DbBackend::Postgres)
            .to_string();

        assert!(
            sql.ends_with(
                r#"WHERE "tags"."tag_id" = 42 AND "tags"."user_id" = '00000000-0000-0000-0000-000000000000'"#
            ),
            "{sql}"
        );
    }

    /// Ordering by popularity is a left join plus a group by, which is easy to
    /// get subtly wrong: an inner join would drop a tag applied to no songs,
    /// and counting the joined tag id instead of the song id would count that
    /// tag as 1 rather than 0.
    ///
    /// Asserted with a search in place as well as without, because the search is
    /// a `WHERE` conjunct on `tags.name`: it removes whole tags, so it must
    /// never reorder the ones it keeps.
    #[test]
    fn default_tag_search_orders_by_how_many_songs_carry_the_tag() {
        for search in ["", "at"] {
            let sql = search_sql(search);
            assert!(
                sql.contains(
                    r#"LEFT JOIN "default_tags_applied" ON "default_tags_applied"."tag_id" = "tags"."tag_id""#
                ),
                "{sql}"
            );
            assert!(sql.contains(r#"GROUP BY "tags"."tag_id""#), "{sql}");
            assert!(
                sql.contains(
                    r#"ORDER BY COUNT("default_tags_applied"."song_id") DESC, "tags"."name" ASC, "tags"."tag_id" ASC"#
                ),
                "{sql}"
            );
        }
    }
}
