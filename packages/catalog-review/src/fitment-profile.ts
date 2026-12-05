import type { FitField } from "./fitment-fields.ts";

type Profile = { fields: FitField[]; optionalEngine?: boolean };

// These are the lookup parameters supported by the parts finder. A named
// model link can still be reviewed on any part, even when it has no parameters.
export function fitmentProfile(
  type: string,
  attributes: Record<string, unknown>,
  hint: { fields?: FitField[]; engine?: string },
): Profile {
  const drive = String(
    attributes.power_source ?? attributes.sprayer_type ?? attributes.fuel_type ?? attributes.drive ?? "",
  ).trim().toLowerCase();
  const nonFuel = ["electric", "battery", "manual", "pto",
    "მექანიკური", "ელექტრო (აკუმულატორი)", "ელექტრო-მექანიკური", "ელექტრო"].includes(drive);
  const fuel = /^(gasoline|diesel|petrol|ბენზინ|დიზელ)/u.test(drive) ||
    Boolean(attributes.engine_model || attributes.fuel_tank_l || attributes.displacement_cc || hint.engine);

  if (type === "MOTOBLOCK") {
    const fields: FitField[] = hint.fields ?? ["engine", "tire", "axle"];
    return { fields: fields.filter(field => field !== "engine" || !nonFuel) };
  }
  if (["GENERATOR", "BRUSHCUTTER", "WATER_PUMP", "SPRAYER"].includes(type)) {
    if (nonFuel) return { fields: [] };
    if (fuel || type === "GENERATOR") return { fields: ["engine"] };
    if (type === "WATER_PUMP" && (["CENTRIFUGAL_ELECTRIC", "SUBMERSIBLE"].includes(String(attributes.pump_category)) ||
      (attributes.voltage_v && attributes.frequency_hz))) return { fields: [] };
    return { fields: ["engine"], optionalEngine: true };
  }
  if (hint.fields) return { fields: hint.fields };
  switch (type) {
    case "TIRE":
    case "TUBE":
      return { fields: ["tire"] };
    case "WHEEL_RIM":
      return { fields: ["tire", "axle"] };
    case "ENGINE":
      return { fields: ["engine"] };
    case "AGRI_ATTACHMENT":
      return { fields: ["axle"] };
    case "SPARE_PART":
      if (["ENGINE_INTERNAL", "FUEL_SYSTEM", "IGNITION"].includes(String(attributes.part_category)) ||
          attributes.engine_model) return { fields: ["engine"] };
      if (attributes.axle_type) return { fields: ["axle"] };
      return { fields: [] };
    default:
      return { fields: [] };
  }
}
