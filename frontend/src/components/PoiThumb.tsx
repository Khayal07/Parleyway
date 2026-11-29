import { useEffect, useState } from "react";
import { getThumb } from "../wikiThumb";

interface Props {
  wiki?: string | null;
  name: string;
  size?: number;
}

export default function PoiThumb({ wiki, name, size = 40 }: Props) {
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

  if (!url || failed) return null;
  return (
    <img
      src={url}
      alt={name}
      loading="lazy"
      onError={() => setFailed(true)}
      className="rounded-md object-cover"
      style={{ width: size, height: size }}
    />
  );
}
