import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, useWindowDimensions } from "react-native";

import { ModalPopup } from "@/components/custom/modal-popup";
import { GlassConfirmDialog } from "@/components/ui/glass-confirm-dialog";
import { Text } from "@/components/ui/text";
import { useToast } from "@/components/custom/toast";
import {
    useLiveSessionWrites,
    type LiveSession,
} from "@/lib/routes/live-sessions";
import { useAppTheme } from "@/lib/theme";
import { useMusicAccess } from "@/lib/use-music-access";

import { OptionRow, useRunSessionWrite } from "./session-parts";
import { useShownLiveSession } from "./use-current-session";

function audioIcon(listening: boolean) {
    return listening ? "volume-high-outline" : "volume-mute-outline";
}

/**
 * The player's live button, where shuffle used to be: a radio icon labeled
 * Go live, or Live while in a session. Outside a live session
 * it opens the Go live sheet, which asks to turn what is playing into one. In
 * one it lights up and opens the session's menu: settings, listen mode,
 * leave, and end.
 */
export function LiveButton() {
    const session = useShownLiveSession();
    const fullPlayback = useMusicAccess().can("fullPlayback");
    const { brand, foreground } = useAppTheme().colors;
    const router = useRouter();
    const { showToast } = useToast();
    const [menuOpen, setMenuOpen] = useState(false);
    const guest = session !== null && session.my_role !== "host";
    const listening = session?.my_listen_mode === "synced";

    function press() {
        if (session) {
            setMenuOpen(true);
            return;
        }
        if (!fullPlayback) {
            showToast(
                "Hosting a session needs an Apple Music subscription.",
                "Live session",
            );
            return;
        }
        router.push("/live-session/new");
    }

    return (
        <>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                    session
                        ? `Live session ${session.name}, ${guest ? (listening ? "audio on, " : "audio off, ") : ""}options`
                        : "Start a live session"
                }
                onPress={press}
                className="h-12 min-w-12 items-center justify-center active:opacity-60"
            >
                <Ionicons
                    name={
                        guest
                            ? audioIcon(listening)
                            : session
                              ? "radio"
                              : "radio-outline"
                    }
                    size={22}
                    color={session ? brand : foreground}
                />
                {/* an icon alone did not say what it does */}
                <Text
                    className="text-[10px] font-semibold"
                    style={{ color: session ? brand : foreground }}
                >
                    {session ? "Live" : "Go live"}
                </Text>
            </Pressable>
            {session ? (
                <SessionMenu
                    session={session}
                    open={menuOpen}
                    onClose={() => setMenuOpen(false)}
                    onSettings={() => router.push("/live-session/new?edit=1")}
                />
            ) : null}
        </>
    );
}

/** Settings, listen mode, hand over, leave, and end, as the role allows. */
function SessionMenu({
    session,
    open,
    onClose,
    onSettings,
}: {
    session: LiveSession;
    open: boolean;
    onClose: () => void;
    onSettings: () => void;
}) {
    const fullPlayback = useMusicAccess().can("fullPlayback");
    const writes = useLiveSessionWrites(session.session_id);
    const { showToast } = useToast();
    const run = useRunSessionWrite();
    const isHost = session.my_role === "host";
    const { width } = useWindowDimensions();
    const { foreground } = useAppTheme().colors;
    const synced = session.my_listen_mode === "synced";
    const [confirm, setConfirm] = useState<"end" | "leave" | null>(null);
    const [busy, setBusy] = useState(false);

    /** Closes the menu, then runs `next`, so popups never stack. */
    const then = (next: () => void) => () => {
        onClose();
        next();
    };

    async function endOrLeave() {
        setBusy(true);
        try {
            if (confirm === "end") await writes.endSession();
            else await writes.leaveSession();
            setConfirm(null);
        } catch {
            showToast("Couldn't do that. Try again.", "Live session", "error");
        } finally {
            setBusy(false);
        }
    }

    return (
        <>
            <ModalPopup
                visible={open}
                onClose={onClose}
                title={session.name}
                contentStyle={{
                    width: "80.5%",
                    maxWidth: 460,
                    minWidth: Math.min(276, width - 32),
                }}
            >
                <Text className="px-3 pb-2 text-sm text-muted-foreground">
                    Hosted by {session.host.username}
                </Text>
                {isHost ? (
                    <>
                        <OptionRow
                            label="Session settings"
                            onPress={then(onSettings)}
                        />
                        {session.members.length > 1 ? (
                            <OptionRow
                                label="Leave and hand it over"
                                onPress={then(() => setConfirm("leave"))}
                            />
                        ) : null}
                        <OptionRow
                            label="End session"
                            destructive
                            onPress={then(() => setConfirm("end"))}
                        />
                    </>
                ) : (
                    <>
                        {synced || fullPlayback ? (
                            <OptionRow
                                icon={
                                    <Ionicons
                                        name={audioIcon(!synced)}
                                        size={20}
                                        color={foreground}
                                    />
                                }
                                label={
                                    synced
                                        ? "Stop playing on this phone"
                                        : "Play on this phone too"
                                }
                                onPress={then(
                                    () =>
                                        void run(
                                            () =>
                                                writes.setListenMode(
                                                    synced
                                                        ? "remote"
                                                        : "synced",
                                                ),
                                            "Couldn't switch.",
                                        ),
                                )}
                            />
                        ) : null}
                        <OptionRow
                            label="Leave session"
                            destructive
                            onPress={then(() => setConfirm("leave"))}
                        />
                    </>
                )}
            </ModalPopup>

            <GlassConfirmDialog
                open={confirm !== null}
                title={
                    confirm === "end"
                        ? "End the session for everyone?"
                        : "Leave the session?"
                }
                description={
                    confirm === "end"
                        ? "Everyone in it is let go, and its codes stop working."
                        : isHost
                          ? "Another member becomes the host, and the music moves to their phone."
                          : "Your own queue comes back."
                }
                confirmLabel={confirm === "end" ? "End" : "Leave"}
                pendingLabel={confirm === "end" ? "Ending..." : "Leaving..."}
                pending={busy}
                onOpenChange={(next) => {
                    if (!next) setConfirm(null);
                }}
                onConfirm={() => void endOrLeave()}
            />
        </>
    );
}
