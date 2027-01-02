/** One real planning run of the app (2 January 2027), only shortened to the fields the screens use.
 * The landing page shows its two plans, and "Watch them argue" plays it from the beginning. */
import type { Lang } from "../i18n";
import type { AgentMsg, Itinerary, Trip } from "../types";
import run from "./run.json";

// The same messages in Azerbaijani, in the same order
const AZ = [
  "İstanbul üçün 3 günlük plan hazırlanır: 4 agent işə başlayır.",
  "İstanbul yaxınlığında 24 yoxlanmış real yer tapıldı (Geoapify). Agentlər onlara üstünlük verəcək.",
  "İstanbul üçün hava proqnozu: 1-ci gün 13°/9°, 2-ci gün 9°/6°, 3-cü gün 10°/6° (Open-Meteo).",
  "Birinci gün Ayasofya və Sultan’s Inn var: ikisi də Sultanahmetin mərkəzində, zəngin tarix və əsl yerli yemək. Üçüncü gün Kapalı Çarşıda alış-veriş, aeroporta yola düşməzdən əvvəl isə Seyhmuz Kebap.",
  "Yerlər xəritədə axtarılır (OpenStreetMap)...",
  "Gecələmə: Edibe Sultan Hotel, 2 gecə, 2027-01-06 → 2027-01-08. Aeroport: İstanbul Havalimanı, mərkəzdən 36.2 km. Transferlər təxminidir.",
  "Təklif olunan marşrut 500.00 EUR büdcəni 87.00 EUR aşır. Zəhmət olmasa Seyhmuz Kebap, Sultan’s Inn, Topkapı Sarayı və Mugs&Co yerinə daha ucuz yer tapın.",
  "Cədvəl yoxlandı: hər gün real vaxta sığır (1-ci gün ~5.0 saat, 2-ci gün ~6.9 saat, 3-cü gün ~4.4 saat). Təsdiq edirəm.",
  "Etiraz olunan yerləri büdcəyə uyğun yerlərlə əvəz etdim. Hər biri öz günündə və eyni maraq növündə qaldı.",
  "Büdcə yoxlandı: ümumi xərc ~471.0 EUR, büdcə 500.0 EUR. Büdcəyə sığır, təsdiq edirəm. (Otel təxminən 160.0 EUR, transferlər təxminən 189.0 EUR.)",
  "Cədvəl yoxlandı: hər gün real vaxta sığır (1-ci gün ~4.3 saat, 2-ci gün ~5.1 saat, 3-cü gün ~4.5 saat). Təsdiq edirəm.",
  "İstanbul marşrutun hazırdır və büdcəyə tam sığır.\n\nÜç gün ərzində şəhərin ən məşhur yerlərini və canlı bazarlarını gəzəcəksən. Tarixi yarımadanın memarlığı ilə başla, sevilən kafelərdə yerli yemək dad, Kapalı Çarşının rənglərində it. Plan əsas yerləri münasib qiymətli yeməklə birləşdirir.",
];

export const sampleTrip = run.trip as Trip;
export const sampleItinerary = run.itinerary as Itinerary;
export const sampleCity: [number, number] = [41.006381, 28.9758715];

export function sampleMessages(lang: Lang): AgentMsg[] {
  const messages = run.messages as unknown as AgentMsg[];
  return lang === "az" ? messages.map((m, n) => ({ ...m, content: AZ[n] })) : messages;
}

/** When each message appears, in milliseconds: with time to read the objection. */
export const SAMPLE_TIMES = [0, 300, 600, 1400, 4200, 6400, 8200, 15400, 17800, 22200, 24800, 26600];
