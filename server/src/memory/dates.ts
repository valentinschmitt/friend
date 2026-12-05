import { config } from "../config.js";

/** Date du jour "AAAA-MM-JJ" dans le fuseau de l'utilisateur. */
export function isoDate(d: Date = new Date(), timeZone = config.timezone): string {
  // en-CA formate en AAAA-MM-JJ
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** "vendredi 5 décembre 2026" */
export function longFrenchDate(d: Date = new Date(), timeZone = config.timezone): string {
  return new Intl.DateTimeFormat("fr-FR", { timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(d);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Garde une date seulement si elle est bien au format AAAA-MM-JJ et existe. */
export function cleanDate(value: string | null | undefined): string | null {
  if (!value || !ISO_DATE.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : value;
}

/** Anniversaire au format "MM-JJ" ou "AAAA-MM-JJ". */
export function cleanBirthday(value: string | null | undefined): string | null {
  if (!value) return null;
  if (/^\d{2}-\d{2}$/.test(value)) return cleanDate(`2000-${value}`) ? value : null;
  return cleanDate(value);
}
