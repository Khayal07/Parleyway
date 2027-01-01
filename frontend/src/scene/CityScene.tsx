/** The 3D city behind the screens. Load it with React.lazy: the map library and everything else that is
 * big can only be reached from here. */
import { useEffect, useRef } from "react";
import "./scene.css";
import { canDraw } from "./device";
import { Stage } from "./stage";
import type { CitySceneProps } from "./types";

export default function CityScene(props: CitySceneProps) {
  const root = useRef<HTMLDivElement>(null);
  const map = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const credit = useRef<HTMLParagraphElement>(null);
  const stage = useRef<Stage | null>(null);
  const latest = useRef(props);

  useEffect(() => {
    latest.current = props;
    stage.current?.update(props);
  });

  const city = props.city.join();
  useEffect(() => {
    const [box, ground, tags, legal] = [root.current, map.current, labels.current, credit.current];
    if (!box || !ground || !tags || !legal) return;
    if (!canDraw()) {
      latest.current.onFail("webgl");
      return;
    }
    try {
      stage.current = new Stage(box, ground, tags, legal, latest.current);
    } catch {
      latest.current.onFail("webgl"); // the map library could not get a context either
    }
    return () => {
      stage.current?.destroy();
      stage.current = null;
      delete box.dataset.ready;
      ground.replaceChildren();
      tags.replaceChildren();
    };
  }, [city]);

  return (
    <div ref={root} className="scene">
      <div ref={map} className="scene-map" aria-hidden="true" />
      <div ref={labels} className="scene-labels" />
      <p ref={credit} className="scene-credit">
        <a href="https://openfreemap.org">© OpenFreeMap</a> <a href="https://openmaptiles.org">© OpenMapTiles</a>{" "}
        <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>
      </p>
    </div>
  );
}
