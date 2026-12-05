import { useColorScheme } from 'react-native';

const palette = {
  light: {
    background: '#FBF3EE',
    card: '#FFFFFF',
    text: '#2B211C',
    muted: '#7A6A61',
    border: '#EADDD5',
    accent: '#D9775B',
    accentText: '#FFFFFF',
    bubbleMe: '#D9775B',
    bubbleMeText: '#FFFFFF',
    bubbleHemy: '#FFFFFF',
    danger: '#B3261E',
    success: '#2E7D4F',
  },
  dark: {
    background: '#1A1512',
    card: '#26201C',
    text: '#F5ECE6',
    muted: '#B3A399',
    border: '#3A302A',
    accent: '#E58B70',
    accentText: '#1A1512',
    bubbleMe: '#E58B70',
    bubbleMeText: '#1A1512',
    bubbleHemy: '#26201C',
    danger: '#F2B8B5',
    success: '#7FD1A0',
  },
};

export type Colors = typeof palette.light;

export function useColors(): Colors {
  return palette[useColorScheme() === 'dark' ? 'dark' : 'light'];
}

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
