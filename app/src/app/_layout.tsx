import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { PlayfairDisplay_400Regular } from '@expo-google-fonts/playfair-display/400Regular';
import { PlayfairDisplay_600SemiBold } from '@expo-google-fonts/playfair-display/600SemiBold';
import { PlayfairDisplay_700Bold } from '@expo-google-fonts/playfair-display/700Bold';
import { useFonts } from 'expo-font';
import * as Notifications from 'expo-notifications';
import { router, Stack, type Href } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { syncMorningNotifications } from '@/lib/morning';
import { fonts, useColors } from '@/lib/theme';

// L'écran de démarrage reste affiché le temps de charger les polices.
SplashScreen.preventAutoHideAsync().catch(() => undefined);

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

/** Monté seulement une fois l'appli prête, pour qu'une notification touchée trouve la navigation en place. */
function MorningNotifications() {
  useMorningNotifications();
  return null;
}

export default function RootLayout() {
  const c = useColors();
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    PlayfairDisplay_400Regular,
    PlayfairDisplay_600SemiBold,
    PlayfairDisplay_700Bold,
  });
  const ready = fontsLoaded || fontError !== null;

  useEffect(() => {
    if (ready) SplashScreen.hide();
  }, [ready]);

  // Si une police manque, on démarre quand même, avec celles du système.
  if (!ready) return null;

  return (
    <>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: c.background },
          headerTintColor: c.text,
          headerTitleStyle: { fontFamily: fonts.serifSemibold, fontSize: 21 },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: c.background },
        }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="person/[id]" options={{ title: '' }} />
        <Stack.Screen name="settings" options={{ title: 'Réglages' }} />
        <Stack.Screen name="messaging" options={{ title: 'Messageries' }} />
        <Stack.Screen name="talk" options={{ title: 'Parler à Hemy' }} />
      </Stack>
      <MorningNotifications />
    </>
  );
}
