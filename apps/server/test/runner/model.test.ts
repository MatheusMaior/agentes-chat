import { expect, test } from "bun:test";
import { deviceInfo } from "../../runner/daemon";
import { chassisFormFactor, macFormFactor, modelFrom } from "../../runner/model";

test("a computer's model as people say it, from what its firmware writes", () => {
  expect(modelFrom({ vendor: "Dell Inc.", product: "Inspiron 15 3520", version: "1.0" })).toBe("Dell Inspiron 15 3520");
  expect(modelFrom({ vendor: "LENOVO", product: "20XW004KUS", version: "ThinkPad X1 Carbon Gen 9" })).toBe(
    "ThinkPad X1 Carbon Gen 9",
  );
  expect(modelFrom({ vendor: "ASUSTeK COMPUTER INC.", product: "ROG Strix G513QM" })).toBe("ASUS ROG Strix G513QM");
  expect(modelFrom({ vendor: "HP", product: "HP Pavilion Laptop 15-eg0xxx" })).toBe("HP Pavilion Laptop 15-eg0xxx");
  expect(modelFrom({ vendor: "Microsoft Corporation", product: "Surface Laptop 5" })).toBe("Surface Laptop 5");
  expect(modelFrom({ vendor: "Google", product: "Google Compute Engine\n" })).toBe("Google Compute Engine");
  expect(modelFrom({ vendor: "System manufacturer", product: "" })).toBe("");
});

test("the server hears the model only when the runner read one", () => {
  expect(deviceInfo(undefined, undefined, "MacBook Pro")).toMatchObject({ model: "MacBook Pro" });
  expect(deviceInfo()).not.toHaveProperty("model");
});

test("what kind of box: a Mac by its model, any other computer by its firmware's chassis type", () => {
  expect(macFormFactor("MacBook Air")).toBe("laptop");
  expect(macFormFactor("Mac mini")).toBe("desktop");
  expect(macFormFactor("")).toBeUndefined();
  expect(chassisFormFactor("10\n")).toBe("laptop");
  expect(chassisFormFactor("3")).toBe("desktop");
  expect(chassisFormFactor("23")).toBe("server");
  // A virtual machine says "Other" (1); Windows may list more than one, the first one known wins.
  expect(chassisFormFactor("1")).toBeUndefined();
  expect(chassisFormFactor("1,9")).toBe("laptop");
  expect(chassisFormFactor("")).toBeUndefined();
});
