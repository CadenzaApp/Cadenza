import type { MetadataKey } from "./query-json";

/** What kind of value a tag can hold. Basic tags hold no value at all. */
export type TagType =
    | "basic"
    | "text"
    | "datetime"
    | "date"
    | "duration"
    | "number"
    | "checkbox";

/**
 * One piece of a song's stored Apple Music metadata, from
 * `GET /songs/metadata-tags`. `key` is the key a metadata query filter takes,
 * and `type` says how to read `value`, the same as for an attribute tag.
 */
export type MetadataTag = {
    key: MetadataKey;
    type: TagType;
    value: string;
};

export type Tag = {
    id: number;
    name: string;
    color: string;
    type: TagType;
    /**
     * An activity tag, like "My Plays". Shared by every user, and its value on
     * a song is set by listening rather than by hand.
     */
    is_activity?: boolean;
};

/**
 * A tag as it appears on a song, carrying the value it was applied with.
 * Always null for basic tags, and null for an attribute tag applied without
 * a value.
 */
export type AppliedTag = Tag & {
    value: string | null;
};

export type TagMetadata = {
    count: number;
    /**
     * Up to 4 album covers from the tag's songs, the most played first, read
     * from the backend's stored song metadata rather than Apple. Empty when
     * none has stored artwork yet; missing from an older backend.
     */
    cover_urls?: string[];
};

/** What kind of thing the social feed tracks the user's interest in. */
export type InterestType = "artist" | "genre";

/**
 * How far to move the user's interest in one named artist or genre. A positive
 * `delta` raises it, a negative one lowers it.
 */
export type InterestScoreDelta = {
    name: string;
    itype: InterestType;
    delta: number;
};

/**
 * A song or artist attached to a social post. The wire only stores the
 * MusicKit catalog id; the client asks Apple whether that id is a song or
 * an artist.
 */
export type PostTopic =
    | {
          kind: "song";
          id: string;
          title: string;
          artistName?: string;
          artworkUrl?: string;
          /** Cover at hero size. The small card uses `artworkUrl`. */
          artworkUrlLarge?: string;
          artworkColor?: string;
          catalogId?: string;
          playbackId?: string;
          songDuration?: number;
          previewUrl?: string;
      }
    | {
          kind: "artist";
          id: string;
          name: string;
          artworkUrl?: string;
          artworkColor?: string;
          catalogId?: string;
          /** Apple's short note, when the catalog has one. */
          editorialNote?: string;
      };

/**
 * One social feed post as `/social/feed`, `/social/posts/user/:id`, and
 * `/social/posts/topic` return it. Author comes from `profile`; a missing
 * profile row shows username `"unknown"`. `author` is null on a spotlight
 * post, which has no user. `topic_mk_id` is the Apple Music
 * catalog id of an attached song or artist, or null. `tags` are decorative
 * labels on the post, separate from song tags.
 */
export type SocialPostTag = {
    tag_id: number;
    text: string;
    color: string;
};

export type SocialPost = {
    post_id: number;
    content: string;
    likes: number;
    /** Whether the signed-in user has liked it. */
    liked: boolean;
    /** RFC 3339 in UTC */
    created_at: string;
    /** RFC 3339 in UTC, or null when the author has not edited it. */
    edited_at: string | null;
    /** Null on a spotlight post. A missing profile row is username `"unknown"`. */
    author: {
        /** Auth user id; used to open their profile page. */
        user_id: string;
        username: string;
    } | null;
    /** Apple Music catalog id of the attached song or artist, or null. */
    topic_mk_id: string | null;
    /** The attached shared playlist, or null. Never set with `topic_mk_id`. */
    shared_playlist: PostSharedPlaylist | null;
    comment_count: number;
    /** Decorative labels, sorted by `tag_id`. Empty when the post has none. */
    tags: SocialPostTag[];
};

/**
 * A shared playlist on a post, as anyone who sees the post sees it.
 * `available` is false when the id matches no playlist. The name, counts,
 * and covers are then empty.
 */
export type PostSharedPlaylist = {
    playlist_id: number;
    name: string;
    song_count: number;
    member_count: number;
    /** The first four songs' catalog ids, for a cover mosaic. */
    cover_song_ids: string[];
    /** False when the playlist row is gone. The id stays on the post. */
    available: boolean;
};

/**
 * One comment on a post as `GET /social/posts/:id/comments` returns it.
 * Sorted most liked first.
 */
export type SocialComment = {
    comment_id: number;
    post_id: number;
    content: string;
    likes: number;
    /** Whether the signed-in user has liked it. */
    liked: boolean;
    /** RFC 3339 in UTC */
    created_at: string;
    /** RFC 3339 in UTC, or null when the author has not edited it. */
    edited_at: string | null;
    author: {
        user_id: string;
        username: string;
    };
};

/** One of a user's comments, from `GET /social/comments/user/:id`. */
export type SocialReply = SocialComment & {
    /** The post it answers. */
    post: {
        post_id: number;
        content: string;
        /** Null when the post is a spotlight and has no author. */
        author: {
            user_id: string;
            username: string;
        } | null;
    };
};

/** What happened. The phone picks a glyph from this. */
export type NotificationType =
    | "friend_req_received"
    | "friend_req_accepted"
    | "comment"
    | "session_join_request"
    | "session_join_accepted";

/**
 * Extra fields on a notification. A comment stores `post_id`. A friend
 * request stores `sender_id` and `resolution`. A session join request stores
 * those and `session_id`; being let in stores `session_id`.
 */
export type NotificationMetadata = {
    session_id?: string;
    sender_id?: string;
    resolution?: "accepted" | "ignored" | null;
    post_id?: number;
};

/**
 * One notification from `GET /social/notifications`.
 * Unread rows come first, newest first, then `notif_id` descending.
 */
export type SocialNotification = {
    notif_id: number;
    title: string;
    content: string;
    type: NotificationType;
    /** RFC 3339 in UTC */
    created_at: string;
    unread: boolean;
    metadata: NotificationMetadata;
};

/** One person from `GET /social/friends`. */
export type SocialPerson = {
    user_id: string;
    username: string;
};

/** One person from `GET /social/users`. `is_friend` is a completed friendship. */
export type UserSearchPerson = SocialPerson & {
    is_friend: boolean;
};

/** A completed friend from `GET /social/friends`. */
export type SocialFriend = SocialPerson & {
    /** Has the app open. False when they hide their now playing from friends. */
    online: boolean;
    /** The signed-in user's favorite. */
    favorite: boolean;
};

/**
 * Completed friends, favorites first, then online, then by username. Pending
 * requests in both directions, and the accounts the signed-in user blocked.
 */
export type Friendships = {
    incoming: SocialPerson[];
    outgoing: SocialPerson[];
    friends: SocialFriend[];
    blocked: SocialPerson[];
};

/** Public profile header from `GET /social/posts/user/:author_id`. */
export type SocialUserProfile = {
    user_id: string;
    username: string;
    bio: string;
    /** Completed rows in `friendships` for this user. */
    friend_count: number;
    /** The signed-in user already has a pending request to this user. */
    friend_request_sent: boolean;
    /** This user already has a pending request to the signed-in user. */
    friend_request_received: boolean;
    /** The signed-in user and this user have a completed friendship. */
    is_friend: boolean;
    /** The signed-in user marked this friend a favorite. */
    is_favorite: boolean;
    /** The signed-in user blocked this user. */
    blocked: boolean;
};
