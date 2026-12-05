import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import { Pressable } from 'react-native';
import { useColors } from '@/lib/theme';

export default function TabLayout() {
  const c = useColors();
  const router = useRouter();
  const settingsButton = () => (
    <Pressable accessibilityLabel="Réglages" onPress={() => router.push('/settings')} style={{ paddingHorizontal: 16 }}>
      <Ionicons name="settings-outline" size={22} color={c.muted} />
    </Pressable>
  );

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: c.background },
        headerTintColor: c.text,
        headerShadowVisible: false,
        headerRight: settingsButton,
        tabBarActiveTintColor: c.accent,
        tabBarInactiveTintColor: c.muted,
        tabBarStyle: { backgroundColor: c.card, borderTopColor: c.border },
        sceneStyle: { backgroundColor: c.background },
      }}>
      <Tabs.Screen
        name="index"
        options={{
          title: 'Hemy',
          tabBarIcon: ({ color, size }) => <Ionicons name="chatbubble-ellipses-outline" size={size} color={color as string} />,
        }}
      />
      <Tabs.Screen
        name="today"
        options={{
          title: 'Aujourd’hui',
          tabBarIcon: ({ color, size }) => <Ionicons name="sunny-outline" size={size} color={color as string} />,
        }}
      />
      <Tabs.Screen
        name="note"
        options={{
          title: 'Noter',
          tabBarIcon: ({ color, size }) => <Ionicons name="mic-outline" size={size} color={color as string} />,
        }}
      />
      <Tabs.Screen
        name="people"
        options={{
          title: 'Proches',
          tabBarIcon: ({ color, size }) => <Ionicons name="people-outline" size={size} color={color as string} />,
        }}
      />
    </Tabs>
  );
}
