import Markdown from "@/components/ui/Markdown";
import ReasoningBlock from "@/components/ui/ReasoningBlock";
import {
    deleteMessages,
    getMessages,
    saveMessage,
    updateMessageContent,
} from "@/services/chat-db";
import { getActiveLanguageModel } from "@/services/model-manager";
import { useChatStore } from "@/stores/chat.store";
import { useDialogStore } from "@/stores/dialog.store";
import { useLayoutStore } from "@/stores/layout.store";
import { useModelStore } from "@/stores/models.store";
import { toast } from "@/stores/toast.store";
import { haptics } from "@/utils/haptics";
import { Colors, FontSizes } from "@constants/theme";
import { streamText } from "ai";
import * as Clipboard from "expo-clipboard";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import * as Speech from "expo-speech";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import {
    ActivityIndicator,
    Keyboard,
    KeyboardAvoidingView,
    LayoutChangeEvent,
    NativeScrollEvent,
    NativeSyntheticEvent,
    Platform,
    Pressable,
    ScrollView,
    ScrollViewInstance,
    Share,
    StyleSheet,
    Text,
    TextInput,
    TextInputInstance,
    View,
} from "react-native";
import Animated, {
    Easing,
    FadeIn,
    FadeOut,
    cancelAnimation,
    useAnimatedStyle,
    useSharedValue,
    withDelay,
    withRepeat,
    withSequence,
    withTiming,
} from "react-native-reanimated";
import RemixIcon from "react-native-remix-icon";
import { useSafeAreaInsets } from "react-native-safe-area-context";

type Message = {
    id: string;
    role: "user" | "assistant";
    content: string;
    reasoning?: string;
    status?: "generating" | "complete" | "stopped" | "error";
};

function ThinkingIndicator() {
    const pulseOpacity = useSharedValue(1);
    const dot1 = useSharedValue(0.3);
    const dot2 = useSharedValue(0.3);
    const dot3 = useSharedValue(0.3);

    useEffect(() => {
        pulseOpacity.value = withRepeat(
            withTiming(0.4, {
                duration: 750,
                easing: Easing.inOut(Easing.ease),
            }),
            -1,
            true,
        );

        const animateDot = (dot: typeof dot1, delay: number) => {
            dot.value = withDelay(
                delay,
                withRepeat(
                    withSequence(
                        withTiming(1, { duration: 350 }),
                        withTiming(0.3, { duration: 350 }),
                        withTiming(0.3, { duration: 300 }),
                    ),
                    -1,
                    false,
                ),
            );
        };

        animateDot(dot1, 0);
        animateDot(dot2, 180);
        animateDot(dot3, 360);

        return () => {
            cancelAnimation(pulseOpacity);
            cancelAnimation(dot1);
            cancelAnimation(dot2);
            cancelAnimation(dot3);
        };
    }, [pulseOpacity, dot1, dot2, dot3]);

    const textStyle = useAnimatedStyle(() => ({
        opacity: pulseOpacity.value,
    }));
    const dot1Style = useAnimatedStyle(() => ({
        opacity: dot1.value,
        transform: [{ scale: 0.85 + dot1.value * 0.25 }],
    }));
    const dot2Style = useAnimatedStyle(() => ({
        opacity: dot2.value,
        transform: [{ scale: 0.85 + dot2.value * 0.25 }],
    }));
    const dot3Style = useAnimatedStyle(() => ({
        opacity: dot3.value,
        transform: [{ scale: 0.85 + dot3.value * 0.25 }],
    }));

    return (
        <View style={styles.thinkingMessage}>
            <View style={styles.thinkingDots}>
                <Animated.View style={[styles.thinkingDot, dot1Style]} />
                <Animated.View style={[styles.thinkingDot, dot2Style]} />
                <Animated.View style={[styles.thinkingDot, dot3Style]} />
            </View>

            <Animated.Text style={[styles.thinkingText, textStyle]}>
                Thinking...
            </Animated.Text>
        </View>
    );
}

export default function Index() {
    const insets = useSafeAreaInsets();
    const router = useRouter();

    const [inputAreaHeight, setInputAreaHeight] = useState(0);

    const showDialog = useDialogStore((state) => state.showDialog);

    const measuredHeaderHeight = useLayoutStore((state) => state.headerHeight);
    const headerHeight =
        measuredHeaderHeight > 0 ? measuredHeaderHeight : insets.top + 64;

    const activeModel = useModelStore((state) => state.activeModelId);
    const supportsReasoning = useModelStore((state) =>
        state.activeModelId
            ? (state.models.find((model) => model.id === state.activeModelId)
                  ?.supportsReasoning ?? false)
            : false,
    );
    const isModelLoading = useModelStore((state) => state.isModelLoading);

    const chatOptionsOpen = useLayoutStore((state) => state.chatOptionsOpen);
    const setChatOptionsOpen = useLayoutStore(
        (state) => state.setChatOptionsOpen,
    );

    const activeChatId = useChatStore((state) => state.activeChatId);
    const createChat = useChatStore((state) => state.createChat);
    const loadChats = useChatStore((state) => state.loadChats);
    const deleteChat = useChatStore((state) => state.deleteChat);

    const isChatOptionsOpen = Boolean(activeChatId && chatOptionsOpen);
    const optionsHeight = useSharedValue(56);
    const optionsProgress = useSharedValue(0);

    useEffect(() => {
        optionsProgress.value = withTiming(isChatOptionsOpen ? 1 : 0, {
            duration: 250,
            easing: Easing.bezier(0.25, 0.1, 0.25, 1),
        });
    }, [isChatOptionsOpen]);

    const animatedOptionsStyle = useAnimatedStyle(() => ({
        height: optionsHeight.value * optionsProgress.value,
        opacity: optionsProgress.value,
    }));

    const animatedOptionsContentStyle = useAnimatedStyle(() => ({
        transform: [
            {
                translateY: (optionsProgress.value - 1) * 10,
            },
        ],
    }));

    const [value, setValue] = useState("");
    const [inputHeight, setInputHeight] = useState(40);
    const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);

    const [messages, setMessages] = useState<Message[]>([]);
    const [generating, setGenerating] = useState(false);
    const [reasoningEnabled, setReasoningEnabled] = useState(false);

    useEffect(() => {
        if (!supportsReasoning) {
            setReasoningEnabled(false);
        }
    }, [supportsReasoning]);
    const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(
        null,
    );

    const abortControllerRef = useRef<AbortController | null>(null);
    const scrollViewRef = useRef<ScrollViewInstance>(null);
    const loadedChatIdRef = useRef<string | null>(null);
    const inputRef = useRef<TextInputInstance>(null);
    const speechRequestIdRef = useRef(0);

    const [showScrollBottom, setShowScrollBottom] = useState(false);
    const showScrollBottomRef = useRef(false);
    const scrollYRef = useRef(0);
    const contentHeightRef = useRef(0);
    const containerHeightRef = useRef(0);

    const checkScrollPosition = (
        scrollY: number,
        contentHeight: number,
        containerHeight: number,
    ) => {
        if (containerHeight <= 0 || contentHeight <= 0) {
            if (showScrollBottomRef.current) {
                showScrollBottomRef.current = false;
                setShowScrollBottom(false);
            }
            return;
        }

        const maxScroll = contentHeight - containerHeight;
        if (maxScroll <= inputAreaHeight) {
            if (showScrollBottomRef.current) {
                showScrollBottomRef.current = false;
                setShowScrollBottom(false);
            }
            return;
        }

        const distanceFromBottom = maxScroll - scrollY;
        const shouldShow = distanceFromBottom > inputAreaHeight;

        if (showScrollBottomRef.current !== shouldShow) {
            showScrollBottomRef.current = shouldShow;
            setShowScrollBottom(shouldShow);
        }
    };

    const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        const { contentOffset, layoutMeasurement, contentSize } =
            event.nativeEvent;
        scrollYRef.current = contentOffset.y;
        containerHeightRef.current = layoutMeasurement.height;
        contentHeightRef.current = contentSize.height;
        checkScrollPosition(
            contentOffset.y,
            contentSize.height,
            layoutMeasurement.height,
        );
    };

    const handleScrollViewLayout = (event: LayoutChangeEvent) => {
        const height = event.nativeEvent.layout.height;
        containerHeightRef.current = height;
        checkScrollPosition(
            scrollYRef.current,
            contentHeightRef.current,
            height,
        );
    };

    const handleContentSizeChange = (_width: number, height: number) => {
        contentHeightRef.current = height;
        checkScrollPosition(
            scrollYRef.current,
            height,
            containerHeightRef.current,
        );
    };

    const handleScrollToBottom = () => {
        scrollViewRef.current?.scrollToEnd({
            animated: true,
        });
    };

    // Load messages when active chat changes
    useEffect(() => {
        if (loadedChatIdRef.current === activeChatId) {
            return;
        }
        setValue("");
        chatOptionsOpen && setChatOptionsOpen(false);
        loadedChatIdRef.current = activeChatId;

        showScrollBottomRef.current = false;
        setShowScrollBottom(false);
        scrollYRef.current = 0;
        contentHeightRef.current = 0;

        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
        }

        void stopSpeech();

        if (!activeChatId) {
            setMessages([]);
            return;
        }

        let isMounted = true;
        getMessages(activeChatId)
            .then((dbMsgs) => {
                if (isMounted) {
                    setMessages(
                        dbMsgs.map((m) => ({
                            id: m.id,
                            role: m.role,
                            content: m.content,
                            reasoning: m.reasoning ?? undefined,
                            status: "complete",
                        })),
                    );
                    // Scroll after the new messages have been rendered
                    setTimeout(() => {
                        scrollViewRef.current?.scrollToEnd({ animated: true });
                    }, 100);
                }
            })
            .catch((err) => console.error("Failed to load messages:", err));

        return () => {
            isMounted = false;
        };
    }, [activeChatId]);

    useEffect(() => {
        requestAnimationFrame(() => {
            scrollViewRef.current?.scrollToEnd({
                animated: true,
            });
        });
    }, [generating]);

    useEffect(() => {
        if (__DEV__ || generating) {
            activateKeepAwakeAsync().catch((error) => {
                console.warn("Failed to activate keep awake:", error);
            });
        } else {
            deactivateKeepAwake();
        }

        return () => {
            deactivateKeepAwake();
        };
    }, [generating]);

    useEffect(() => {
        const showEvent =
            Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
        const hideEvent =
            Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

        const showSubscription = Keyboard.addListener(showEvent, () => {
            setIsKeyboardVisible(true);
            requestAnimationFrame(() => {
                scrollViewRef.current?.scrollToEnd({
                    animated: true,
                });
            });
        });

        const hideSubscription = Keyboard.addListener(hideEvent, () => {
            setIsKeyboardVisible(false);
        });

        return () => {
            showSubscription.remove();
            hideSubscription.remove();
        };
    }, []);

    useEffect(() => {
        checkScrollPosition(
            scrollYRef.current,
            contentHeightRef.current,
            containerHeightRef.current,
        );
    }, [inputAreaHeight, messages]);

    const streamAssistantResponse = async (
        conversation: Message[],
        assistantMessageId: string,
    ) => {
        const model = getActiveLanguageModel();

        if (!model) {
            console.log("No active model");
            toast.error(
                "No Model Loaded",
                "Select or download a model to continue",
            );
            return;
        }

        setGenerating(true);

        const controller = new AbortController();
        abortControllerRef.current = controller;

        // Ensure any previous native completion has stopped
        try {
            await model.getContext()?.stopCompletion();
        } catch {}

        try {
            let response = "";
            let reasoning = "";
            let hasStartedResponding = false;
            const maxAttempts = 3;

            for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                if (controller.signal.aborted) {
                    return;
                }

                try {
                    const result = streamText({
                        model,

                        reasoning:
                            supportsReasoning && reasoningEnabled
                                ? "medium"
                                : "none",

                        messages: conversation.slice(-20).map((message) => ({
                            role: message.role,
                            content: message.content,
                        })),

                        abortSignal: controller.signal,

                        telemetry: {
                            isEnabled: false,
                        },
                    });

                    for await (const part of result.stream) {
                        if (part.type === "reasoning-delta") {
                            reasoning += part.text;

                            if (!hasStartedResponding) {
                                hasStartedResponding = true;
                            }

                            setMessages((current) =>
                                current.map((message) =>
                                    message.id === assistantMessageId
                                        ? {
                                              ...message,
                                              reasoning,
                                              status: "generating",
                                          }
                                        : message,
                                ),
                            );
                        } else if (part.type === "text-delta") {
                            response += part.text;

                            if (!hasStartedResponding) {
                                hasStartedResponding = true;
                            }

                            setMessages((current) =>
                                current.map((message) =>
                                    message.id === assistantMessageId
                                        ? {
                                              ...message,
                                              content: response,
                                              status: "generating",
                                          }
                                        : message,
                                ),
                            );
                        } else if (part.type === "error") {
                            throw part.error;
                        }
                    }

                    // Stream finished normally.
                    break;
                } catch (error) {
                    // Abort is expected when the user presses Stop.
                    if (controller.signal.aborted) {
                        console.log("Generation stopped by user.");

                        // Keep the partial response.
                        setMessages((current) =>
                            current.map((message) =>
                                message.id === assistantMessageId
                                    ? {
                                          ...message,
                                          status: "stopped",
                                      }
                                    : message,
                            ),
                        );

                        if (response || reasoning) {
                            await updateMessageContent(
                                assistantMessageId,
                                response,
                                reasoning || undefined,
                            );
                        }
                        loadChats();

                        return;
                    }

                    // If error occurs before any tokens were received, the native context
                    // might still be finishing up the previous stopped completion.
                    if (!hasStartedResponding && attempt < maxAttempts) {
                        console.log(
                            `Stream start attempt ${attempt} failed, retrying in 200ms...`,
                        );
                        try {
                            await model.getContext()?.stopCompletion();
                        } catch {}
                        await new Promise((resolve) =>
                            setTimeout(resolve, 200),
                        );
                        continue;
                    }

                    console.error("Stream error:", error);

                    if (response || reasoning) {
                        await updateMessageContent(
                            assistantMessageId,
                            response,
                            reasoning || undefined,
                        );
                    }
                    loadChats();

                    // Unexpected generation error.
                    setMessages((current) =>
                        current.map((message) =>
                            message.id === assistantMessageId
                                ? {
                                      ...message,
                                      status: "error",
                                  }
                                : message,
                        ),
                    );
                    return;
                }
            }

            setMessages((current) =>
                current.map((message) =>
                    message.id === assistantMessageId
                        ? {
                              ...message,
                              content: response,
                              reasoning: reasoning || undefined,
                              status: "complete",
                          }
                        : message,
                ),
            );

            await updateMessageContent(
                assistantMessageId,
                response,
                reasoning || undefined,
            );
            loadChats();

            console.log("AI response:", response);
        } finally {
            setGenerating(false);

            if (abortControllerRef.current === controller) {
                abortControllerRef.current = null;
            }
        }
    };

    const sendMessage = async () => {
        const prompt = value.trim();

        if (!prompt || generating) {
            return;
        }

        const model = getActiveLanguageModel();

        if (!model) {
            console.log("No active model");
            toast.error(
                "No Model Loaded",
                "Select or download a model to continue",
            );
            return;
        }

        haptics.lightImpact();

        console.log("User prompt:", prompt);

        // Ensure active chat exists or create one
        let currentChatId = activeChatId;
        if (!currentChatId) {
            const newChatId = `chat_${Date.now()}`;
            const title =
                prompt.length > 35 ? `${prompt.slice(0, 35)}...` : prompt;
            loadedChatIdRef.current = newChatId;
            await createChat(newChatId, title);
            currentChatId = newChatId;
        }

        const userMessage: Message = {
            id: `${Date.now()}-user`,
            role: "user",
            content: prompt,
        };

        const assistantMessageId = `${Date.now()}-assistant`;

        const assistantMessage: Message = {
            id: assistantMessageId,
            role: "assistant",
            content: "",
            status: "generating",
        };

        // Persist user and placeholder assistant message
        await saveMessage(currentChatId, {
            id: userMessage.id,
            role: userMessage.role,
            content: userMessage.content,
        });

        await saveMessage(currentChatId, {
            id: assistantMessageId,
            role: "assistant",
            content: "",
        });

        // Capture the conversation before adding the empty assistant
        // message. This is the context sent to the model.
        const conversation = [...messages, userMessage];

        setMessages((current) => [...current, userMessage, assistantMessage]);

        setValue("");
        setInputHeight(40);

        await streamAssistantResponse(conversation, assistantMessageId);
    };

    const stopGeneration = () => {
        haptics.lightImpact();
        abortControllerRef.current?.abort();
        try {
            getActiveLanguageModel()?.getContext()?.stopCompletion();
        } catch (e) {
            console.warn("Failed to stop llama completion:", e);
        }
    };

    const handleShareChat = async () => {
        let conversation = messages.map(({ role, content }) => ({
            role,
            content,
        }));
        try {
            await Share.share({
                message: JSON.stringify(conversation),
            });
        } catch {
            // User dismissed the share sheet; nothing to do.
        }
    };

    const handleDeleteChat = async () => {
        showDialog({
            title: "Delete Chat",
            message: "Are you sure you want to delete this chat?",
            confirmButton: {
                label: "Delete",
                variant: "destructive",
                onPress: async () => {
                    await deleteChat(activeChatId as string);
                    haptics.mediumImpact();
                    toast.show(
                        "Chat deleted",
                        "The chat has been permanently deleted",
                        "delete-bin-line",
                    );
                },
            },
            dismissButton: {
                label: "Cancel",
            },
        });
    };

    const stopSpeech = () => {
        speechRequestIdRef.current += 1;
        setSpeakingMessageId(null);
        return Speech.stop();
    };

    useEffect(() => {
        return () => {
            speechRequestIdRef.current += 1;
            void Speech.stop();
        };
    }, []);

    const handleCopyMessage = async (message: string) => {
        await Clipboard.setStringAsync(message);
        toast.show(
            "Copied to clipboard",
            "Message copied successfully",
            "file-copy-line",
        );
    };

    const handleToggleSpeakMessage = async (
        messageId: string,
        content: string,
    ) => {
        haptics.lightImpact();

        if (speakingMessageId === messageId) {
            await stopSpeech();
            return;
        }

        const trimmed = content.trim();
        if (!trimmed) {
            return;
        }

        const requestId = ++speechRequestIdRef.current;
        await Speech.stop();

        if (speechRequestIdRef.current !== requestId) {
            return;
        }

        const textToSpeak = trimmed.slice(0, Speech.maxSpeechInputLength);
        setSpeakingMessageId(messageId);

        const clearIfCurrent = () => {
            if (speechRequestIdRef.current === requestId) {
                setSpeakingMessageId(null);
            }
        };

        Speech.speak(textToSpeak, {
            onDone: clearIfCurrent,
            onStopped: clearIfCurrent,
            onError: (error) => {
                console.error("Speech error:", error);
                clearIfCurrent();
            },
        });
    };

    const handleEditMessage = async (messageId: string) => {
        void stopSpeech();

        if (generating) {
            return;
        }

        const model = getActiveLanguageModel();
        if (!model) {
            console.log("No active model");
            toast.error(
                "No Model Loaded",
                "Select or download a model to continue",
            );
            return;
        }

        haptics.lightImpact();

        const targetIndex = messages.findIndex((m) => m.id === messageId);
        if (targetIndex === -1) {
            return;
        }

        const targetMessage = messages[targetIndex];

        if (targetIndex === 0 && activeChatId) {
            loadedChatIdRef.current = null;
            chatOptionsOpen && setChatOptionsOpen(false);
            await deleteChat(activeChatId);
            setMessages([]);
        } else {
            const messagesToDelete = messages.slice(targetIndex);
            const remainingMessages = messages.slice(0, targetIndex);

            if (activeChatId) {
                await deleteMessages(messagesToDelete.map((m) => m.id));
            }

            setMessages(remainingMessages);
            loadChats();
        }

        setValue(targetMessage.content);
        inputRef.current?.focus();
    };

    const handleRegenerateMessage = async (messageId?: string) => {
        void stopSpeech();

        if (generating || !activeChatId) {
            return;
        }

        const model = getActiveLanguageModel();
        if (!model) {
            console.log("No active model");
            toast.error(
                "No Model Loaded",
                "Select or download a model to continue",
            );
            return;
        }

        haptics.lightImpact();

        const targetIndex = messageId
            ? messages.findIndex((m) => m.id === messageId)
            : messages.length - 1;

        if (targetIndex === -1) {
            return;
        }

        // Delete all messages from that message onwards
        const messagesToDelete = messages.slice(targetIndex);
        const conversation = messages.slice(0, targetIndex);

        if (conversation.length === 0) {
            return;
        }

        await deleteMessages(messagesToDelete.map((m) => m.id));

        const assistantMessageId = `${Date.now()}-assistant`;
        const assistantMessage: Message = {
            id: assistantMessageId,
            role: "assistant",
            content: "",
            status: "generating",
        };

        await saveMessage(activeChatId, {
            id: assistantMessageId,
            role: "assistant",
            content: "",
        });

        setMessages([...conversation, assistantMessage]);

        await streamAssistantResponse(conversation, assistantMessageId);
    };

    const openModels = () => {
        router.push("/models");
    };

    const renderNoModelState = () => {
        return (
            <View
                style={[
                    styles.emptyStateContainer,
                    {
                        paddingBottom: inputAreaHeight,
                    },
                ]}
            >
                <RemixIcon
                    name="apps-2-ai-line"
                    size={80}
                    color={Colors.text}
                />

                <Text style={styles.emptyStateTitle}>
                    Choose a model to start
                </Text>

                <Text style={styles.emptyStateDescription}>
                    Browse the available models and choose one to start
                    chatting.
                </Text>
            </View>
        );
    };

    const renderEmptyChatState = () => {
        return (
            <View style={styles.emptyStateContainer}>
                <RemixIcon
                    name="quill-pen-ai-fill"
                    size={80}
                    color={Colors.text}
                />

                <Text style={styles.emptyStateTitle}>Start a conversation</Text>

                <Text style={styles.emptyStateDescription}>
                    Write something below and your local AI will respond.
                </Text>
            </View>
        );
    };

    return (
        <KeyboardAvoidingView
            style={styles.mainContainer}
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            keyboardVerticalOffset={headerHeight}
        >
            <StatusBar style="light" />

            {/* Chat Options */}
            <Animated.View
                style={[styles.chatOptionsWrapper, animatedOptionsStyle]}
                pointerEvents={isChatOptionsOpen ? "auto" : "none"}
            >
                <Animated.View
                    style={[styles.chatOptions, animatedOptionsContentStyle]}
                    onLayout={(e) => {
                        const h = e.nativeEvent.layout.height;
                        if (h > 0) {
                            optionsHeight.value = h;
                        }
                    }}
                >
                    <Pressable
                        style={styles.chatOption}
                        onPress={() => handleShareChat()}
                    >
                        <RemixIcon
                            name="share-2-line"
                            size={FontSizes.md}
                            color={Colors.white}
                        />
                        <Text style={styles.chatOptionText}>Share</Text>
                    </Pressable>
                    <Pressable
                        style={styles.chatOption}
                        onPress={() => handleDeleteChat()}
                    >
                        <RemixIcon
                            name="delete-bin-line"
                            size={FontSizes.md}
                            color={Colors.white}
                        />
                        <Text style={styles.chatOptionText}>Delete</Text>
                    </Pressable>
                </Animated.View>
            </Animated.View>

            <View style={styles.container}>
                {/* Chat */}
                {activeModel || activeChatId ? (
                    <>
                        <ScrollView
                            ref={scrollViewRef}
                            style={styles.chatContainer}
                            contentContainerStyle={[
                                styles.chatContentContainer,
                                {
                                    paddingBottom: inputAreaHeight,
                                },
                            ]}
                            showsVerticalScrollIndicator={false}
                            keyboardShouldPersistTaps="handled"
                            scrollEventThrottle={16}
                            onScroll={handleScroll}
                            onLayout={handleScrollViewLayout}
                            onContentSizeChange={handleContentSizeChange}
                        >
                            {messages.length === 0
                                ? renderEmptyChatState()
                                : messages.map((message) => {
                                      const isUser = message.role === "user";

                                      return (
                                          <View
                                              key={message.id}
                                              style={[
                                                  styles.messageRow,
                                                  isUser
                                                      ? styles.userMessageRow
                                                      : styles.assistantMessageRow,
                                              ]}
                                          >
                                              <View
                                                  style={
                                                      isUser
                                                          ? styles.userMessage
                                                          : styles.assistantMessage
                                                  }
                                              >
                                                  {isUser ? (
                                                      <Text
                                                          style={[
                                                              styles.messageText,
                                                              styles.userMessageText,
                                                          ]}
                                                      >
                                                          {message.content}
                                                      </Text>
                                                  ) : message.status ===
                                                        "generating" &&
                                                    !message.content &&
                                                    !message.reasoning ? (
                                                      <ThinkingIndicator />
                                                  ) : (
                                                      <>
                                                          {!!message.reasoning && (
                                                              <ReasoningBlock
                                                                  reasoning={
                                                                      message.reasoning
                                                                  }
                                                                  isStreaming={
                                                                      message.status ===
                                                                          "generating" &&
                                                                      !message.content
                                                                  }
                                                              />
                                                          )}
                                                          {!!message.content && (
                                                              <Markdown
                                                                  markdown={
                                                                      message.content
                                                                  }
                                                                  generating={
                                                                      generating
                                                                  }
                                                              />
                                                          )}
                                                      </>
                                                  )}
                                              </View>
                                              <View
                                                  style={[
                                                      styles.messageOptions,
                                                      {
                                                          alignSelf: isUser
                                                              ? "flex-end"
                                                              : "flex-start",
                                                      },
                                                  ]}
                                              >
                                                  {isUser ? (
                                                      <>
                                                          <Pressable
                                                              style={
                                                                  styles.messageOptionButton
                                                              }
                                                              onPress={() =>
                                                                  handleCopyMessage(
                                                                      message.content,
                                                                  )
                                                              }
                                                          >
                                                              <RemixIcon
                                                                  name="file-copy-line"
                                                                  size={
                                                                      FontSizes.sm
                                                                  }
                                                                  color={
                                                                      Colors.textSecondary
                                                                  }
                                                              />
                                                          </Pressable>
                                                          {!generating && (
                                                              <Pressable
                                                                  style={
                                                                      styles.messageOptionButton
                                                                  }
                                                                  onPress={() =>
                                                                      handleEditMessage(
                                                                          message.id,
                                                                      )
                                                                  }
                                                              >
                                                                  <RemixIcon
                                                                      name="pencil-line"
                                                                      size={
                                                                          FontSizes.sm
                                                                      }
                                                                      color={
                                                                          Colors.textSecondary
                                                                      }
                                                                  />
                                                              </Pressable>
                                                          )}
                                                      </>
                                                  ) : (
                                                      (message.status ==
                                                          "complete" ||
                                                          message.status ==
                                                              "stopped") && (
                                                          <>
                                                              <Pressable
                                                                  style={
                                                                      styles.messageOptionButton
                                                                  }
                                                                  onPress={() =>
                                                                      handleCopyMessage(
                                                                          message.content,
                                                                      )
                                                                  }
                                                              >
                                                                  <RemixIcon
                                                                      name="file-copy-line"
                                                                      size={
                                                                          FontSizes.sm
                                                                      }
                                                                      color={
                                                                          Colors.textSecondary
                                                                      }
                                                                  />
                                                              </Pressable>
                                                              <Pressable
                                                                  style={
                                                                      styles.messageOptionButton
                                                                  }
                                                                  onPress={() =>
                                                                      handleToggleSpeakMessage(
                                                                          message.id,
                                                                          message.content,
                                                                      )
                                                                  }
                                                                  accessibilityLabel={
                                                                      speakingMessageId ===
                                                                      message.id
                                                                          ? "Stop speaking"
                                                                          : "Speak message"
                                                                  }
                                                              >
                                                                  <RemixIcon
                                                                      name={
                                                                          speakingMessageId ===
                                                                          message.id
                                                                              ? "stop-circle-line"
                                                                              : "volume-up-line"
                                                                      }
                                                                      size={
                                                                          FontSizes.sm
                                                                      }
                                                                      color={
                                                                          speakingMessageId ===
                                                                          message.id
                                                                              ? Colors.text
                                                                              : Colors.textSecondary
                                                                      }
                                                                  />
                                                              </Pressable>
                                                              {!generating && (
                                                                  <Pressable
                                                                      style={
                                                                          styles.messageOptionButton
                                                                      }
                                                                      onPress={() =>
                                                                          handleRegenerateMessage(
                                                                              message.id,
                                                                          )
                                                                      }
                                                                  >
                                                                      <RemixIcon
                                                                          name="reset-left-line"
                                                                          size={
                                                                              FontSizes.sm
                                                                          }
                                                                          color={
                                                                              Colors.textSecondary
                                                                          }
                                                                      />
                                                                  </Pressable>
                                                              )}
                                                          </>
                                                      )
                                                  )}
                                              </View>
                                          </View>
                                      );
                                  })}

                            {!generating &&
                                messages.length > 0 &&
                                messages[messages.length - 1]?.role ===
                                    "assistant" &&
                                ["complete", "stopped"].includes(
                                    messages[messages.length - 1]?.status ?? "",
                                ) && (
                                    <Animated.Text
                                        entering={FadeIn.duration(250)}
                                        style={styles.aiDisclaimer}
                                    >
                                        AI can make mistakes. Check important
                                        information.
                                    </Animated.Text>
                                )}
                        </ScrollView>

                        {showScrollBottom && (
                            <Animated.View
                                entering={FadeIn.duration(200)}
                                exiting={FadeOut.duration(200)}
                                pointerEvents="box-none"
                                style={[
                                    styles.scrollToBottomWrapper,
                                    {
                                        bottom: inputAreaHeight,
                                    },
                                ]}
                            >
                                <Pressable
                                    style={({ pressed }) => [
                                        styles.scrollToBottomButton,
                                        pressed &&
                                            styles.scrollToBottomButtonPressed,
                                    ]}
                                    onPress={handleScrollToBottom}
                                    hitSlop={8}
                                    accessibilityRole="button"
                                    accessibilityLabel="Scroll to bottom"
                                >
                                    <RemixIcon
                                        name="arrow-down-s-line"
                                        size={FontSizes.xl}
                                        color={Colors.textInverse}
                                    />
                                </Pressable>
                            </Animated.View>
                        )}
                    </>
                ) : (
                    renderNoModelState()
                )}
            </View>
            {/* Input */}
            <View
                onLayout={(e) => {
                    const height = Math.round(e.nativeEvent.layout.height);
                    if (height > 0) {
                        setInputAreaHeight(height);
                    }
                }}
                style={[
                    styles.inputArea,
                    {
                        paddingBottom: isKeyboardVisible
                            ? 16
                            : insets.bottom + 16,
                    },
                ]}
            >
                <LinearGradient
                    style={[{ ...StyleSheet.absoluteFill }]}
                    colors={["transparent", Colors.surface]}
                    locations={[0, 0.3]}
                    pointerEvents="none"
                />
                <View style={styles.inputWrapper}>
                    {/* Row 1: Text input */}
                    <TextInput
                        ref={inputRef}
                        multiline
                        placeholder={
                            generating
                                ? "Generating response..."
                                : isModelLoading
                                  ? "Loading a model..."
                                  : activeModel
                                    ? activeChatId
                                        ? "Ask a follow-up question"
                                        : "Ask anything"
                                    : activeChatId
                                      ? "Load a model to continue"
                                      : "Load a model to start"
                        }
                        placeholderTextColor={Colors.textMuted}
                        value={value}
                        onChangeText={setValue}
                        returnKeyType="default"
                        editable={!!activeModel && !generating}
                        style={[
                            styles.input,
                            {
                                height: Math.max(40, inputHeight),
                            },
                        ]}
                        onContentSizeChange={(event) => {
                            const contentHeight =
                                event.nativeEvent.contentSize.height;

                            setInputHeight(
                                Math.min(136, Math.max(40, contentHeight)),
                            );
                        }}
                    />

                    {/* Row 2: Actions */}
                    <View style={styles.inputActions}>
                        {!!activeModel &&
                            !isModelLoading &&
                            supportsReasoning && (
                                <Pressable
                                    style={[
                                        styles.reasoningButton,
                                        reasoningEnabled &&
                                            styles.reasoningButtonActive,
                                        generating && styles.sendButtonDisabled,
                                    ]}
                                    onPress={() => {
                                        haptics.lightImpact();
                                        setReasoningEnabled((prev) => !prev);
                                    }}
                                    disabled={generating}
                                    accessibilityRole="button"
                                    accessibilityLabel={
                                        reasoningEnabled
                                            ? "Disable reasoning"
                                            : "Enable reasoning"
                                    }
                                    accessibilityState={{
                                        checked: reasoningEnabled,
                                        disabled: generating,
                                    }}
                                >
                                    <RemixIcon
                                        name={
                                            reasoningEnabled
                                                ? "brain-fill"
                                                : "brain-line"
                                        }
                                        size={FontSizes.lg}
                                        color={
                                            reasoningEnabled
                                                ? Colors.text
                                                : Colors.textInverse
                                        }
                                    />
                                </Pressable>
                            )}
                        <Pressable
                            style={[
                                styles.sendButton,
                                !activeModel &&
                                    !isModelLoading &&
                                    styles.loadButton,
                                !generating &&
                                    activeModel &&
                                    !value.trim() &&
                                    styles.sendButtonDisabled,
                            ]}
                            onPress={
                                generating
                                    ? stopGeneration
                                    : isModelLoading
                                      ? undefined
                                      : activeModel
                                        ? sendMessage
                                        : openModels
                            }
                            disabled={
                                isModelLoading ||
                                (!generating && !!activeModel && !value.trim())
                            }
                        >
                            {generating ? (
                                <RemixIcon
                                    name="stop-fill"
                                    size={FontSizes.xl}
                                    color={Colors.text}
                                />
                            ) : isModelLoading ? (
                                <ActivityIndicator
                                    size="small"
                                    color={Colors.text}
                                />
                            ) : activeModel ? (
                                <RemixIcon
                                    name="arrow-up-line"
                                    size={FontSizes.xl}
                                    color={Colors.text}
                                />
                            ) : (
                                <Text style={styles.loadButtonText}>Load</Text>
                            )}
                        </Pressable>
                    </View>
                </View>
            </View>
        </KeyboardAvoidingView>
    );
}

const styles = StyleSheet.create({
    mainContainer: {
        flex: 1,
        backgroundColor: Colors.primary,
    },

    chatOptionsWrapper: {
        overflow: "hidden",
    },
    chatOptions: {
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        flexDirection: "row",
        gap: 12,
        paddingBottom: 16,
        paddingHorizontal: 16,
    },
    chatOption: {
        backgroundColor: Colors.secondary,
        flex: 1,
        padding: 8,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        borderRadius: 999,
    },
    chatOptionText: {
        color: Colors.white,
        fontSize: FontSizes.md,
        fontFamily: "DMSans-Medium",
    },

    container: {
        flex: 1,
        backgroundColor: Colors.surface,
        borderTopRightRadius: 32,
        borderTopLeftRadius: 32,
        borderWidth: 16,
        borderBottomWidth: 0,
        borderColor: Colors.surface,
        overflow: "hidden",
    },

    chatContainer: {
        flex: 1,
    },

    chatContentContainer: {
        flexGrow: 1,
    },

    /*
     * Empty states
     */

    emptyStateContainer: {
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 32,
    },

    emptyStateTitle: {
        fontSize: FontSizes.xl,
        fontFamily: "Sora-SemiBold",
        color: Colors.text,
        textAlign: "center",
        marginTop: 16,
    },

    emptyStateDescription: {
        maxWidth: 320,
        fontSize: FontSizes.md,
        fontFamily: "DMSans-Regular",
        lineHeight: 22,
        color: Colors.textMuted,
        textAlign: "center",
        marginTop: 8,
    },

    /*
     * Messages
     */

    messageRow: {
        width: "100%",
        marginBottom: 24,
    },

    userMessageRow: {
        alignItems: "flex-end",
    },

    assistantMessageRow: {
        alignItems: "stretch",
    },

    userMessage: {
        maxWidth: "85%",
        paddingHorizontal: 16,
        paddingVertical: 8,
        borderRadius: 20,
        backgroundColor: Colors.primary,
    },

    assistantMessage: {
        width: "100%",
    },

    messageOptions: {
        flexDirection: "row",
        gap: 8,
        marginTop: 8,
    },

    messageOptionButton: {
        backgroundColor: Colors.surfaceSecondary,
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderRadius: 999,
    },

    thinkingMessage: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingVertical: 12,
    },

    thinkingDots: {
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
    },

    thinkingDot: {
        width: 5,
        height: 5,
        borderRadius: 2.5,
        backgroundColor: Colors.textSecondary,
    },

    thinkingText: {
        fontSize: FontSizes.sm,
        fontFamily: "DMSans-Medium",
        color: Colors.textSecondary,
    },

    messageText: {
        fontSize: FontSizes.md,
        fontFamily: "DMSans-Regular",
        lineHeight: 22,
        color: Colors.text,
    },

    userMessageText: {
        color: Colors.textInverse,
    },

    aiDisclaimer: {
        fontSize: FontSizes.sm,
        fontFamily: "DMSans-Regular",
        color: Colors.textMuted,
        marginBottom: 16,
    },

    /*
     * Input
     */

    inputArea: {
        position: "absolute",
        bottom: 0,
        left: 0,
        right: 0,
        width: "100%",
        flexShrink: 0,
        paddingTop: 32,
        paddingHorizontal: 16,
    },

    inputWrapper: {
        width: "100%",
        borderRadius: 28,
        overflow: "hidden",
        backgroundColor: Colors.primary,
    },

    input: {
        width: "100%",
        minHeight: 40,
        maxHeight: 136,
        fontSize: FontSizes.md,
        fontFamily: "DMSans-Regular",
        lineHeight: 24,
        color: Colors.textInverse,
        paddingTop: 16,
        paddingBottom: 0,
        paddingHorizontal: 20,
        backgroundColor: Colors.primary,
    },

    inputActions: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: 8,
        padding: 10,
        backgroundColor: Colors.primary,
    },

    reasoningButton: {
        height: 36,
        width: 36,
        borderRadius: 20,
        backgroundColor: Colors.secondary,
        alignItems: "center",
        justifyContent: "center",
    },

    reasoningButtonActive: {
        backgroundColor: Colors.surface,
    },

    sendButton: {
        height: 36,
        width: 36,
        borderRadius: 20,
        backgroundColor: Colors.surface,
        alignItems: "center",
        justifyContent: "center",
    },

    sendButtonDisabled: {
        opacity: 0.35,
    },

    loadButton: {
        width: 64,
    },

    loadButtonText: {
        fontSize: FontSizes.sm,
        fontFamily: "DMSans-SemiBold",
        color: Colors.text,
    },

    /*
     * Scroll to bottom button
     */
    scrollToBottomWrapper: {
        position: "absolute",
        left: 0,
        right: 0,
        alignItems: "center",
        zIndex: 10,
    },

    scrollToBottomButton: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: Colors.primary,
        paddingVertical: 6,
        paddingHorizontal: 14,
        borderRadius: 999,
    },

    scrollToBottomButtonPressed: {
        transform: [{ scale: 0.96 }],
    },
});
