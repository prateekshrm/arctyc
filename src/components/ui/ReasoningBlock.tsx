import { Colors, FontSizes } from "@/constants/theme";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, {
    Easing,
    cancelAnimation,
    useAnimatedStyle,
    useSharedValue,
    withRepeat,
    withTiming,
} from "react-native-reanimated";
import RemixIcon from "react-native-remix-icon";

interface ReasoningBlockProps {
    reasoning: string;
    isStreaming?: boolean;
}

export default function ReasoningBlock({
    reasoning,
    isStreaming = false,
}: ReasoningBlockProps) {
    const [expanded, setExpanded] = useState(false);
    const trimmed = reasoning.trim();
    const pulseOpacity = useSharedValue(1);

    useEffect(() => {
        if (isStreaming) {
            pulseOpacity.value = withRepeat(
                withTiming(0.35, {
                    duration: 750,
                    easing: Easing.inOut(Easing.ease),
                }),
                -1,
                true,
            );
        } else {
            cancelAnimation(pulseOpacity);
            pulseOpacity.value = withTiming(1, { duration: 200 });
        }

        return () => {
            cancelAnimation(pulseOpacity);
        };
    }, [isStreaming, pulseOpacity]);

    const animatedHeaderTextStyle = useAnimatedStyle(() => ({
        opacity: pulseOpacity.value,
    }));

    if (!trimmed && !isStreaming) {
        return null;
    }

    return (
        <View style={styles.container}>
            <Pressable
                style={styles.header}
                onPress={() => setExpanded((prev) => !prev)}
                accessibilityRole="button"
                accessibilityLabel={
                    expanded ? "Collapse reasoning" : "Expand reasoning"
                }
                accessibilityState={{ expanded }}
            >
                <View style={styles.headerLeft}>
                    <RemixIcon
                        name="brain-line"
                        size={FontSizes.sm}
                        color={Colors.textSecondary}
                    />
                    <Animated.Text
                        style={[styles.headerText, animatedHeaderTextStyle]}
                    >
                        {isStreaming ? "Thinking..." : "Reasoning"}
                    </Animated.Text>
                </View>
                <RemixIcon
                    name={expanded ? "arrow-up-s-line" : "arrow-down-s-line"}
                    size={FontSizes.md}
                    color={Colors.textSecondary}
                />
            </Pressable>

            {expanded && (
                <View style={styles.content}>
                    <Text style={styles.reasoningText} selectable>
                        {trimmed}
                    </Text>
                </View>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        marginBottom: 10,
        borderRadius: 20,
        backgroundColor: Colors.surfaceSecondary,
        overflow: "hidden",
    },
    header: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 12,
        paddingVertical: 8,
    },
    headerLeft: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
    },
    headerText: {
        fontSize: FontSizes.sm,
        fontFamily: "DMSans-Medium",
        color: Colors.textSecondary,
    },
    content: {
        paddingHorizontal: 12,
        paddingBottom: 10,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: Colors.border,
        paddingTop: 8,
    },
    reasoningText: {
        fontSize: FontSizes.sm,
        fontFamily: "DMSans-Regular",
        lineHeight: 20,
        color: Colors.textSecondary,
    },
});
