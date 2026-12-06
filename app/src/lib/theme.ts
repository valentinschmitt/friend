/**
 * Noir et blanc, une seule touche de platine.
 * Hemy reste toujours en clair : blanc papier, encre noire, gris doux.
 */
const palette = {
  background: '#FFFFFF',
  /** Surfaces douces : cartes, bulles de Hemy, champs. */
  card: '#F6F6F7',
  text: '#0A0A0A',
  muted: '#6B6B70',
  /** Icônes et libellés inactifs. */
  faint: '#A8A8AD',
  border: '#E6E6E8',
  /** Les actions principales sont à l'encre. */
  accent: '#0A0A0A',
  accentText: '#FFFFFF',
  /** La touche de platine, réservée aux détails. */
  platinum: '#9A9DA3',
  platinumSoft: '#EEEFF1',
  bubbleMe: '#0A0A0A',
  bubbleMeText: '#FFFFFF',
  bubbleHemy: '#F6F6F7',
  danger: '#8E2A2A',
  success: '#2F5D46',
};

export type Colors = typeof palette;

export function useColors(): Colors {
  return palette;
}

/** Playfair Display pour les titres et les noms, Inter pour tout le reste. */
export const fonts = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
  serif: 'PlayfairDisplay_400Regular',
  serifSemibold: 'PlayfairDisplay_600SemiBold',
  serifBold: 'PlayfairDisplay_700Bold',
} as const;

/** Une police chargée par famille et par graisse : on choisit le fichier selon fontWeight. */
export function fontFor(weight: string | number | undefined, serif = false): string {
  const w = weight === 'bold' ? 700 : Number(weight) || 400;
  if (serif) return w >= 700 ? fonts.serifBold : w >= 600 ? fonts.serifSemibold : fonts.serif;
  return w >= 700 ? fonts.bold : w >= 600 ? fonts.semibold : w >= 500 ? fonts.medium : fonts.regular;
}

export const radius = { card: 20, field: 14, bubble: 22, pill: 999 } as const;

/** Cercles de Dunbar, du plus proche au plus lointain. */
export const CIRCLES: Record<number, string> = {
  1: 'Intime',
  2: 'Proche',
  3: 'Ami',
  4: 'Connaissance',
  5: 'Périphérie',
};

export const FACT_LABELS: Record<string, string> = {
  identite: 'Identité',
  travail: 'Travail',
  famille: 'Famille',
  couple: 'Couple',
  sante: 'Santé',
  gouts: 'Goûts',
  projets: 'Projets',
  evenement_de_vie: 'Événement de vie',
  valeurs: 'Valeurs',
  humeur: 'Humeur',
  autre: 'Autre',
};

export const COMMITMENT_LABELS: Record<string, string> = {
  promesse: 'Promesse',
  a_suivre: 'À suivre',
  evenement: 'Événement',
  anniversaire: 'Anniversaire',
};

export function sinceLabel(days: number | null): string {
  if (days === null) return 'jamais vu·e';
  if (days === 0) return "aujourd'hui";
  if (days === 1) return 'hier';
  if (days < 14) return `il y a ${days} j`;
  if (days < 60) return `il y a ${Math.round(days / 7)} sem.`;
  if (days < 365) return `il y a ${Math.round(days / 30)} mois`;
  return `il y a ${Math.round(days / 365)} an${days >= 730 ? 's' : ''}`;
}

export function formatDate(iso: string | null): string {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}
