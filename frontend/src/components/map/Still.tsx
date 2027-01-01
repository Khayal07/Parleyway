import duskPhone from "../../assets/scenes/dusk-phone.webp";
import dusk from "../../assets/scenes/dusk.webp";
import nightPhone from "../../assets/scenes/night-phone.webp";
import night from "../../assets/scenes/night.webp";

const PICTURES = { dusk: [dusk, duskPhone], night: [night, nightPhone] };

/** A picture of the 3D city, for the screens that need no map. */
export default function Still({ light }: { light: keyof typeof PICTURES }) {
  const [wide, phone] = PICTURES[light];
  return (
    <>
      <picture>
        <source media="(max-width: 840px)" srcSet={phone} />
        <img className="still" src={wide} alt="" />
      </picture>
      <p className="credit">
        © <a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://www.openmaptiles.org">OpenMapTiles</a> ©{" "}
        <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>
      </p>
    </>
  );
}
