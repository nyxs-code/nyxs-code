import { describe, expect, it } from "vitest";
import { getTranslations, LANGUAGES } from "@/lib/i18n";
import { CONNECTOR_CATALOG } from "@/lib/mcp";
import { categoryName, connectorCategories, filterConnectors, NO_FILTER } from "../connectorData";

describe("the connectors' categories", () => {
  it("have their own name in every language", () => {
    for (const { code } of LANGUAGES) {
      const t = getTranslations(code).customizePage;
      const names = connectorCategories(t).map((c) => c.name);
      expect(names.every(Boolean), code).toBe(true);
      expect(new Set(names).size, code).toBe(names.length);
    }
  });

  it("are found by the name on screen, and filtered whatever the language", () => {
    const en = getTranslations("en-US").customizePage;
    const es = getTranslations("es-ES").customizePage;
    const finance = CONNECTOR_CATALOG.filter((c) => c.category === "finance").length;
    expect(categoryName(es, "finance")).toBe("Servicios financieros");
    expect(filterConnectors(en, "financial services", NO_FILTER)).toHaveLength(finance);
    expect(filterConnectors(es, "servicios financieros", NO_FILTER)).toHaveLength(finance);
    expect(filterConnectors(es, "", { ...NO_FILTER, category: "finance" })).toHaveLength(finance);
  });
});
