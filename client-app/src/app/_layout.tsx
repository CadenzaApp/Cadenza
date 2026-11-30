import { AppThemeProvider, sheetScreenOptions } from "@/lib/theme";
import { useTheme } from "expo-router/react-navigation";
import { Stack } from "expo-router";
import AccountProvider from "@/lib/account";
import { AppleMusicProvider } from "@/lib/apple-music-auth";
import { SongInitProvider } from "@/lib/song-init";
import { ListeningEventProvider } from "@/lib/listening-events";
import { ListeningProvider } from "@/lib/routes/listening-provider";
import { LiveSessionRunner } from "@/features/live-session/live-session-runner";
import { PlaybackProvider } from "@/lib/playback";
import { ToastHost, ToastProvider } from "@/components/custom/toast";
import { AppleMusicSessionGuard } from "@/features/account/apple-music-session-guard";
import { SignOutHandler } from "@/features/onboarding/sign-out-handler";
import { InboxToasts } from "@/features/social/inbox-toasts";
import { PushNotifications } from "@/lib/push-notifications";
import { LibraryCategoriesProvider } from "@/features/library/library-categories";
import { BottomBarVisibilityProvider } from "@/lib/screen-overlay";
import { PortalHost } from "@rn-primitives/portal";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { MusicListPreferencesProvider } from "@/lib/music-list-preferences";
import { UserSettingsProvider } from "@/lib/routes/settings";
import { InterestPlayTracker } from "@/lib/interest-play-tracker";
import { InterestDecay } from "@/lib/interest-decay";
import { onErrorRetry } from "@/lib/swr-retry";
import { SWRConfig } from "swr";

import "../../global.css";

/**
 * App-wide SWR settings. Only the retry differs from SWR's defaults: a read
 * Apple refused for too many requests waits for the pause to end
 * (`swr-retry.ts`).
 */
const SWR_CONFIG = { onErrorRetry };

export default function RootLayout() {
    return (
        <GestureHandlerRootView style={{ flex: 1 }}>
            <SWRConfig value={SWR_CONFIG}>
                <AccountProvider>
                    <UserSettingsProvider>
                        <AppleMusicProvider>
                            <ToastProvider>
                                <SongInitProvider>
                                    <ListeningEventProvider>
                                        <ListeningProvider>
                                            <PlaybackProvider>
                                                <LiveSessionRunner />
                                                <AppThemeProvider>
                                                    <MusicListPreferencesProvider>
                                                        <BottomBarVisibilityProvider>
                                                            <LibraryCategoriesProvider>
                                                                <RootStack />
                                                                <SignOutHandler />
                                                                <InboxToasts />
                                                                <PushNotifications />
                                                                <AppleMusicSessionGuard />
                                                                <InterestPlayTracker />
                                                                <InterestDecay />
                                                                <ToastHost />
                                                                <PortalHost />
                                                            </LibraryCategoriesProvider>
                                                        </BottomBarVisibilityProvider>
                                                    </MusicListPreferencesProvider>
                                                </AppThemeProvider>
                                            </PlaybackProvider>
                                        </ListeningProvider>
                                    </ListeningEventProvider>
                                </SongInitProvider>
                            </ToastProvider>
                        </AppleMusicProvider>
                    </UserSettingsProvider>
                </AccountProvider>
            </SWRConfig>
        </GestureHandlerRootView>
    );
}

/** Every root route and how it is presented. Reads the theme the provider set. */
function RootStack() {
    const theme = useTheme();

    return (
        <Stack>
            <Stack.Screen
                name="(splashscreen)/index"
                options={{
                    headerShown: false,
                }}
            />
            <Stack.Screen
                name="(tabs)"
                options={{
                    headerShown: false,
                }}
            />
            <Stack.Screen
                name="admin"
                options={{
                    presentation: "fullScreenModal",
                    // The admin header owns swipe dismissal so chart scrubs cannot dismiss it.
                    gestureEnabled: false,
                    headerShown: false,
                }}
            />
            <Stack.Screen name="account" options={sheetScreenOptions(theme)} />
            <Stack.Screen
                name="assistant"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="assistant-activity"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="appearance"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="apple-music"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="listening-preferences"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen name="sharing" options={sheetScreenOptions(theme)} />
            <Stack.Screen name="privacy" options={sheetScreenOptions(theme)} />
            <Stack.Screen
                name="account-details"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="your-data"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="apple-music-limits"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen name="player" options={sheetScreenOptions(theme)} />
            <Stack.Screen
                name="auth/index"
                options={{
                    headerShown: false,
                    animation: "fade",
                    gestureEnabled: false,
                }}
            />
            <Stack.Screen
                name="auth/apple-music"
                options={{ headerShown: false, gestureEnabled: false }}
            />
            <Stack.Screen
                name="reconnect-apple-music"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="library-categories"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="add-to-playlist"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="live-session/new"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="live-session/[id]"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="join/index"
                options={sheetScreenOptions(theme)}
            />
            <Stack.Screen
                name="join/[code]"
                options={sheetScreenOptions(theme)}
            />
        </Stack>
    );
}
