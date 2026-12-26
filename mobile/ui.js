import React from "react";
import { Pressable, Text, View, StyleSheet, ScrollView } from "react-native";

import Svg, { Path } from "react-native-svg";
import { SafeAreaView } from "react-native-safe-area-context";
export const gold = "#ffda20",
  cream = "#f6f6f8",
  grey = "#afaeb7",
  black = "#09090b",
  pink = "#ffa9cf",
  blue = "#61d9ff",
  type = "Dela";
const icons = {
  people:
    "M10 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M1 20a5.5 5.5 0 0 1 11 0 M21 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M12 20a5.5 5.5 0 0 1 11 0",
  mic: "M8 5.5a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0z M5 11a7 7 0 0 0 14 0M12 18v4M9 22h6",
  crown: "M2 6l5 5 5-8 5 8 5-5-2.5 12h-15zM6 21h12",
  gear: "M10 2h4l.6 2.5 2 .9 2.3-1.3 2.8 3-1.4 2.3.8 2 2.1.5v3.2l-2.5.6-.8 1.6 1 2-3 2.5-2.2-1.3-1.6.6-.6 2.2h-3.6l-.6-2.5-1.8-.7-2.2 1.2L2.5 18l1.4-2.3-.7-1.6-2.3-.7V10l2.5-.6.8-1.9L3 5.4l3-2.5 2.1 1.4 1.4-.5zM8.4 12a3.6 3.6 0 1 0 7.2 0 3.6 3.6 0 1 0-7.2 0",
  lock: "M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2M12 15v2",
  heads:
    "M3 14v-2a9 9 0 0 1 18 0v2M3 13h4v8H5a2 2 0 0 1-2-2zM21 13h-4v8h2a2 2 0 0 0 2-2z",
  user: "M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21v-2c0-6 16-6 16 0v2",
  book: "M5 4a2 2 0 0 1 2-2h12v20H7a2 2 0 0 1-2-2zM5 19c0-1 .7-2 2-2h12M9 7h6M9 11h4",
  trophy:
    "M7 3h10v6c0 4-2 6-5 6s-5-2-5-6zM7 5H2q0 7 6 7M17 5h5q0 7-6 7M12 15v5M7 21h10",
  scales:
    "M12 3v18M8 21h8M3 6h18M5 6l-4 9a5 5 0 0 0 8 0zM19 6l-4 9a5 5 0 0 0 8 0zM1 15h8M15 15h8",
  cycle:
    "M2.5 10a9.5 9.5 0 0 1 16-5l2.5 3m0-5v5h-5M21.5 14a9.5 9.5 0 0 1-16 5L3 16m0 5v-5h5",
  history: "M3 4v5h5M3 9a9.5 9.5 0 1 1 0 6M12 7v5l4 2",
  music:
    "M9 18V5l12-2v13M9 18a3.5 2.8 0 1 1-7 0 3.5 2.8 0 1 1 7 0M21 16a3.5 2.8 0 1 1-7 0 3.5 2.8 0 1 1 7 0",
  play: "M6 3.5L21 12 6 20.5Z",
  stop: "M5 5H19V19H5Z",
  chevron: "M9 5l7 7-7 7",
  back: "M15 5l-7 7 7 7",
  x: "M5 5l14 14M19 5L5 19",
  speaker: "M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14",
};
export function Icon({ name, size = 22, color = cream }) {
  return (
    <Svg width={size} height={size} viewBox="-1 -1 26 26">
      <Path
        d={icons[name]}
        stroke={color}
        fill={name === "play" || name === "stop" ? color : "none"}
        strokeWidth={name === "gear" ? 1.6 : 1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
export function Tap({ children, onPress, style, label, disabled = false }) {
  return (
    <Pressable
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        style,
        { opacity: disabled ? 0.45 : pressed ? 0.66 : 1 },
        pressed && { transform: [{ scale: 0.98 }] },
      ]}
    >
      {children}
    </Pressable>
  );
}
export function Button({ children, onPress, sub, disabled }) {
  return (
    <Tap disabled={disabled} onPress={onPress} style={[s.button, sub && s.sub]}>
      <Text style={[s.btnText, sub && { color: cream }]}>{children}</Text>
    </Tap>
  );
}
export function Screen({ children, title, back, right }) {
  return (
    <View style={{ flex: 1, backgroundColor: black }}>
      <SafeAreaView style={{ flex: 1 }}>
        <ScrollView
          alwaysBounceVertical={false}
          contentContainerStyle={s.page}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          automaticallyAdjustKeyboardInsets
        >
          {title ? (
            <View style={[s.row, { marginBottom: 22 }]}>
              <Tap onPress={back} style={s.circle} label="ロビーに戻る">
                <Icon name="back" />
              </Tap>
              <Text style={s.title} numberOfLines={1} adjustsFontSizeToFit>
                {title}
              </Text>
              {right || <View style={{ width: 44 }} />}
            </View>
          ) : null}
          {children}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}
export const s = StyleSheet.create({
  page: {
    paddingHorizontal: 18,
    paddingTop: 9,
    paddingBottom: 18,
    width: "100%",
    maxWidth: 560,
    alignSelf: "center",
    flexGrow: 1,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  title: { fontWeight: "700", fontSize: 20, color: cream, flexShrink: 1 },
  circle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderColor: "#39373d",
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#1c1b1f",
  },
  panel: {
    backgroundColor: "#18181c",
    borderColor: "#34343c",
    borderWidth: 1,
    borderRadius: 18,
    padding: 17,
    marginBottom: 12,
    gap: 8,
  },
  button: {
    backgroundColor: gold,
    borderRadius: 30,
    minHeight: 54,
    justifyContent: "center",
    alignItems: "center",
    marginTop: 12,
    padding: 12,
  },
  btnText: {
    color: black,
    fontWeight: "700",
    fontSize: 17,
    textAlign: "center",
  },
  sub: { backgroundColor: "#19191e", borderColor: "#40404a", borderWidth: 1 },
  body: { color: grey, fontSize: 14, lineHeight: 22, fontWeight: "500" },
  label: { color: gold, fontSize: 12, fontWeight: "800", letterSpacing: 1 },
  strong: { color: cream, fontWeight: "700", fontSize: 17 },
  input: {
    color: cream,
    fontSize: 17,
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderRadius: 14,
    backgroundColor: "#17171b",
    borderWidth: 1,
    borderColor: "#414049",
    marginTop: 10,
  },
  line: { height: 1, backgroundColor: "#34343a", marginVertical: 12 },
  link: { color: grey, fontSize: 12, fontWeight: "600", paddingVertical: 14 },
});
