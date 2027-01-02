import { useEffect, useState } from "react";
import { useT } from "../i18n";
import { getThumb, wikiPage } from "../wikiThumb";

interface Props {
  wiki?: string | null;
  size: number;
}

export default function PoiThumb({ wiki, size }: Props) {
  const t = useT();
  const [url, setUrl] = useState<string | null>(null);
  // Şəkil yüklənməsə (bloklandı, silindi) qırıq ikon və alt mətn əvəzinə heç nə göstərilmir
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    if (wiki) {
      getThumb(wiki).then((u) => {
        if (alive) setUrl(u);
      });
    } else {
      setUrl(null);
    }
    return () => {
      alive = false;
    };
  }, [wiki]);

  if (!url || !wiki || failed) return null;
  return (
    <a
      href={wikiPage(wiki)}
      target="_blank"
      rel="noreferrer"
      title={t.sources.photo}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()} // a slow click is not the start of a drag
    >
      <img
        src={url}
        alt={t.sources.photo}
        loading="lazy"
        onError={() => setFailed(true)}
        className="photo"
        style={{ width: size, height: size }}
      />
    </a>
  );
}
