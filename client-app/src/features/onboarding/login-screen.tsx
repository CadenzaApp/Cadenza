import Ionicons from "@expo/vector-icons/Ionicons";
import { Redirect } from "expo-router";
import { useRef, useState, type ComponentProps } from "react";
import {
    ActivityIndicator,
    KeyboardAvoidingView,
    Pressable,
    ScrollView,
    View,
    type TextInput,
} from "react-native";

import { GlassButton } from "@/components/ui/glass-button";
import { GlassInput } from "@/components/ui/glass-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Text } from "@/components/ui/text";
import { useAccount } from "@/lib/account";
import { logHandledError } from "@/lib/log";
import { useAppTheme } from "@/lib/theme";

import { authErrorMessage } from "./auth-error-message";
import {
    CADENZA_NEBULA,
    OnboardingBackdrop,
    Wordmark,
} from "./onboarding-backdrop";
import { ONBOARDING_HREF } from "./onboarding-step";
import { useOnboarding } from "./use-onboarding";

export type LoginMode = "signin" | "signup";

const MODES = [
    { value: "signin", label: "Sign in", icon: "log-in-outline" },
    { value: "signup", label: "Sign up", icon: "person-add-outline" },
] as const;
const PASSWORD_MISMATCH = "Enter the same password in both fields.";

function PasswordInput({
    placeholder,
    editable,
    ...props
}: ComponentProps<typeof GlassInput>) {
    const [visible, setVisible] = useState(false);
    const { mutedForeground } = useAppTheme().colors;
    return (
        <GlassInput
            {...props}
            placeholder={placeholder}
            editable={editable}
            icon="lock-closed-outline"
            secureTextEntry={!visible}
            autoCapitalize="none"
            autoCorrect={false}
            trailing={
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${visible ? "Hide" : "Show"} ${placeholder?.toLowerCase() ?? "password"}`}
                    disabled={editable === false}
                    onPress={() => setVisible((current) => !current)}
                    className="-mr-3 h-11 w-11 items-center justify-center rounded-full active:opacity-60"
                >
                    <Ionicons
                        name={visible ? "eye-off-outline" : "eye-outline"}
                        size={20}
                        color={mutedForeground}
                    />
                </Pressable>
            }
        />
    );
}

/** Step one of onboarding: a Cadenza account, by email and password. */
export function LoginScreen({ initialMode }: { initialMode?: LoginMode }) {
    const { signIn, signUp } = useAccount();
    const { step } = useOnboarding();
    const [mode, setMode] = useState<LoginMode>(initialMode ?? "signin");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [confirmation, setConfirmation] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const passwordRef = useRef<TextInput>(null);
    const confirmationRef = useRef<TextInput>(null);

    if (step !== "login" && step !== "pending") {
        return <Redirect href={ONBOARDING_HREF[step]} />;
    }

    // signed in and still loading what comes next counts as busy too
    const busy = submitting || step === "pending";
    const signingUp = mode === "signup";

    function changeMode(next: LoginMode) {
        setMode(next);
        setConfirmation("");
        setError(null);
        setNotice(null);
    }

    async function submit() {
        if (busy) return;
        if (signingUp && (!password || password !== confirmation)) {
            setError(PASSWORD_MISMATCH);
            (password ? confirmationRef : passwordRef).current?.focus();
            return;
        }
        setSubmitting(true);
        setError(null);
        setNotice(null);
        try {
            const trimmed = email.trim();
            if (mode === "signin") {
                await signIn(trimmed, password);
            } else {
                const { needsEmailConfirmation } = await signUp(
                    trimmed,
                    password,
                );
                if (needsEmailConfirmation) {
                    setMode("signin");
                    setPassword("");
                    setConfirmation("");
                    setNotice(
                        "Check your email for a confirmation link, then sign in.",
                    );
                }
            }
        } catch (err) {
            logHandledError("Sign in failed", err);
            setError(authErrorMessage(err));
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <OnboardingBackdrop colors={CADENZA_NEBULA}>
            {/* padding on Android too: edge to edge, Android no longer resizes
                the window for the keyboard, so nothing else lifts the fields.
                A window that does resize measures no overlap, so it is not
                padded twice */}
            <KeyboardAvoidingView className="flex-1" behavior="padding">
                <ScrollView
                    contentContainerClassName="flex-grow justify-center gap-10 px-6 py-8"
                    keyboardShouldPersistTaps="handled"
                >
                    <Wordmark tagline="Tag your music. Query it back out." />

                    <View className="gap-4">
                        <SegmentedControl
                            options={MODES}
                            value={mode}
                            onChange={changeMode}
                        />
                        <GlassInput
                            icon="mail-outline"
                            placeholder="Email"
                            keyboardType="email-address"
                            autoComplete="email"
                            textContentType="emailAddress"
                            autoCapitalize="none"
                            autoCorrect={false}
                            value={email}
                            onChangeText={setEmail}
                            returnKeyType="next"
                            submitBehavior="submit"
                            onSubmitEditing={() => passwordRef.current?.focus()}
                            editable={!busy}
                        />
                        <PasswordInput
                            key={mode}
                            ref={passwordRef}
                            placeholder="Password"
                            autoComplete={
                                signingUp ? "new-password" : "password"
                            }
                            textContentType={
                                signingUp ? "newPassword" : "password"
                            }
                            value={password}
                            onChangeText={(value) => {
                                setPassword(value);
                                if (error === PASSWORD_MISMATCH) setError(null);
                            }}
                            returnKeyType={signingUp ? "next" : "go"}
                            submitBehavior={signingUp ? "submit" : undefined}
                            onSubmitEditing={() => {
                                if (signingUp) confirmationRef.current?.focus();
                                else void submit();
                            }}
                            editable={!busy}
                        />
                        {signingUp ? (
                            <PasswordInput
                                ref={confirmationRef}
                                placeholder="Confirm password"
                                autoComplete="new-password"
                                textContentType="newPassword"
                                value={confirmation}
                                onChangeText={(value) => {
                                    setConfirmation(value);
                                    if (error === PASSWORD_MISMATCH)
                                        setError(null);
                                }}
                                returnKeyType="go"
                                onSubmitEditing={() => void submit()}
                                editable={!busy}
                            />
                        ) : null}

                        {error ? (
                            <Text
                                accessibilityRole="alert"
                                className="px-1 text-sm leading-5 text-destructive"
                            >
                                {error}
                            </Text>
                        ) : null}
                        {notice ? (
                            <Text className="px-1 text-sm leading-5 text-muted-foreground">
                                {notice}
                            </Text>
                        ) : null}

                        <GlassButton
                            onPress={() => void submit()}
                            disabled={busy}
                            accessibilityLabel={
                                mode === "signin" ? "Sign in" : "Create account"
                            }
                        >
                            {busy ? (
                                <ActivityIndicator />
                            ) : (
                                <Text className="text-base font-semibold">
                                    {mode === "signin"
                                        ? "Sign in"
                                        : "Create account"}
                                </Text>
                            )}
                        </GlassButton>
                    </View>
                </ScrollView>
            </KeyboardAvoidingView>
        </OnboardingBackdrop>
    );
}
