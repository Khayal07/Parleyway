import { useT } from "../i18n";

const LINKS = {
  weather: ["Open-Meteo.com", "https://open-meteo.com/"],
  places: ["Geoapify", "https://www.geoapify.com/"],
} as const;

/** Where the data of a plan comes from. These services ask for a link beside what they gave. */
export default function Sources({ rates }: { rates: boolean }) {
  const t = useT();
  const named = (key: keyof typeof LINKS) => {
    const [before, after] = t.sources[key].split("{link}");
    const [name, url] = LINKS[key];
    return (
      <>
        {before}
        <a href={url}>{name}</a>
        {after}
      </>
    );
  };
  return (
    <p className="sources">
      {named("weather")} (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>). {named("places")}.{" "}
      {rates && (
        <>
          <a href="https://www.exchangerate-api.com">Rates By Exchange Rate API</a>.{" "}
        </>
      )}
      <a href="/licenses.txt">{t.sources.licenses}</a>
    </p>
  );
}
