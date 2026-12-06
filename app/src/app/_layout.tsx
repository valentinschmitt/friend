import * as Notifications from 'expo-notifications';
import { router, Stack, type Href } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { syncMorningNotifications } from '@/lib/morning';
import { useColors } from '@/lib/theme';

// Une notification qui arrive pendant qu'on utilise l'appli s'affiche quand même, sans son.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

/** Toucher la notification ouvre l'écran Aujourd'hui ; le calendrier est refait à chaque retour dans l'appli. */
function useMorningNotifications() {
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const open = (notification: Notifications.Notification) => {
      const url = notification.request.content.data?.url;
      if (typeof url === 'string') {
        router.push(url as Href);
        Notifications.clearLastNotificationResponse();
      }
    };
    const last = Notifications.getLastNotificationResponse();
    if (last?.notification) open(last.notification);
    const tapped = Notifications.addNotificationResponseReceivedListener((response) => open(response.notification));

    syncMorningNotifications({ ask: 'first-time' }).catch(() => undefined);
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') syncMorningNotifications().catch(() => undefined);
    });
    return () => {
      tapped.remove();
      appState.remove();
    };
  }, []);
}

export default function RootLayout() {
  const c = useColors();
  useMorningNotifications();
  return (
    <>
      <StatusBar style="auto" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: c.background },
          headerTintColor: c.text,
          contentStyle: { backgroundColor: c.background },
        }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="person/[id]" options={{ title: '' }} />
        <Stack.Screen name="settings" options={{ title: 'Réglages' }} />
        <Stack.Screen name="messaging" options={{ title: 'Messageries' }} />
        <Stack.Screen name="talk" options={{ title: 'Parler à Hemy' }} />
      </Stack>
    </>
  );
}
