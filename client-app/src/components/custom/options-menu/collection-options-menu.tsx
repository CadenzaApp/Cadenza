import type { MusicItem } from "@apple-musickit";
import { useState } from "react";

import { ModalPopup } from "@/components/custom/modal-popup";
import { MusicListActionButton } from "@/components/custom/music-list/music-list-action-button";
import type { MusicListAction } from "@/components/custom/music-list/types";
import {
    useCollectionFavoriteStatus,
    useCollectionInfo,
    type LibraryCollectionKind,
} from "@/lib/musickit-hooks";
import { usePlaybackCommands } from "@/lib/playback";
import { shareCollection } from "@/lib/share-track";
import { logHandledError } from "@/lib/log";
import { useMusicAccess } from "@/lib/use-music-access";

import { FavoriteShareRow } from "./favorite-share-row";
import { useToast } from "@/components/custom/toast";

type CollectionOptionsMenuProps = {
    kind: LibraryCollectionKind;
    collectionId: string;
    /** The collection's songs, for Play Next / Add to Queue. */
    tracks: MusicItem[];
    onClose: () => void;
};

/**
 * The album/playlist "..." menu: favorite + share for the collection itself,
 * then Play Next / Add to Queue against its songs.
 */
export function CollectionOptionsMenu({
    kind,
    collectionId,
    tracks,
    onClose,
}: CollectionOptionsMenuProps) {
    const {
        favoriteStatus,
        favoriteStatusLoading,
        favoriteStatusErr,
        setCollectionFavoriteStatus,
    } = useCollectionFavoriteStatus(kind, collectionId);
    const { collection, collectionLoading } = useCollectionInfo(
        kind,
        collectionId,
    );
    const [isUpdatingFavorite, setIsUpdatingFavorite] = useState(false);
    const { addToQueue, playNext } = usePlaybackCommands();

    const isFavorite = favoriteStatus?.isFavorite ?? false;
    const favoriteLabel =
        kind === "album" ? (isFavorite ? "Unfavorite" : "Favorite") : undefined;
    const canFavorite = useMusicAccess().can("favorites");
    const { showToast } = useToast();
    const title = kind === "playlist" ? "Playlist options" : "Album options";

    async function handleFavoriteToggle() {
        if (!favoriteStatus || isUpdatingFavorite) return;

        setIsUpdatingFavorite(true);
        try {
            await setCollectionFavoriteStatus(!favoriteStatus.isFavorite);
        } catch (error) {
            logHandledError("Unable to update Apple Music favorite", error);
            showToast(
                "Please check your Apple Music connection and try again.",
                "Couldn't Update Favorite",
                "error",
            );
        } finally {
            setIsUpdatingFavorite(false);
        }
    }

    const actions: MusicListAction<MusicItem[]>[] = [
        {
            id: "play-next",
            label: "Play next",
            icon: "play-skip-forward-outline",
            onPress: () => playNext(tracks),
        },
        {
            id: "add-to-queue",
            label: "Add to queue",
            icon: "list-outline",
            onPress: () => addToQueue(tracks),
        },
    ];

    return (
        <ModalPopup visible onClose={onClose} title={title}>
            {favoriteStatusErr ? (
                <FavoriteShareRow
                    target={tracks}
                    isFavorite={false}
                    favoriteLabel={favoriteLabel}
                    onToggleFavorite={() => undefined}
                    favoriteDisabled
                    onShare={() =>
                        collection && void shareCollection(collection)
                    }
                    shareDisabled={!collection}
                />
            ) : (
                <FavoriteShareRow
                    target={tracks}
                    isFavorite={isFavorite}
                    favoriteLabel={favoriteLabel}
                    onToggleFavorite={() => void handleFavoriteToggle()}
                    favoriteBusy={favoriteStatusLoading || isUpdatingFavorite}
                    // favorites live in the Apple Music library
                    favoriteDisabled={!canFavorite}
                    onShare={() =>
                        collection && void shareCollection(collection)
                    }
                    shareDisabled={collectionLoading || !collection?.shareUrl}
                />
            )}

            {actions.map((action) => (
                <MusicListActionButton
                    key={action.id}
                    action={action}
                    target={tracks}
                    onPress={() => {
                        onClose();
                        void Promise.resolve(action.onPress(tracks)).catch(
                            (error) => {
                                logHandledError(
                                    `Collection action failed: ${action.id}`,
                                    error,
                                );
                            },
                        );
                    }}
                    disabled={tracks.length === 0}
                />
            ))}
        </ModalPopup>
    );
}
