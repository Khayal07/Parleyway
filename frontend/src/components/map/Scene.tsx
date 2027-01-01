import { lazy, Suspense, useState, type ReactNode } from "react";
import { canDraw3d, remember3dFailed } from "../../lib/webgl";
import type { SceneProps } from "../../scene/types";
import ErrorBoundary from "../ErrorBoundary";

// By far the biggest part of the code: only for a screen that shows a city, on a device that can draw it
const CityScene = lazy(() => import("../../scene/CityScene"));
const FlatMap = lazy(() => import("./FlatMap"));

interface Props extends SceneProps {
  /** Shown until the city is drawn. */
  waiting?: ReactNode;
  /** Shown instead of the flat map where there is no 3D. */
  instead?: ReactNode;
}

/** The city behind the screen: in 3D where the device can draw it, otherwise a flat map. */
export default function Scene({ waiting, instead, ...scene }: Props) {
  const [flat, setFlat] = useState(() => !canDraw3d());
  const [ready, setReady] = useState(false);
  const plain = instead ?? <FlatMap {...scene} />;

  return (
    <div className="backdrop">
      {flat ? (
        <Suspense fallback={waiting}>{plain}</Suspense>
      ) : (
        <ErrorBoundary fallback={<Suspense fallback={waiting}>{plain}</Suspense>}>
          <Suspense>
            <CityScene
              key={scene.city.join()}
              {...scene}
              onReady={() => setReady(true)}
              onFail={(why) => {
                remember3dFailed(why);
                setFlat(true);
              }}
            />
          </Suspense>
          {waiting && (
            <div className="fade" style={{ opacity: ready ? 0 : 1, pointerEvents: "none" }} aria-hidden={ready}>
              {waiting}
            </div>
          )}
        </ErrorBoundary>
      )}
    </div>
  );
}
