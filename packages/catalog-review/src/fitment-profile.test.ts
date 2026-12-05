import { expect, it } from "vitest";
import { fitmentProfile } from "./fitment-profile.ts";

it("asks for the parameters used on the five machine types and their non-fuel variants", () => {
  expect(fitmentProfile("MOTOBLOCK", {}, {}).fields).toEqual(["engine", "tire", "axle"]);
  expect(fitmentProfile("MOTOBLOCK", { fuel_type: "ELECTRIC" }, {}).fields).toEqual(["tire", "axle"]);
  expect(fitmentProfile("GENERATOR", { voltage_v: "230V", electric_start: true }, {}).fields).toEqual(["engine"]);
  expect(fitmentProfile("BRUSHCUTTER", { power_source: "GASOLINE_2T" }, {}).fields).toEqual(["engine"]);
  expect(fitmentProfile("BRUSHCUTTER", { power_source: "BATTERY" }, {}).fields).toEqual([]);
  expect(fitmentProfile("WATER_PUMP", { voltage_v: "220V", frequency_hz: "50Hz" }, {}).fields).toEqual([]);
  expect(fitmentProfile("WATER_PUMP", { engine_model: "HM170F" }, {}).fields).toEqual(["engine"]);
  expect(fitmentProfile("SPRAYER", { drive: "ბენზინის ძრავი" }, {}).fields).toEqual(["engine"]);
  for (const drive of ["მექანიკური", "ელექტრო (აკუმულატორი)", "ელექტრო-მექანიკური"])
    expect(fitmentProfile("SPRAYER", { drive }, {}).fields).toEqual([]);
  expect(fitmentProfile("SPRAYER", {}, {}).optionalEngine).toBe(true);
});

it("uses only relevant dimensions on parts and keeps general accessories model-specific", () => {
  for (const type of ["TIRE", "TUBE"]) expect(fitmentProfile(type, {}, {}).fields).toEqual(["tire"]);
  expect(fitmentProfile("WHEEL_RIM", {}, {}).fields).toEqual(["tire", "axle"]);
  expect(fitmentProfile("ENGINE", {}, {}).fields).toEqual(["engine"]);
  expect(fitmentProfile("AGRI_ATTACHMENT", {}, {}).fields).toEqual(["axle"]);
  expect(fitmentProfile("SPARE_PART", { part_category: "ENGINE_INTERNAL" }, {}).fields).toEqual(["engine"]);
  expect(fitmentProfile("SPARE_PART", {}, { fields: ["axle"] }).fields).toEqual(["axle"]);
  for (const type of ["TRAILER", "IRRIGATION_ACCESSORY", "ACCESSORY", "CONSUMABLE"])
    expect(fitmentProfile(type, {}, {}).fields).toEqual([]);
});
