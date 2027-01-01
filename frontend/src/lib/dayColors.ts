// Gün palitrası — işıqlı xəritədə oxunan tünd tonlar; xəritə, siyahı və səyahət kartları paylaşır
const DAY_COLORS = ["#9a6a10", "#33568f", "#7b4bab", "#1f7a4d", "#b03052"];

export const dayColor = (day: number) => DAY_COLORS[(day - 1) % DAY_COLORS.length];
