import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  Text as RNText,
  TextInput as RNTextInput,
  StyleSheet,
  View,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { fontFor, radius, useColors } from '@/lib/theme';

/**
 * Le texte de Hemy : Inter par défaut, Playfair Display avec `serif`.
 * Chaque graisse est un fichier de police à part : on traduit fontWeight en famille,
 * sinon Android épaissirait la police régulière.
 */
export function Text({ style, serif = false, ...props }: TextProps & { serif?: boolean }) {
  const c = useColors();
  const { fontWeight, fontFamily, ...rest } = StyleSheet.flatten(style) ?? {};
  return <RNText {...props} style={[{ color: c.text }, rest, { fontFamily: fontFamily ?? fontFor(fontWeight, serif) }]} />;
}

/** Un champ de saisie blanc, bord fin, coins arrondis. */
export function TextInput({ style, ...props }: TextInputProps) {
  const c = useColors();
  const { fontWeight, fontFamily, ...rest } = StyleSheet.flatten(style) ?? {};
  return (
    <RNTextInput
      placeholderTextColor={c.faint}
      selectionColor={c.text}
      cursorColor={c.text}
      {...props}
      style={[
        styles.field,
        { color: c.text, borderColor: c.border, backgroundColor: c.background },
        rest,
        { fontFamily: fontFamily ?? fontFor(fontWeight) },
      ]}
    />
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  return <View style={[styles.card, { backgroundColor: c.card }, style]}>{children}</View>;
}

export function Button({
  title,
  onPress,
  variant = 'primary',
  loading = false,
  disabled = false,
  small = false,
}: {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'ghost';
  loading?: boolean;
  disabled?: boolean;
  small?: boolean;
}) {
  const c = useColors();
  const bg = variant === 'primary' ? c.accent : variant === 'secondary' ? c.background : 'transparent';
  const fg = variant === 'primary' ? c.accentText : variant === 'secondary' ? c.text : c.muted;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        { backgroundColor: bg, borderColor: variant === 'secondary' ? c.border : 'transparent' },
        disabled && { opacity: 0.35 },
        pressed && { opacity: 0.7 },
      ]}>
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <Text style={[styles.buttonText, small && styles.buttonTextSmall, { color: fg }]}>{title}</Text>
      )}
    </Pressable>
  );
}

/**
 * - neutral : un filet gris ;
 * - accent : la touche de platine (cercles, choses à suivre) ;
 * - selected : plein, à l'encre (le choix en cours) ;
 * - danger : le rouge sourd.
 */
export function Pill({ label, tone = 'neutral' }: { label: string; tone?: 'neutral' | 'accent' | 'selected' | 'danger' }) {
  const c = useColors();
  const look = {
    neutral: { borderColor: c.border, backgroundColor: 'transparent', color: c.muted },
    accent: { borderColor: c.platinum, backgroundColor: c.platinumSoft, color: c.text },
    selected: { borderColor: c.text, backgroundColor: c.text, color: c.accentText },
    danger: { borderColor: c.danger, backgroundColor: 'transparent', color: c.danger },
  }[tone];
  return (
    <View style={[styles.pill, { borderColor: look.borderColor, backgroundColor: look.backgroundColor }]}>
      <Text style={[styles.pillText, { color: look.color }]}>{label}</Text>
    </View>
  );
}

/** Petit titre de section en capitales espacées, prolongé d'un filet de platine. */
export function SectionTitle({ children }: { children: ReactNode }) {
  const c = useColors();
  return (
    <View style={styles.sectionRow}>
      <Text style={[styles.section, { color: c.muted }]}>{children}</Text>
      <View style={[styles.sectionRule, { backgroundColor: c.platinum }]} />
    </View>
  );
}

/** L'initiale d'une personne, en Playfair, cerclée de platine. */
export function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  const c = useColors();
  return (
    <View
      style={[
        styles.avatar,
        { width: size, height: size, borderRadius: size / 2, borderColor: c.platinum, backgroundColor: c.background },
      ]}>
      <Text serif style={{ fontSize: size * 0.45, lineHeight: size * 0.6 }}>
        {name.slice(0, 1).toUpperCase()}
      </Text>
    </View>
  );
}

export function ErrorText({ message }: { message: string | null }) {
  const c = useColors();
  if (!message) return null;
  return <Text style={[styles.error, { color: c.danger }]}>{message}</Text>;
}

export function Muted({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const c = useColors();
  return <Text style={[{ color: c.muted, fontSize: 14, lineHeight: 20 }, style]}>{children}</Text>;
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.card, padding: 18, gap: 10 },
  field: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.field, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15 },
  button: { borderRadius: radius.pill, paddingHorizontal: 24, paddingVertical: 14, alignItems: 'center', borderWidth: 1 },
  buttonSmall: { paddingHorizontal: 16, paddingVertical: 8, alignSelf: 'flex-start' },
  buttonText: { fontSize: 15, fontWeight: '600', letterSpacing: 0.3 },
  buttonTextSmall: { fontSize: 14 },
  pill: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  pillText: { fontSize: 12, fontWeight: '500', letterSpacing: 0.2 },
  sectionRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14 },
  section: { fontSize: 11, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 1.6 },
  sectionRule: { flex: 1, height: StyleSheet.hairlineWidth },
  avatar: { borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  error: { fontSize: 14, lineHeight: 20 },
});
